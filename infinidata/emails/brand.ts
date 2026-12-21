import type { EmailApp } from "../convex/lib/emailMessages";

// Colors and names for every email, matching the marketing site
// (infinifantasy/src/styles.css, which mirrors shared-core/colors.ts).
// Emails are light by default, the site's paper theme, and switch to its
// dark theme where the mail app supports prefers-color-scheme (Apple Mail).
// Gmail's dark mode recolors light emails to dark by itself; it would also
// flip a dark email to light, which is why light is the default. Solid
// colors only: most mail clients drop rgba and CSS variables.
export const colors = {
  bg: "#f5f4ef",
  card: "#fbfaf6",
  line: "#e2e0d8",
  text: "#12161c",
  muted: "#5c5f66",
  accent: "#8f5f1f",
  brown: "#8b4513",
  brownFill: "#af591e",
  onBrown: "#ffffff",
} as const;

export const darkColors = {
  bg: "#0c1310",
  card: "#121b17",
  line: "#26322c",
  text: "#f5f4ef",
  muted: "#909296",
  accent: "#deb887",
  brown: "#af591e",
  brownFill: "#8b4513",
  onBrown: "#f5f4ef",
} as const satisfies Record<keyof typeof colors, string>;

export const fontFamily =
  "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

export const LANDING_URL = "https://www.infinifantasy.com";
// The mark cropped tight (infinifantasy/public/email-logo.png, 150x71):
// logo.png has wide transparent margins, and Gmail strips the negative
// margins that could pull text up over them.
export const LOGO_URL = `${LANDING_URL}/email-logo.png`;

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

// The apps emails name when they say one account works everywhere.
// infinifaab is left out on purpose while it's held back.
export const LISTED_APPS = ["infinidraft", "infinileague", "infiniyoffs"] as const;
