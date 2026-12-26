import { startAniListSignIn } from '../lib/connect';
import React, { useRef, useState } from 'react';
import { Providers, providerShortLabel } from '../lib/providers';
import { anilistApi } from '../lib/anilist';
import { ChevronRight, StarIcon } from '../components/Icons';

export function extractPairingCode(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';

  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      const hashRaw = parsed.hash.startsWith('#') ? parsed.hash.slice(1) : parsed.hash;
      if (hashRaw) {
        const hashPair = new URLSearchParams(hashRaw).get('pair')?.trim();
        if (hashPair) return hashPair;
      }
      const queryPair = parsed.searchParams.get('pair')?.trim();
      if (queryPair) return queryPair;
    } catch {
      // Fall through to fragment/query extraction below.
    }
  }

  const hashIndex = trimmed.indexOf('#');
  if (hashIndex >= 0) {
    const hashPair = new URLSearchParams(trimmed.slice(hashIndex + 1)).get('pair')?.trim();
    if (hashPair) return hashPair;
  }

  const queryIndex = trimmed.indexOf('?');
  if (queryIndex >= 0) {
    const queryPart =
      hashIndex > queryIndex
        ? trimmed.slice(queryIndex + 1, hashIndex)
        : trimmed.slice(queryIndex + 1);
    const queryPair = new URLSearchParams(queryPart).get('pair')?.trim();
    if (queryPair) return queryPair;
  }

  if (trimmed.startsWith('pair=')) {
    const directPair = new URLSearchParams(trimmed).get('pair')?.trim();
    if (directPair) return directPair;
  }

  return trimmed;
}

interface LoginProps {
  onLoginSuccess?: () => void;
  onOpenSetup?: () => void;
  loginBlocked?: boolean;
  loginBlockMessage?: string | null;
  onFixRedirect?: () => void;
  onEnsureRedirect?: () => Promise<boolean>;
  onSwitchAccount?: () => void;
}

