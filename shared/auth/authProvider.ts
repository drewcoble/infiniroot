import { createContext, useContext } from "react";

// Which sign-in system this build uses (epic 160). "clerk" only when the
// Vercel project/environment sets VITE_AUTH_PROVIDER=clerk - every app
// reads the same flag, so one Clerk application signs people into all of
// them. Anything else keeps Convex Auth, exactly as before. A build-time
// constant, so components can branch on it without breaking hook order.
// Vite replaces it in each app's build; shared's own tsup build (design-sync
// previews) pins it to "convex" with --env in shared/package.json, since
// import.meta.env is undefined there.
export const AUTH_PROVIDER: "clerk" | "convex" =
  import.meta.env.VITE_AUTH_PROVIDER === "clerk" ? "clerk" : "convex";

export interface AppAuthActions {
  signOut: () => Promise<void>;
  // Convex Auth only: infiniyoffs' public leagues sign a signed-out visitor
  // in anonymously. Clerk has no anonymous users, so it's null there.
  signInAnonymously: (() => Promise<void>) | null;
}

export const AppAuthActionsContext = createContext<AppAuthActions | null>(null);

// Sign-out (and anonymous sign-in) for whichever provider is active - use
// this instead of @convex-dev/auth's useAuthActions so shared UI works
// under both.
export function useAppAuthActions(): AppAuthActions {
  const actions = useContext(AppAuthActionsContext);
  if (!actions) throw new Error("useAppAuthActions must be used inside AppAuthProvider");
  return actions;
}
