import { createServer, type Server } from 'node:http';
import { AuthTokenSchema, type AuthToken, AniListAuthError } from './types.ts';
import { anilistConfig } from './config/anilist.config.ts';

export interface AuthOptions {
  clientId: string;
  clientSecret: string;
  redirectUri?: string;
  callbackTimeoutMs?: number;
  onAuthorizationUrl?: (url: string) => void | Promise<void>;
}

const DEFAULT_CALLBACK_TIMEOUT_MS = 300_000;
const TOKEN_EXCHANGE_TIMEOUT_MS = 15_000;

/**
 * AniList OAuth 2.0 authentication handler (Authorization Code flow with local callback server).
 */
export class AniListAuth {
  private config = anilistConfig.oauth;
  private server?: Server;
  private timeoutId?: ReturnType<typeof setTimeout>;

  private options: AuthOptions;

  constructor(options: AuthOptions) {
    this.options = options;
  }

  getAuthorizationUrl(): string {
    const params = new URLSearchParams({
      client_id: this.options.clientId,
      redirect_uri: this.options.redirectUri || this.config.redirectUri,
      response_type: 'code',
    });

    return `${this.config.authorizeUrl}?${params}`;
  }

  async authenticate(): Promise<AuthToken> {
    const authUrl = this.getAuthorizationUrl();

    if (this.options.onAuthorizationUrl) {
      await this.options.onAuthorizationUrl(authUrl);
    }

    const code = await this.waitForCallback();
    return this.exchangeCodeForToken(code);
  }

  private waitForCallback(): Promise<string> {
    return new Promise((resolve, reject) => {
      let settled = false;

      const finish = (outcome: { code?: string; error?: Error }) => {
        if (settled) return;
        settled = true;
        this.cleanup();
        if (outcome.error) reject(outcome.error);
        else resolve(outcome.code as string);
      };

      const redirectUrl = new URL(this.options.redirectUri || this.config.redirectUri);
      const callbackPath = redirectUrl.pathname || '/callback';
      const port = Number(redirectUrl.port || 8888);

      const server = createServer((req, res) => {
        const parsed = new URL(req.url || '/', `http://127.0.0.1:${port}`);

        if (parsed.pathname === callbackPath) {
          const code = parsed.searchParams.get('code');
          const error = parsed.searchParams.get('error');

          if (error) {
            res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(
              '<html><body><h1>Authorization Failed</h1><p>You can close this window.</p></body></html>',
            );
            finish({ error: new AniListAuthError(`OAuth error: ${error}`) });
            return;
          }

          if (code) {
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(
              '<html><body><h1>Authorization Successful</h1><p>You can close this window.</p></body></html>',
            );
            finish({ code });
            return;
          }
        }

        res.writeHead(404);
        res.end('Not found');
      });

      this.server = server;
      server.on('error', (err) => {
        finish({
          error: new AniListAuthError(`OAuth callback server error: ${err.message}`),
        });
      });

      server.listen(port, '127.0.0.1');

      const timeoutMs = this.options.callbackTimeoutMs ?? DEFAULT_CALLBACK_TIMEOUT_MS;
      this.timeoutId = setTimeout(() => {
        finish({
          error: new AniListAuthError('OAuth timeout - no callback received in time'),
        });
      }, timeoutMs);
      this.timeoutId.unref?.();
    });
  }

  async exchangeCodeForToken(code: string): Promise<AuthToken> {
    const response = await fetch(this.config.tokenUrl, {
      method: 'POST',
      signal: AbortSignal.timeout(TOKEN_EXCHANGE_TIMEOUT_MS),
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        grant_type: 'authorization_code',
        client_id: this.options.clientId,
        client_secret: this.options.clientSecret,
        redirect_uri: this.options.redirectUri || this.config.redirectUri,
        code,
      }),
    });

    if (!response.ok) {
      const error = await response.text();
      throw new AniListAuthError(`Token exchange failed: ${error}`);
    }

    const data = (await response.json()) as {
      access_token: string;
      token_type?: string;
      expires_in?: number;
    };

    return AuthTokenSchema.parse({
      accessToken: data.access_token,
      tokenType: data.token_type,
      expiresIn: data.expires_in || 31536000,
      expiresAt: Date.now() + (data.expires_in || 31536000) * 1000,
    });
  }

  cleanup(): void {
    if (this.timeoutId) {
      clearTimeout(this.timeoutId);
      this.timeoutId = undefined;
    }
    if (this.server) {
      const srv = this.server;
      this.server = undefined;
      srv.close();
    }
  }
}
