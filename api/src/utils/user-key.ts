import type { AuthUser } from '../../../shared/types.ts';

/** Whose library this is: an AniList account's, or one kept by a guest session. */
export function resolveUserKey(auth: AuthUser | undefined): string {
  if (auth?.id !== null && auth?.id !== undefined) {
    return `anilist:${auth.id}`;
  }

  return `guest:${auth?.guestId || auth?.sid || 'anonymous'}`;
}
