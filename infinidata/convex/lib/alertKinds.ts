import { v, type Infer } from "convex/values";

/**
 * InfiniFaab's alert kinds and channels (story 106) - the shapes only, so
 * schema.ts can use them without importing any Convex function. Writing and
 * reading alerts lives in lib/alerts.ts and infinileague/auction/alerts.ts.
 */

// Team alerts go to the team's managers; commissioner alerts to the league
// owner (InfiniFaab's commissioner - lib/access.ts's requireSeasonParticipant).
export const TEAM_ALERT_KINDS = ["outbid", "invalidBid", "closingSoon", "results"] as const;
export const COMMISSIONER_ALERT_KINDS = ["runReport", "movesNotDone", "waiverExtension"] as const;
export const ALERT_KINDS = [...TEAM_ALERT_KINDS, ...COMMISSIONER_ALERT_KINDS] as const;

export type AlertKind = (typeof ALERT_KINDS)[number];

export const alertKindValidator = v.union(
  v.literal("outbid"),
  v.literal("invalidBid"),
  v.literal("closingSoon"),
  v.literal("results"),
  v.literal("runReport"),
  v.literal("movesNotDone"),
  v.literal("waiverExtension"),
);

// Where an alert is delivered. In-app only today; email (story 117) adds
// "email" here, and each user's preferences are already kept per channel.
export const alertChannelValidator = v.literal("inApp");
export type AlertChannel = Infer<typeof alertChannelValidator>;

// The screen an alert opens: a tab of the league, and the player when it's
// about one (the Bids tab opens that player's bid sheet).
export const alertLinkValidator = v.object({
  tab: v.union(v.literal("myBids"), v.literal("results"), v.literal("dashboard")),
  fpid: v.optional(v.number()),
});
export type AlertLink = Infer<typeof alertLinkValidator>;
