import { Button, Heading, Text } from "@react-email/components";
import { Fragment } from "react";
import type { EmailApp } from "../convex/lib/emailMessages";
import { ALL_APPS, appName } from "./brand";
import {
  AppName,
  button,
  buttonClass,
  EmailLayout,
  finePrint,
  heading,
  mutedClass,
  paragraph,
  textClass,
} from "./components/EmailLayout";

export interface WelcomeEmailProps {
  app: EmailApp;
  appUrl: string;
  name: string | null;
  // Shows the "just reply" line only when replies reach someone.
  canReply: boolean;
}

export function welcomeSubject(app: EmailApp): string {
  return `Welcome to ${appName(app)}`;
}

// "infinidraft, infinileague, infinifaab and infiniyoffs", with the app
// they signed up in colored like its wordmark.
function appList(app: EmailApp) {
  return ALL_APPS.map((each, i) => (
    <Fragment key={each}>
      {i === 0 ? "" : i === ALL_APPS.length - 1 ? " and " : ", "}
      {each === app ? <AppName app={each} /> : appName(each)}
    </Fragment>
  ));
}

// Story 178: short, named for the app they signed up in, one button back to
// it, and a line that the same account works in every app. No marketing.
export default function WelcomeEmail({ app, appUrl, name, canReply }: WelcomeEmailProps) {
  const firstName = name?.trim().split(/\s+/)[0];
  return (
    <EmailLayout
      preview="Your account is ready."
      reason="You're getting this because you just created an infinifantasy account."
    >
      <Heading as="h1" className={textClass} style={heading}>
        Welcome to <AppName app={app} />
      </Heading>
      <Text className={textClass} style={paragraph}>
        Hi {firstName || "there"}, your account is all set.
      </Text>
      <Text className={textClass} style={paragraph}>
        The same sign-in works in {appList(app)}, so you can try any of them without making a new
        account.
      </Text>
      <Button href={appUrl} className={buttonClass} style={button}>
        Open {appName(app)}
      </Button>
      {canReply && (
        <Text className={mutedClass} style={finePrint}>
          Questions or ideas? Just reply to this email. A real person reads every one.
        </Text>
      )}
    </EmailLayout>
  );
}

WelcomeEmail.PreviewProps = {
  app: "infinileague",
  appUrl: "https://league.infinifantasy.com",
  name: "Drew Coble",
  canReply: true,
} satisfies WelcomeEmailProps;
