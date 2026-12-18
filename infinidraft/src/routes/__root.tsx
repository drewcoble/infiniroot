import {
  createRootRoute,
  Outlet,
  useLocation,
  useNavigate,
} from "@tanstack/react-router";
import { Stack, Text } from "@mantine/core";
// convex/react's useConvexAuth, NOT @convex-dev/auth/react's - the latter's
// isAuthenticated only means "we have some token value in local state"
// (tokenState !== null), true the instant a token is read from storage or a
// sign-in call returns, with no guarantee the server has actually accepted
// it yet. This one is explicitly documented as "the server has confirmed
// the current token" (see node_modules/convex/dist/esm-types/react/
// ConvexAuthState.d.ts) - the reliable signal for "is it safe to run an
// authenticated query," which is exactly what gates <Outlet/> below.
import { useConvexAuth } from "convex/react";
import { AuthPanel } from "@shared/AuthPanel";
import { useEnsureCurrentUser } from "@shared/auth/useEnsureCurrentUser";
import { PageContainer } from "@shared/PageContainer";
import { RouteErrorFallback } from "@shared/RouteErrorFallback";
import { SignedOutHeader } from "@shared/SignedOutHeader";
import { LoadingSplash, useLoadingSplash } from "@shared/LoadingSplash";

export const Route = createRootRoute({
  component: RootComponent,
  errorComponent: RouteErrorFallback,
});

function RootComponent() {
  const navigate = useNavigate();
  const { isAuthenticated, isLoading } = useConvexAuth();
  // The TV board (/board/$leagueId) and the Report Card (/reportCard/
  // $leagueId) are readonly pages meant to be shared with anyone via link
  // (e.g. cast on a TV during a live auction, or dropped in the league
  // group chat after a draft) - they must never sit behind this sign-in
  // wall, so they're exempted here rather than nested under a protected
  // layout route (see each route file's own comment for why it isn't
  // nested under one already).
  const { pathname } = useLocation();
  const isPublicRoute =
    pathname.startsWith("/board/") || pathname.startsWith("/reportCard/");

  // Upserts the shared userProfiles row on sign-in (and, under Clerk, links
  // the account to our users row first) - same call every app's __root.tsx
  // makes.
  const linkingUser = useEnsureCurrentUser("infinidraft", isAuthenticated);
  const loading = isLoading || linkingUser;

  // Public pages never wait on auth, so they never hold the splash.
  useLoadingSplash(loading && !isPublicRoute);

  return (
    <>
      <RootContent
        isPublicRoute={isPublicRoute}
        isLoading={loading}
        isAuthenticated={isAuthenticated}
        onAuthChange={() => void navigate({ to: "/", replace: true })}
      />
      <LoadingSplash wordmark="draft" />
    </>
  );
}

function RootContent({
  isPublicRoute,
  isLoading,
  isAuthenticated,
  onAuthChange,
}: {
  isPublicRoute: boolean;
  isLoading: boolean;
  isAuthenticated: boolean;
  onAuthChange: () => void;
}) {
  if (isPublicRoute) {
    return <Outlet />;
  }

  // The splash covers the whole viewport while auth resolves.
  if (isLoading) {
    return null;
  }

  if (!isAuthenticated) {
    return (
      <PageContainer>
        <Stack gap="md">
          <SignedOutHeader wordmark="draft" />
          <Stack gap="md" maw={420} mx="auto">
            <Text c="dimmed">Sign in to view projections and draft.</Text>
            <AuthPanel afterAuthChange={onAuthChange} />
          </Stack>
        </Stack>
      </PageContainer>
    );
  }

  return <Outlet />;
}
