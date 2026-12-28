// The four web apps that share one sign-in (epic 160). The ids match
// infinidata/convex/schema.ts's signInAppValidator, which records the app a
// new account was created in.
export type SignInApp = "infinileague" | "infinidraft" | "infiniyoffs" | "infinifaab";

interface SignInAppInfo {
  // The part after "infini" in the app's wordmark, as AppLogo shows it.
  wordmark: string;
  // One line on what the app is for, on the desktop sign-in's app list.
  description: string;
}

// In the order the desktop sign-in lists them (board L03DesktopSignIn).
export const SIGN_IN_APPS: Record<SignInApp, SignInAppInfo> = {
  infinileague: { wordmark: "league", description: "Leagues, lineups, matchups and trades" },
  infinidraft: { wordmark: "draft", description: "Draft room and rankings" },
  infiniyoffs: { wordmark: "yoffs", description: "Playoff brackets" },
  infinifaab: { wordmark: "faab", description: "Live FAAB auctions" },
};

export const SIGN_IN_APP_ORDER = Object.keys(SIGN_IN_APPS) as SignInApp[];
