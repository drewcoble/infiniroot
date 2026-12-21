import type { ReactNode } from "react";
import { Body, Container, Head, Html, Img, Link, Preview, Section, Text } from "@react-email/components";
import type { EmailApp } from "../../convex/lib/emailMessages";
import { colors, darkColors, fontFamily, LANDING_URL, LOGO_URL, wordmarkSuffix } from "../brand";

interface EmailLayoutProps {
  // The inbox preview line shown after the subject.
  preview: string;
  // Why they got this email, in the footer.
  reason: string;
  children: ReactNode;
}

// Dark mode for mail apps that support prefers-color-scheme. Inline styles
// carry the light colors, so these need !important to win. React Email's
// Body repeats its background on the table cell it wraps the email in,
// hence the second .em-bg selector. Every colored
// element takes one of these classes (exported below for templates).
const darkModeCss = `
  @media (prefers-color-scheme: dark) {
    .em-bg,
    .em-bg > table > tbody > tr > td { background-color: ${darkColors.bg} !important; }
    .em-card { background-color: ${darkColors.card} !important; border-color: ${darkColors.line} !important; }
    .em-text { color: ${darkColors.text} !important; }
    .em-muted { color: ${darkColors.muted} !important; }
    .em-accent { color: ${darkColors.accent} !important; }
    .em-brown { color: ${darkColors.brown} !important; }
    .em-button { background-color: ${darkColors.brownFill} !important; color: ${darkColors.onBrown} !important; }
  }
`;

// An app's name, "infini" plus its suffix in saddlebrown, the way the apps'
// own wordmarks color it. `bold` makes the suffix stand out in body text;
// headings are bold already.
export function AppName({ app, bold = false }: { app: EmailApp; bold?: boolean }) {
  return (
    <>
      infini
      <span
        className="em-brown"
        style={{ color: colors.brown, ...(bold ? { fontWeight: 700 } : {}) }}
      >
        {wordmarkSuffix(app)}
      </span>
    </>
  );
}

// The glass-cards frame every email shares: the infinifantasy logo and
// wordmark above the card, the message in one card, a short footer below.
export function EmailLayout({ preview, reason, children }: EmailLayoutProps) {
  return (
    <Html lang="en">
      <Head>
        <meta name="color-scheme" content="light dark" />
        <meta name="supported-color-schemes" content="light dark" />
        <style>{darkModeCss}</style>
      </Head>
      <Preview>{preview}</Preview>
      <Body className="em-bg" style={body}>
        <Container style={container}>
          <Section style={header}>
            <Img src={LOGO_URL} alt="" width="56" height="56" style={logo} />
            <Text className="em-text" style={wordmark}>
              <AppName app={null} />
            </Text>
          </Section>
          <Section className="em-card" style={card}>
            {children}
          </Section>
          <Text className="em-muted" style={footer}>
            {reason}
            <br />
            <Link href={LANDING_URL} className="em-accent" style={footerLink}>
              infinifantasy.com
            </Link>
          </Text>
        </Container>
      </Body>
    </Html>
  );
}

// Class names for content inside the card, so it follows dark mode too.
export const textClass = "em-text";
export const mutedClass = "em-muted";
export const buttonClass = "em-button";

// Shared text styles for the content inside the card.
export const heading = {
  margin: "0 0 16px",
  color: colors.text,
  fontFamily,
  fontSize: "24px",
  lineHeight: "32px",
  fontWeight: 700,
} as const;

export const paragraph = {
  margin: "0 0 16px",
  color: colors.text,
  fontFamily,
  fontSize: "16px",
  lineHeight: "26px",
} as const;

export const finePrint = {
  margin: "24px 0 0",
  color: colors.muted,
  fontFamily,
  fontSize: "14px",
  lineHeight: "22px",
} as const;

export const button = {
  display: "inline-block",
  margin: "8px 0 0",
  padding: "12px 24px",
  borderRadius: "8px",
  backgroundColor: colors.brownFill,
  color: colors.onBrown,
  fontFamily,
  fontSize: "16px",
  fontWeight: 600,
  textDecoration: "none",
} as const;

const body = {
  margin: 0,
  padding: "40px 16px",
  backgroundColor: colors.bg,
  fontFamily,
} as const;

const container = { maxWidth: "480px", margin: "0 auto" } as const;

const header = { textAlign: "center", paddingBottom: "24px" } as const;

const logo = { display: "block", margin: "0 auto" } as const;

// Negative top margin: logo.png has transparent space under the mark, so
// this pulls the wordmark up to half the gap it had. Outlook ignores
// negative margins and just shows the wider gap.
const wordmark = {
  margin: "-6px 0 0",
  color: colors.text,
  fontFamily,
  fontSize: "22px",
  lineHeight: "28px",
  fontWeight: 700,
  letterSpacing: "-0.01em",
} as const;

const card = {
  padding: "32px",
  borderRadius: "12px",
  border: `1px solid ${colors.line}`,
  backgroundColor: colors.card,
} as const;

const footer = {
  margin: "24px 0 0",
  color: colors.muted,
  fontFamily,
  fontSize: "13px",
  lineHeight: "20px",
  textAlign: "center",
} as const;

const footerLink = { color: colors.accent, textDecoration: "none" } as const;
