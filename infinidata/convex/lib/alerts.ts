import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { internal } from "../_generated/api";
import type { AlertChannel, AlertKind, AlertLink } from "./alertKinds";
import { dailyRunAfterDays } from "./timezone";

/**
 * InfiniFaab's in-app alerts (story 106): who gets each alert, writing it
 * once per user, and the hooks the bidding engine calls.
 *
 * The bidding engine never writes alerts itself. Each hook below only
 * schedules a job (infinileague/auction/alerts.ts) to run right after the
 * transaction commits, so a bid's own transaction gains one scheduler write
 * and no reads of other users' data, and two bids on different players
 * never conflict over an alert row. Each job re-reads the facts when it
 * runs: an outbid team that took the lead back, or a short-a-drop flag that
 * cleared, alerts no one. A flag that clears after its alert went out marks
 * that alert read (story 242).
 */

export const CLOSING_SOON_MS = 60 * 60 * 1000;
// A closing-soon job that runs a little early or late still counts; one
// left over from before the close moved much later does nothing (the close
// that moved it scheduled its own).
export const CLOSING_SOON_SLACK_MS = 5 * 60 * 1000;
export const ALERT_RETENTION_MS = 60 * 24 * 60 * 60 * 1000;

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

// "Tuesday 10:00 PM EST", in the league's time zone.
export function formatAlertTime(ms: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "long",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  })
    .format(ms)
    .replace(",", "");
}

export function cycleLabel(cycle: Doc<"faAuctionCycles">): string {
  switch (cycle.type ?? "weekly") {
    case "daily":
      return "daily run";
    case "manual":
      return "commissioner's run";
    case "playerDrop":
      return "drop window";
    default:
      return "weekly run";
  }
}

// The day of the run a failed win would move to: the day after this run
// closes (closeCycle's carryFailedWins - the weekly run when that's its own
// day, else that day's daily run; either way, that day). Null without the
// league's settings.
export function nextRunDay(
  closesAt: number,
  settings: Doc<"faAuctionSettings"> | null,
): string | null {
  if (!settings) return null;
  const run = dailyRunAfterDays(
    closesAt,
    1,
    settings.closeHour,
    settings.closeMinute,
    settings.timeZone,
  );
  return WEEKDAYS[run.weekday] ?? null;
}

export async function readAuctionSettings(
  ctx: Pick<QueryCtx, "db">,
  seasonId: Id<"seasons">,
): Promise<Doc<"faAuctionSettings"> | null> {
  return await ctx.db
    .query("faAuctionSettings")
    .withIndex("by_season", (q) => q.eq("seasonId", seasonId))
    .unique();
}

// The league's time zone for alert text - the auction's own, else Eastern.
export function alertTimeZone(settings: Doc<"faAuctionSettings"> | null): string {
  return settings?.timeZone ?? "America/New_York";
}

export async function playerName(ctx: Pick<QueryCtx, "db">, fpid: number): Promise<string> {
  const player = await ctx.db
    .query("players")
    .withIndex("by_fpid", (q) => q.eq("fpid", fpid))
    .first();
  return player?.name ?? `Player #${fpid}`;
}

// A team's managers: its members, plus the commissioner when it's the
// commissioner's own team (which has no member row).
export async function teamRecipients(
  ctx: Pick<QueryCtx, "db">,
  team: Doc<"seasonTeams">,
  league: Doc<"leagues"> | null,
): Promise<Id<"users">[]> {
  const members = await ctx.db
    .query("leagueTeamMembers")
    .withIndex("by_team_user", (q) => q.eq("teamId", team._id))
    .collect();
  const users = new Set(members.map((m) => m.userId));
  if (team.isSelf && league) users.add(league.ownerId);
  return [...users];
}

export interface AlertDraft {
  seasonId: Id<"seasons">;
  kind: AlertKind;
  title: string;
  body: string;
  urgent: boolean;
  link: AlertLink;
  key: string;
  // "once": a key alerts a user one time, ever. "refresh": an unread alert
  // with the same key is updated in place (the newest price, back to the
  // top of the list); a read one gets a new alert.
  mode: "once" | "refresh";
}

const CHANNEL: AlertChannel = "inApp";

export async function isAlertOff(
  ctx: Pick<QueryCtx, "db">,
  userId: Id<"users">,
  kind: AlertKind,
  channel: AlertChannel,
): Promise<boolean> {
  const prefs = await ctx.db
    .query("faAlertPrefs")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .unique();
  return prefs?.off.some((o) => o.kind === kind && o.channel === channel) ?? false;
}

