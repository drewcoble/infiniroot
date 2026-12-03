import { createFileRoute, Navigate } from "@tanstack/react-router";

export const Route = createFileRoute("/sign-in")({
  component: SignInPage,
});

// __root.tsx shows the sign-in form here to anyone signed out or watching
// anonymously - so this only renders once a real account is signed in.
function SignInPage() {
  return <Navigate to="/" replace />;
}
