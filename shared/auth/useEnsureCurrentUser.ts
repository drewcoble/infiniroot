import { useEffect, useState } from "react";
import { useMutation } from "convex/react";
import { api } from "@infinidata/api";
import { AUTH_PROVIDER } from "./authProvider";

type SignInApp = "infinidraft" | "infinileague" | "infinifaab" | "infiniyoffs";

// Runs users.ensureCurrentUser once per sign-in, as every app's __root.tsx
// does, and says whether the app should hold its data screens back for it.
//
// With Clerk (story 166) that mutation is what links a Clerk account to our
// users row, and until it has run once getCurrentUserId returns null - so a
// brand-new Clerk account's first queries would fail with "You must be
// signed in." Under Clerk this returns true until the first call for this
// sign-in settles. Under Convex Auth it always returns false, so nothing
// waits on it there, exactly as before.
//
// All four web apps (InfiniDraft, InfiniLeague, InfiniYoffs, InfiniFaab) use
// this hook, so a change here rebuilds each of them on Vercel.
export function useEnsureCurrentUser(app: SignInApp, signedIn: boolean): boolean {
  const ensureUser = useMutation(api.users.ensureCurrentUser);
  // Whether this sign-in's call has finished; signing out resets it, so the
  // next sign-in waits again.
  const [settled, setSettled] = useState(false);

  useEffect(() => {
    if (!signedIn) return;
    let current = true;
    ensureUser({ app })
      .catch((error: unknown) => {
        console.error("Couldn't set up the signed-in user", error);
      })
      .finally(() => {
        if (current) setSettled(true);
      });
    return () => {
      current = false;
      setSettled(false);
    };
  }, [ensureUser, signedIn, app]);

  return AUTH_PROVIDER === "clerk" && signedIn && !settled;
}
