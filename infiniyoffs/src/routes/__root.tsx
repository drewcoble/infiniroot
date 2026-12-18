import { useEffect, useRef, useState } from "react";
import { createRootRoute, Outlet, useLocation } from "@tanstack/react-router";
import { Stack, Text } from "@mantine/core";
// convex/react's useConvexAuth, not @convex-dev/auth/react's - same reason
// as the other apps' __root.tsx: this one waits for server confirmation
// of the token, not just "we have some token value in local state".
import { useConvexAuth, useQuery } from "convex/react";
import { api } from "@infinidata/api";
import { AuthPanel } from "@shared/AuthPanel";
import { AUTH_PROVIDER, useAppAuthActions } from "@shared/auth/authProvider";
import { useEnsureCurrentUser } from "@shared/auth/useEnsureCurrentUser";
import { useWatchedLeagueIds } from "../lib/watchedLeagues";
import { LoadingSplash, useLoadingSplash } from "@shared/LoadingSplash";
import { PageContainer } from "@shared/PageContainer";
import { RouteErrorFallback } from "@shared/RouteErrorFallback";
import { SignedOutHeader } from "@shared/SignedOutHeader";

export const Route = createRootRoute({
  component: RootComponent,
  errorComponent: RouteErrorFallback,
});

function RootComponent() {
  const { isAuthenticated, isLoading } = useConvexAuth();
  const pathname = useLocation().pathname;
  // Invite links mostly bring new people - show them sign-up first.
  const invited = /^\/(invite|join)\//.test(pathname);
  const account = useQuery(api.infiniyoffs.leagues.getAccount, isAuthenticated ? {} : "skip");
  const anonymous = account?.isAnonymous === true;
  const signedIn = account != null && !anonymous;

  // Public leagues need no account: a league page, or the dashboard with
  // this browser's watched leagues. Someone signed out there is signed in
  // anonymously, and that session sees those pages and nothing else.
  const leagueId = /^\/league\/([^/]+)/.exec(pathname)?.[1];
  const watchedIds = useWatchedLeagueIds();
  const candidates = leagueId ? [leagueId] : pathname === "/" ? watchedIds : [];
  const publicSeasons = useQuery(
    api.infiniyoffs.leagues.getPublicSeasons,
    candidates.length > 0 && !signedIn ? { seasonIds: candidates } : "skip",
  );
  const publicPending = candidates.length > 0 && !signedIn && publicSeasons === undefined;
  const canWatch = (publicSeasons?.length ?? 0) > 0;

  // Clerk builds have no anonymous sign-in (signInAnonymously is null), so
  // a public-league visitor gets the sign-in form until signed-out viewing
  // lands with the Clerk cutover (epic 160).
  const { signInAnonymously } = useAppAuthActions();
  const signingIn = useRef(false);
  // Couldn't sign in anonymously - the sign-in form instead.
  const [anonymousFailed, setAnonymousFailed] = useState(false);
  useEffect(() => {
    if (canWatch && !isLoading && !isAuthenticated && !signingIn.current) {
      if (!signInAnonymously) {
        setAnonymousFailed(true);
        return;
      }
      signingIn.current = true;
      signInAnonymously()
        .catch(() => setAnonymousFailed(true))
        .finally(() => (signingIn.current = false));
    }
  }, [canWatch, isLoading, isAuthenticated, signInAnonymously]);

  // Upserts the shared userProfiles row on sign-in - same call the other
  // apps' __root.tsx make. Not for an anonymous visitor. Under Clerk (no
  // anonymous visitors) it runs on any sign-in: it's what links the Clerk
  // account to our users row, and until then getAccount is null.
  const linkingUser = useEnsureCurrentUser(
    "infiniyoffs",
    AUTH_PROVIDER === "clerk" ? isAuthenticated : signedIn,
  );

  const loading =
    isLoading ||
    linkingUser ||
    publicPending ||
    (isAuthenticated ? account === undefined : canWatch && !anonymousFailed);
  useLoadingSplash(loading);

  return (
    <>
      <RootContent
        isLoading={loading}
        isAuthenticated={signedIn || (anonymous && canWatch)}
        anonymous={anonymous}
        invited={invited}
      />
      <LoadingSplash wordmark="yoffs" />
    </>
  );
}

function RootContent({
  isLoading,
  isAuthenticated,
  anonymous,
  invited,
}: {
  isLoading: boolean;
  isAuthenticated: boolean;
  anonymous: boolean;
  invited: boolean;
}) {
  // The splash covers the whole viewport while auth resolves.
  if (isLoading) return null;

  if (!isAuthenticated) {
    return (
      <PageContainer>
        <Stack gap="md">
          <SignedOutHeader wordmark="yoffs" />
          <Stack gap="md" maw={420} mx="auto">
            <Text c="dimmed">
              Sign in with your infinidraft/infinileague/infinifaab account to
              continue - infiniyoffs shares the same login.
            </Text>
            <AuthPanel
              initialMode={invited ? "signUp" : "signIn"}
              anonymous={anonymous}
              existingAccountHint="if you already have an infinidraft/infinileague/infinifaab account, use that same email and password here."
            />
          </Stack>
        </Stack>
      </PageContainer>
    );
  }

  return <Outlet />;
}