// Writes the alert for each user who has its kind on. Returns how many
// users it reached (new or refreshed).
export async function deliverAlert(
  ctx: MutationCtx,
  userIds: Iterable<Id<"users">>,
  draft: AlertDraft,
  now: number,
): Promise<number> {
  // A job that outlived its league (deleted while it was queued) has no
  // one to tell, and its alert would never be cleared (story 264).
  if ((await ctx.db.get(draft.seasonId)) === null) return 0;
  let delivered = 0;
  for (const userId of new Set(userIds)) {
    if (await isAlertOff(ctx, userId, draft.kind, CHANNEL)) continue;
    if (draft.mode === "once") {
      const existing = await ctx.db
        .query("faAlerts")
        .withIndex("by_user_key_read", (q) => q.eq("userId", userId).eq("key", draft.key))
        .first();
      if (existing) continue;
    } else {
      const unread = await ctx.db
        .query("faAlerts")
        .withIndex("by_user_key_read", (q) =>
          q.eq("userId", userId).eq("key", draft.key).eq("readAt", undefined),
        )
        .first();
      if (unread) {
        await ctx.db.patch(unread._id, {
          title: draft.title,
          body: draft.body,
          createdAt: now,
        });
        delivered++;
        continue;
      }
    }
    await ctx.db.insert("faAlerts", {
      userId,
      seasonId: draft.seasonId,
      kind: draft.kind,
      channel: CHANNEL,
      title: draft.title,
      body: draft.body,
      urgent: draft.urgent,
      link: draft.link,
      key: draft.key,
      createdAt: now,
    });
    delivered++;
  }
  return delivered;
}

// ---- Hooks for the bidding engine: each only schedules a job. ----

// A team lost the lead on a player (bids.ts's placeBid and applyWaiver,
// ranking.ts's re-rank after the waiver order moves).
export async function scheduleOutbidAlert(
  ctx: MutationCtx,
  args: { cycleId: Id<"faAuctionCycles">; fpid: number; teamId: Id<"seasonTeams"> },
): Promise<void> {
  await ctx.scheduler.runAfter(0, internal.infinileague.auction.alerts.notifyOutbid, args);
}

// A leading bid was just flagged short a drop (dropList.ts's
// revalidateTeamDrops).
export async function scheduleInvalidBidAlert(
  ctx: MutationCtx,
  bidId: Id<"faAuctionBids">,
): Promise<void> {
  await ctx.scheduler.runAfter(0, internal.infinileague.auction.alerts.notifyInvalidBid, {
    bidId,
  });
}

// Why a flagged bid's short-a-drop flag went away: the team has a drop for
// it again, it no longer leads (only leading bids need one), or the bid
// itself is gone (a canceled $0 bid, a player who cleared waivers).
export type InvalidBidClearedReason = "fixed" | "notLeading" | "removed";

// A bid's short-a-drop flag just cleared, or a flagged bid was removed
// (dropList.ts's revalidateTeamDrops, bids.ts's cancelBid,
// waiverPlayersData.ts): its invalid-bid alerts are marked read and say so
// (story 242). Everything the job needs rides along, since the bid may be
// gone by then. Only flagged bids schedule this.
export async function scheduleInvalidBidCleared(
  ctx: MutationCtx,
  bid: Doc<"faAuctionBids">,
  reason: InvalidBidClearedReason,
): Promise<void> {
  if (bid.shortDropAt === undefined) return;
  await ctx.scheduler.runAfter(0, internal.infinileague.auction.alerts.clearInvalidBidAlerts, {
    bidId: bid._id,
    seasonId: bid.seasonId,
    teamId: bid.teamId,
    fpid: bid.fpid,
    shortDropAt: bid.shortDropAt,
    reason,
  });
}

// A run's closing-soon alerts, an hour before it closes (auctionClose.ts's
// scheduleCycleClose). Skipped when the close is already within the hour -
// a run that opens that close has no bids to warn about yet, and an
// anti-snipe extension already had its alert.
export async function scheduleClosingSoonAlert(
  ctx: MutationCtx,
  cycleId: Id<"faAuctionCycles">,
  closesAt: number,
): Promise<void> {
  const at = closesAt - CLOSING_SOON_MS;
  if (at <= Date.now()) return;
  await ctx.scheduler.runAt(at, internal.infinileague.auction.alerts.notifyClosingSoon, {
    cycleId,
  });
}

// A run closed (cycles.ts's closeCycleHandler): results for every team that
// bid, and the commissioner's alerts.
export async function scheduleRunClosedAlerts(
  ctx: MutationCtx,
  cycleId: Id<"faAuctionCycles">,
): Promise<void> {
  await ctx.scheduler.runAfter(0, internal.infinileague.auction.alerts.notifyRunClosed, {
    cycleId,
  });
}

// A win's move was just flagged late on the platform (moveChecks.ts).
export async function scheduleMoveLateAlert(
  ctx: MutationCtx,
  checkId: Id<"faAuctionMoveChecks">,
): Promise<void> {
  await ctx.scheduler.runAfter(0, internal.infinileague.auction.alerts.notifyMoveLate, {
    checkId,
  });
}
