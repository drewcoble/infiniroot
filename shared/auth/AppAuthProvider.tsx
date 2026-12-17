import { useMemo, type ReactNode } from "react";
import { ClerkProvider, useAuth, useClerk } from "@clerk/react";
import { ConvexAuthProvider, useAuthActions, type TokenStorage } from "@convex-dev/auth/react";
import { ConvexProviderWithClerk } from "convex/react-clerk";
import type { ConvexReactClient } from "convex/react";
import { AppAuthActionsContext, AUTH_PROVIDER, type AppAuthActions } from "./authProvider";

function ConvexAuthActions({ children }: { children: ReactNode }) {
  const { signIn, signOut } = useAuthActions();
  const actions = useMemo<AppAuthActions>(
    () => ({
      signOut,
      signInAnonymously: async () => {
        await signIn("anonymous");
      },
    }),
    [signIn, signOut],
  );
  return <AppAuthActionsContext.Provider value={actions}>{children}</AppAuthActionsContext.Provider>;
}

function ClerkAuthActions({ children }: { children: ReactNode }) {
  const clerk = useClerk();
  const actions = useMemo<AppAuthActions>(
    () => ({ signOut: () => clerk.signOut(), signInAnonymously: null }),
    [clerk],
  );
  return <AppAuthActionsContext.Provider value={actions}>{children}</AppAuthActionsContext.Provider>;
}

interface AppAuthProviderProps {
  client: ConvexReactClient;
  // Convex Auth only: infinidraft's cross-subdomain cookie storage (see its
  // src/lib/authStorage.ts). Clerk shares its session across the
  // infinifantasy.com subdomains on its own in production.
  convexAuthStorage?: TokenStorage | undefined;
  children: ReactNode;
}

// Each app's main.tsx wraps its tree in this instead of ConvexAuthProvider.
export function AppAuthProvider({ client, convexAuthStorage, children }: AppAuthProviderProps) {
  if (AUTH_PROVIDER === "clerk") {
    // The publishable key is public by design (it ships in every Clerk app's
    // bundle). The secret key never comes near the client - it lives only in
    // Convex env for the webhook/import work. Read here, not at module level,
    // so shared's own tsup build (design-sync previews, where import.meta.env
    // is undefined) never evaluates it.
    const CLERK_PUBLISHABLE_KEY = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY as string | undefined;
    if (!CLERK_PUBLISHABLE_KEY) {
      throw new Error("VITE_AUTH_PROVIDER=clerk needs VITE_CLERK_PUBLISHABLE_KEY (see infinidata/AUTH.md).");
    }
    return (
      <ClerkProvider publishableKey={CLERK_PUBLISHABLE_KEY}>
        <ConvexProviderWithClerk client={client} useAuth={useAuth}>
          <ClerkAuthActions>{children}</ClerkAuthActions>
        </ConvexProviderWithClerk>
      </ClerkProvider>
    );
  }
  // shouldHandleCode={false}: see infinidraft/src/main.tsx's history - an
  // unrelated `?code=` param (Vercel's SSO wall) used to be misread as a
  // sign-in code. Every app passed it, so it's fixed here.
  return (
    <ConvexAuthProvider
      client={client}
      shouldHandleCode={false}
      {...(convexAuthStorage ? { storage: convexAuthStorage } : {})}
    >
      <ConvexAuthActions>{children}</ConvexAuthActions>
    </ConvexAuthProvider>
  );
}
