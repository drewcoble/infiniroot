import { createRootRoute, Outlet, useLocation } from "@tanstack/react-router";
// convex/react's useConvexAuth, not @convex-dev/auth/react's - same reason
// as the other two apps' __root.tsx: this one waits for server confirmation
// of the token, not just "we have some token value in local state".
import { useConvexAuth } from "convex/react";
import { SignInScreen } from "@shared/SignInScreen";
import { useEnsureCurrentUser } from "@shared/auth/useEnsureCurrentUser";
import { LoadingSplash, useLoadingSplash } from "@shared/LoadingSplash";
import { RouteErrorFallback } from "@shared/RouteErrorFallback";
import { InvitePreview } from "../components/InvitePreview";

export const Route = createRootRoute({
  component: RootComponent,
  errorComponent: RouteErrorFallback,
});

function RootComponent() {
  const { isAuthenticated, isLoading } = useConvexAuth();
  // Upserts the shared userProfiles row on sign-in (and, under Clerk, links
  // the account to our users row first) - same call every app's __root.tsx
  // makes.
  const linkingUser = useEnsureCurrentUser("infinifaab", isAuthenticated);
  const loading = isLoading || linkingUser;

  useLoadingSplash(loading);

  return (
    <>
      <RootContent isLoading={loading} isAuthenticated={isAuthenticated} />
      <LoadingSplash wordmark="faab" />
    </>
  );
}

function RootContent({
  isLoading,
  isAuthenticated,
}: {
  isLoading: boolean;
  isAuthenticated: boolean;
}) {
  // An invite link's token, so a signed-out visitor sees which league and
  // team they're joining before they sign in (story 109).
  const pathname = useLocation().pathname;
  const inviteToken = /^\/join\/([^/]+)\/?$/.exec(pathname)?.[1] ?? null;

  // The splash covers the whole viewport while auth resolves.
  if (isLoading) {
    return null;
  }

  if (!isAuthenticated) {
    return (
      <SignInScreen app="infinifaab">
        {inviteToken && <InvitePreview token={inviteToken} />}
      </SignInScreen>
    );
  }

  return <Outlet />;
}
