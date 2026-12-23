// The display name someone typed while creating their account on the shared
// sign-in (shared/auth/ClerkSignIn.tsx), held until users.ensureCurrentUser
// links the new Clerk account to a users row and can store it there.
//
// Why a hand-off at all: the sign-in screen unmounts the moment Convex
// accepts the new session (every app's __root.tsx swaps it for the app),
// and the users row doesn't exist until ensureCurrentUser runs right after
// that. sessionStorage keeps it to this tab, and ensureCurrentUser only
// ever applies it to a brand-new Clerk account that has no name yet, so a
// stale value can't rename anyone.
const KEY = "infini.pendingDisplayName";

export function setPendingDisplayName(name: string): void {
  try {
    sessionStorage.setItem(KEY, name);
  } catch {
    // Storage blocked (private mode on some browsers): the account is still
    // created, just with no display name until they set one.
  }
}

export function readPendingDisplayName(): string | undefined {
  try {
    return sessionStorage.getItem(KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

export function clearPendingDisplayName(): void {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // Nothing to clear.
  }
}
