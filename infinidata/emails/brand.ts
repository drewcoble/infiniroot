import type { EmailApp } from "../convex/lib/emailMessages";

// Colors and names for every email, matching the marketing site
// (infinifantasy/src/styles.css, which mirrors shared-core/colors.ts).
// Emails are dark-first like the site, with solid colors only: most mail
// clients drop rgba and CSS variables.
export const colors = {
  bg: "#0c1310",
  card: "#121b17",
  line: "#26322c",
  text: "#f5f4ef",
  muted: "#909296",
  accent: "#deb887",
  brown: "#af591e",
  brownFill: "#8b4513",
  onBrown: "#f5f4ef",
} as const;

export const fontFamily =
  "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

export const LANDING_URL = "https://www.infinifantasy.com";
export const LOGO_URL = `${LANDING_URL}/logo.png`;

// The part of each wordmark after "infini", in saddlebrown.
const SUFFIX: Record<NonNullable<EmailApp> | "fantasy", string> = {
  infinidraft: "draft",
  infinileague: "league",
  infinifaab: "faab",
  infiniyoffs: "yoffs",
  fantasy: "fantasy",
};

export function wordmarkSuffix(app: EmailApp): string {
  return SUFFIX[app ?? "fantasy"];
}

export function appName(app: EmailApp): string {
  return `infini${wordmarkSuffix(app)}`;
}

export const ALL_APP_NAMES = ["infinidraft", "infinileague", "infinifaab", "infiniyoffs"];
