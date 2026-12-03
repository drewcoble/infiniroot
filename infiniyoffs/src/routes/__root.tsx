import { useEffect, useRef, useState } from "react";
import { createRootRoute, Outlet, useLocation } from "@tanstack/react-router";
import { Stack, Text } from "@mantine/core";
// convex/react's useConvexAuth, not @convex-dev/auth/react's - same reason
// as the other apps' __root.tsx: this one waits for server confirmation
// of the token, not just "we have some token value in local state".
import { useConvexAuth, useMutation, useQuery } from "convex/react";
import { useAuthActions } from "@convex-dev/auth/react";
import { api } from "@infinidata/api";
import { AuthPanel } from "@shared/AuthPanel";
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
  // The public link signs a visitor in anonymously; that session can view
  // leagues and nothing else.
  const watching = pathname.startsWith("/watch/");
  const viewing = watching || pathname.startsWith("/league/");
  const account = useQuery(api.infiniyoffs.leagues.getAccount, isAuthenticated ? {} : "skip");
  const anonymous = account?.isAnonymous === true;
  const { signIn } = useAuthActions();
  const signingIn = useRef(false);
  // Couldn't sign in anonymously - the sign-in form instead.
  const [anonymousFailed, setAnonymousFailed] = useState(false);
  useEffect(() => {
    if (watching && !isLoading && !isAuthenticated && !signingIn.current) {
      signingIn.current = true;
      signIn("anonymous")
        .catch(() => setAnonymousFailed(true))
        .finally(() => (signingIn.current = false));
    }
  }, [watching, isLoading, isAuthenticated, signIn]);
  // Upserts the shared userProfiles row on sign-in - same call the other
  // apps' __root.tsx make. Not for an anonymous visitor.
  const ensureUser = useMutation(api.users.ensureCurrentUser);
  const signedIn = account != null && !anonymous;
  useEffect(() => {
    if (signedIn) {
      void ensureUser({});
    }
  }, [ensureUser, signedIn]);
  const loading =
    isLoading || (isAuthenticated ? account === undefined : watching && !anonymousFailed);
  useLoadingSplash(loading);

  return (
    <>
      <RootContent
        isLoading={loading}
        isAuthenticated={isAuthenticated && (!anonymous || viewing)}
        invited={invited}
      />
      <LoadingSplash wordmark="yoffs" />
    </>
  );
}

function RootContent({
  isLoading,
  isAuthenticated,
  invited,
}: {
  isLoading: boolean;
  isAuthenticated: boolean;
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
              existingAccountHint="if you already have an infinidraft/infinileague/infinifaab account, use that same email and password here."
            />
          </Stack>
        </Stack>
      </PageContainer>
    );
  }

  return <Outlet />;
}