const Login: React.FC<LoginProps> = ({
  onLoginSuccess,
  onOpenSetup,
  loginBlocked,
  loginBlockMessage,
  onFixRedirect,
  onEnsureRedirect,
  onSwitchAccount,
}) => {
  const [loginError, setLoginError] = useState<string | null>(null);
  const [pairCode, setPairCode] = useState('');
  const [pairBusy, setPairBusy] = useState(false);
  const [pairError, setPairError] = useState<string | null>(null);
  const pairInputRef = useRef<HTMLInputElement | null>(null);

  const handlePairSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = extractPairingCode(pairCode);
    if (!cleaned) {
      setPairError('Enter the 8-character pairing code shown on your host PC.');
      return;
    }
    setPairBusy(true);
    setPairError(null);
    try {
      await anilistApi.claimDevicePairing(cleaned);
      if (onLoginSuccess) {
        onLoginSuccess();
      } else {
        window.location.href = '/';
      }
    } catch (error) {
      setPairError(
        error instanceof Error
          ? error.message
          : 'Invalid or expired pairing code. Generate a new one on your host PC.',
      );
    } finally {
      setPairBusy(false);
    }
  };

  const handleLoginClick = async () => {
    setLoginError(null);
    if (loginBlocked) {
      onFixRedirect?.();
      return;
    }
    if (onEnsureRedirect) {
      const ready = await onEnsureRedirect();
      if (!ready) return;
    }
    try {
      await startAniListSignIn();
    } catch (error) {
      const status = await anilistApi.getCredentialStatus();
      if (!status?.configured) {
        setLoginError('AniList is not configured yet. Follow the setup guide to continue.');
        onOpenSetup?.();
      } else {
        setLoginError('AniList login failed. Check your credentials and try again.');
      }
    }
  };
  
  const handleDemoClick = () => {
    anilistApi.setToken('DEMO_MODE_TOKEN');
    if (onLoginSuccess) {
       onLoginSuccess();
    } else {
       // Fallback
       window.location.reload();
    }
  };

  return (
    <div className="min-h-[100dvh] min-h-app flex items-center justify-center relative overflow-hidden bg-background">
      
      {/* Abstract Background Elements */}
      <div className="absolute top-[-20%] left-[-10%] w-[50vw] h-[50vw] bg-primary/20 rounded-full blur-[120px] pointer-events-none mix-blend-screen" />
      <div className="absolute bottom-[-20%] right-[-10%] w-[50vw] h-[50vw] bg-purple-600/20 rounded-full blur-[120px] pointer-events-none mix-blend-screen" />

      <div className="relative z-10 w-full max-w-4xl px-6 flex flex-col md:flex-row items-center gap-12 md:gap-20">
        
        {/* Text Content */}
        <div className="flex-1 text-center md:text-left space-y-6">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-surfaceHighlight border border-white/10 text-xs font-medium text-primary">
            <StarIcon className="w-3 h-3" fill />
            <span>Official AniList Integration</span>
          </div>
          
          <h1 className="title text-5xl md:text-7xl">
            Your Manga. <br />
            <span className="text-primary">
              Everywhere.
            </span>
          </h1>
          
          <p className="text-lg text-gray-400 max-w-lg mx-auto md:mx-0 leading-relaxed">
            Connect your account to automatically track your reading progress, sync your library, and discover new series tailored to your taste.
          </p>

          <div className="flex flex-col gap-4 justify-center md:justify-start pt-6">
            <div className="flex flex-col sm:flex-row items-center gap-4">
              <button 
                onClick={handleLoginClick}
                disabled={Boolean(loginBlocked)}
                className={`flex items-center gap-3 pl-6 pr-8 py-3.5 bg-[#02A9FF] text-white font-semibold text-sm tracking-wide rounded-full shadow-lg shadow-blue-500/20 transition-all ${
                  loginBlocked
                    ? 'opacity-60 cursor-not-allowed'
                    : 'hover:bg-[#0297e6] hover:scale-[1.02] active:scale-95'
                }`}
              >
                {/* AniList Logo SVG */}
                <svg className="w-6 h-6 fill-white" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
                  <path d="M6.361 2.943 0 21.056h4.942l1.077-3.133H11.4l1.052 3.133H22.9c.766 0 1.432-.658 1.432-1.432V6.169a3.09 3.09 0 0 0-3.232-2.973c-4.493-.057-9.576-.233-14.739-.253zm3.12 4.197h2.17l2.802 8.277h-7.79z"/>
                </svg>
                <span>Continue with AniList</span>
                <ChevronRight className="w-4 h-4 opacity-70 -mr-1" />
              </button>
              
              <button 
                onClick={handleDemoClick}
                className="btn btn-quiet flex items-center gap-3"
              >
                <span>Try Demo Account</span>
              </button>
            </div>
            {onSwitchAccount && (
              <button
                onClick={onSwitchAccount}
                className="text-xs font-semibold text-gray-400 hover:text-white transition"
              >
                Switch AniList account
              </button>
            )}

            {loginError && (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
                {loginError}
              </div>
            )}
            {loginBlocked && loginBlockMessage && (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
                <div>{loginBlockMessage}</div>
                {onFixRedirect ? (
                  <button
                    onClick={() => onFixRedirect?.()}
                    className="mt-2 text-xs font-semibold text-primary hover:text-white"
                  >
                    Fix redirect URL
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => pairInputRef.current?.focus()}
                    className="mt-2 text-xs font-semibold text-primary hover:text-white"
                  >
                    Sign in with pairing code below
                  </button>
                )}
              </div>
            )}

            <form
              onSubmit={handlePairSubmit}
              className="rounded-2xl border border-white/10 bg-surfaceHighlight/40 px-4 py-4 space-y-2.5"
            >
              <div>
                <p className="text-sm font-semibold text-white">
                  Connect from another device (pairing code)
                </p>
                <p className="text-xs text-gray-400 mt-0.5">
                  Already signed in on your PC? In desktop Settings → Self-hosting → LAN Access,
                  generate a code and enter it here (or paste the full pairing link) — no redirect URL setup required.
                </p>
              </div>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  ref={pairInputRef}
                  value={pairCode}
                  onChange={(e) => {
                    const next = e.target.value;
                    const extracted = extractPairingCode(next);
                    setPairCode(extracted !== next.trim() ? extracted : next);
                  }}
                  placeholder="e.g. ABCD-EFGH or pairing link"
                  aria-label="Device pairing code"
                  className="field flex-1 font-mono uppercase tracking-wider"
                  autoCapitalize="characters"
                  autoCorrect="off"
                  spellCheck={false}
                />
                <button
                  type="submit"
                  disabled={pairBusy}
                  className="btn btn-primary shrink-0 disabled:opacity-60"
                >
                  {pairBusy ? 'Connecting...' : 'Pair device'}
                </button>
              </div>
              {pairError && <p className="text-xs text-rose-300">{pairError}</p>}
            </form>

            <div className="rounded-2xl border border-primary/30 bg-primary/10 px-4 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div>
                <p className="text-[11px]  text-primary/80 font-semibold">
                  New here?
                </p>
                <p className="text-sm font-semibold text-white">
                  Set up AniList in about 2 minutes
                </p>
                <p className="text-xs text-gray-400 mt-1">
                  One-time setup to unlock sync, stats, and personalized recommendations.
                </p>
              </div>
              <button
                onClick={() => onOpenSetup?.()}
                className="btn btn-primary min-h-0 h-9 px-3.5 text-xs items-center gap-2"
              >
                Open setup guide
                <ChevronRight className="w-3 h-3" />
              </button>
            </div>
            
            <p className="text-xs text-gray-500 max-w-[400px] leading-snug text-center sm:text-left">
              The demo account lets you test the dashboard and library features without logging in.
            </p>
          </div>
        </div>

        {/* Visual Feature List */}
        <div className="flex-1 w-full max-w-md hidden md:block">
          <div className="card p-6 md:p-8 space-y-6">
             <div className="flex items-start gap-4">
                <div className="w-10 h-10 rounded-lg bg-green-500/10 flex items-center justify-center text-green-400 border border-green-500/20">
                  ⚡
                </div>
                <div>
                  <h3 className="font-bold text-white text-lg">Auto-Tracking</h3>
                  <p className="text-sm text-gray-400 mt-1">Never lose your place. Chapters are marked as read automatically as you scroll.</p>
                </div>
             </div>
             
             <div className="w-full h-px bg-white/5" />

             <div className="flex items-start gap-4">
                <div className="w-10 h-10 rounded-lg bg-primary/10 flex items-center justify-center text-primary border border-primary/20">
                  📚
                </div>
                <div>
                  <h3 className="font-bold text-white text-lg">Unified Library</h3>
                  <p className="text-sm text-gray-400 mt-1">Access your "Reading", "Planning", and "Completed" lists directly from the dashboard.</p>
                </div>
             </div>

             <div className="w-full h-px bg-white/5" />

             <div className="flex items-start gap-4">
                <div className="w-10 h-10 rounded-lg bg-purple-500/10 flex items-center justify-center text-purple-400 border border-purple-500/20">
                  🔍
                </div>
                <div>
                  <h3 className="font-bold text-white text-lg">Smart Discovery</h3>
                  <p className="text-sm text-gray-400 mt-1">
                    Find new series on {providerShortLabel(Providers.AsuraScans)}, {providerShortLabel(Providers.MangaFire)}, {providerShortLabel(Providers.MangaGG)}, or AniList instantly with one search bar.
                  </p>
                </div>
             </div>
          </div>
        </div>

      </div>

    </div>
  );
};

export default Login;
