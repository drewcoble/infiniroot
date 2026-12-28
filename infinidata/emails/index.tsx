import { render } from "react-email";
import type { ReactElement } from "react";
import type { EmailApp, EmailMessage } from "../convex/lib/emailMessages";
import WelcomeEmail, { welcomeSubject } from "./welcome";
import YahooReconnectEmail, { YAHOO_RECONNECT_SUBJECT } from "./yahooReconnect";

export interface EmailContext {
  app: EmailApp;
  // The app's own origin, or the landing site when there's no app.
  appUrl: string;
  canReply: boolean;
}

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

function build(message: EmailMessage, context: EmailContext): { subject: string; element: ReactElement } {
  switch (message.template) {
    case "welcome":
      return {
        subject: welcomeSubject(context.app),
        element: <WelcomeEmail {...context} name={message.data.name} />,
      };
    case "yahooReconnect":
      return {
        subject: YAHOO_RECONNECT_SUBJECT,
        element: <YahooReconnectEmail link={message.data.link} />,
      };
  }
}

// Every email goes out as HTML plus a plain-text copy: some clients show
// only the text, and spam filters score HTML-only mail worse.
export async function renderEmail(message: EmailMessage, context: EmailContext): Promise<RenderedEmail> {
  const { subject, element } = build(message, context);
  const [html, text] = await Promise.all([
    render(element),
    // html-to-text uppercases headings by default, which would turn the
    // lowercase app names into INFINILEAGUE.
    render(element, {
      plainText: true,
      htmlToTextOptions: { selectors: [{ selector: "h1", options: { uppercase: false } }] },
    }),
  ]);
  return { subject, html, text };
}
