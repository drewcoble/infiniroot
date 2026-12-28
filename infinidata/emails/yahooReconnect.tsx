import { Button, Text } from "react-email";
import { button, buttonClass, EmailLayout, paragraph, textClass } from "./components/EmailLayout";

export interface YahooReconnectEmailProps {
  // The app's reconnect page, or null when its base URL isn't set (the email
  // then goes out without a button, as it always has).
  link: string | null;
}

export const YAHOO_RECONNECT_SUBJECT = "Reconnect Yahoo to keep InfiniFaab running";

// Story 513: the email half of a dead Yahoo token alert
// (convex/infinidraft/yahoo/alerts.ts notifyTokenFailure), moved off the old
// raw-fetch sender (since deleted) so it goes through internal.email.send and its
// do-not-send check. Same subject, words and link as before.
export default function YahooReconnectEmail({ link }: YahooReconnectEmailProps) {
  return (
    <EmailLayout
      preview="InfiniFaab can't read your league until you reconnect Yahoo."
      reason="You're getting this because your Yahoo connection in InfiniFaab stopped working."
    >
      <Text className={textClass} style={paragraph}>
        Your Yahoo connection stopped working, so InfiniFaab can't read your league until you
        reconnect.
      </Text>
      {link && (
        <Button href={link} className={buttonClass} style={button}>
          Reconnect Yahoo
        </Button>
      )}
    </EmailLayout>
  );
}

YahooReconnectEmail.PreviewProps = {
  link: "https://bid.infinifantasy.com/?yahooReconnect=1",
} satisfies YahooReconnectEmailProps;
