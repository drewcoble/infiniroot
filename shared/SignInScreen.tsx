import type { ReactNode } from "react";
import { Stack, Text } from "@mantine/core";
import { AuthPanel } from "./AuthPanel";
import { AUTH_PROVIDER } from "./auth/authProvider";
import { ClerkSignIn } from "./auth/ClerkSignIn";
import { SIGN_IN_APPS, type SignInApp } from "./auth/signInApps";
import { PageContainer } from "./PageContainer";
import { SignedOutHeader } from "./SignedOutHeader";

interface SignInScreenProps {
  // The app showing it: "to continue to infini<app>", and the account's
  // app in the Clerk sign-in's app list.
  app: SignInApp;
  // Shown above the sign-in, like InfiniFaab's invite preview.
  children?: ReactNode;
  // InfiniDraft lands on its dashboard after signing in or out. Under Clerk
  // it's used after sign-out only: signing in keeps people on the page
  // they started on (story 168).
  afterAuthChange?: () => void;
  // Convex Auth builds only (removed in the cutover story): a line above
  // the password form, which form shows first, and whether the current
  // session is anonymous (infiniyoffs' public leagues).
  intro?: string;
  initialMode?: "signIn" | "signUp";
  anonymous?: boolean;
}

// What every app's __root.tsx shows to someone signed out. With
// VITE_AUTH_PROVIDER=clerk that's the one shared sign-in (story 168);
// otherwise Convex Auth's password form, as before.
export function SignInScreen({
  app,
  children,
  afterAuthChange,
  intro,
  initialMode,
  anonymous,
}: SignInScreenProps) {
  if (AUTH_PROVIDER === "clerk") {
    return (
      <ClerkSignIn app={app} {...(afterAuthChange ? { afterSignOut: afterAuthChange } : {})}>
        {children}
      </ClerkSignIn>
    );
  }

  return (
    <PageContainer>
      <Stack gap="md">
        <SignedOutHeader wordmark={SIGN_IN_APPS[app].wordmark} />
        <Stack gap="md" maw={420} mx="auto">
          {children}
          {intro && <Text c="dimmed">{intro}</Text>}
          <AuthPanel
            {...(afterAuthChange ? { afterAuthChange } : {})}
            {...(initialMode ? { initialMode } : {})}
            {...(anonymous !== undefined ? { anonymous } : {})}
          />
        </Stack>
      </Stack>
    </PageContainer>
  );
}
