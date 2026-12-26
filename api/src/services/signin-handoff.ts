import { createHash, randomBytes } from 'node:crypto';

/**
 * Lets the desktop app sign in through the system browser. The app starts a sign-in and keeps a
 * secret ticket; the OAuth callback, which runs in the browser, leaves its outcome under the
 * ticket's hash; the app collects it with the ticket. The ticket itself never reaches the browser.
 */
const TTL_MS = 10 * 60 * 1000;
const MAX_PENDING = 50;

export type SignInOutcome = { code: string } | { error: string };

const pending = new Map<string, { expiresAt: number; outcome?: SignInOutcome }>();

const hashTicket = (ticket: string) => createHash('sha256').update(ticket).digest('hex');

function prune(now = Date.now()): void {
  for (const [key, entry] of pending) {
    if (entry.expiresAt <= now) pending.delete(key);
  }
  while (pending.size >= MAX_PENDING) {
    const oldest = pending.keys().next().value;
    if (oldest === undefined) break;
    pending.delete(oldest);
  }
}

export function startHandoff(): { ticket: string; key: string } {
  prune();
  const ticket = randomBytes(32).toString('hex');
  const key = hashTicket(ticket);
  pending.set(key, { expiresAt: Date.now() + TTL_MS });
  return { ticket, key };
}

export function finishHandoff(key: string, outcome: SignInOutcome): void {
  const entry = pending.get(key);
  if (entry && entry.expiresAt > Date.now()) entry.outcome = outcome;
}

/** A finished outcome is handed out once. */
export function collectHandoff(
  ticket: string,
): { status: 'pending' } | { status: 'expired' } | ({ status: 'done' } & SignInOutcome) {
  const key = hashTicket(ticket);
  const entry = pending.get(key);
  if (!entry || entry.expiresAt <= Date.now()) return { status: 'expired' };
  if (!entry.outcome) return { status: 'pending' };
  pending.delete(key);
  return { status: 'done', ...entry.outcome };
}
