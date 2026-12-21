import type { ReactNode } from "react";
import { Body, Container, Head, Html, Img, Link, Preview, Section, Text } from "@react-email/components";
import type { EmailApp } from "../../convex/lib/emailMessages";
import { colors, fontFamily, LANDING_URL, LOGO_URL, wordmarkSuffix } from "../brand";

interface EmailLayoutProps {
  app: EmailApp;
  // The inbox preview line shown after the subject.
  preview: string;
  // Why they got this email, in the footer.
  reason: string;
  children: ReactNode;
}

// The glass-cards frame every email shares: logo and wordmark above the
// card, the message in one card, a short footer below.
export function EmailLayout({ app, preview, reason, children }: EmailLayoutProps) {
  return (
    <Html lang="en">
      <Head>
        <meta name="color-scheme" content="dark" />
        <meta name="supported-color-schemes" content="dark" />
      </Head>
      <Preview>{preview}</Preview>
      <Body style={body}>
        <Container style={container}>
          <Section style={header}>
            <Img src={LOGO_URL} alt="" width="56" height="56" style={logo} />
            <Text style={wordmark}>
              infini<span style={{ color: colors.brown }}>{wordmarkSuffix(app)}</span>
            </Text>
          </Section>
          <Section style={card}>{children}</Section>
          <Text style={footer}>
            {reason}
            <br />
            <Link href={LANDING_URL} style={footerLink}>
              infinifantasy.com
            </Link>
          </Text>
        </Container>
      </Body>
    </Html>
  );
}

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

const logo = { display: "inline-block", margin: "0 auto" } as const;

const wordmark = {
  margin: "8px 0 0",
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
