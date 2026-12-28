import { v } from "convex/values";
import { getCurrentUserId } from "../../lib/currentUser";
import {
  internalMutation,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";
import { internal } from "../../_generated/api";
import {
  alertKindValidator,
  type AlertKind,
  type AlertLink,
} from "../../lib/alertKinds";
import {
  ALERT_RETENTION_MS,
  CLOSING_SOON_MS,
  CLOSING_SOON_SLACK_MS,
  alertTimeZone,
  cycleLabel,
  deliverAlert,
  formatAlertTime,
  type InvalidBidClearedReason,
  nextRunDay,
  playerName,
  readAuctionSettings,
  teamRecipients,
} from "../../lib/alerts";
import { nextYahooWeeklyRun } from "../../lib/platformTiming";

/**
 * InfiniFaab's in-app alerts (story 106). The jobs below are scheduled by
 * lib/alerts.ts's hooks in the bidding engine and write each user's alerts;
 * the queries and mutations at the bottom are the app's bell.
 *
 * What each alert may say follows the bidding rules' visibility: no alert
 * ever shows another team's max bid or drop list. An outbid alert gives the
 * public price and leader only. The invalid-bid alert's reason goes only to
 * the bidding team's own managers. The commissioner's alerts name failed
 * wins the way the run report already does ("no drop left").
 */

const MAX_UNREAD_READ = 100;
const MAX_URGENT_SHOWN = 3;
const MAX_LIST = 50;
const MARK_ALL_BATCH = 200;
const PURGE_BATCH = 200;

// ---- Jobs (scheduled by lib/alerts.ts) ----

async function loadSeasonContext(
  ctx: Pick<MutationCtx, "db">,
  seasonId: Id<"seasons">,
) {
  const season = await ctx.db.get(seasonId);
  const league = season ? await ctx.db.get(season.leagueId) : null;
  const settings = await readAuctionSettings(ctx, seasonId);
  return { season, league, settings, timeZone: alertTimeZone(settings) };
}

// The team lost the lead on a player. Sent only if it still isn't leading
// when the job runs and the run is still open. Repeated outbids on the same
// player refresh one unread alert rather than stacking.
export const notifyOutbid = internalMutation({
  args: {
    cycleId: v.id("faAuctionCycles"),
    fpid: v.number(),
    teamId: v.id("seasonTeams"),
  },
  handler: async (ctx, args): Promise<void> => {
    const now = Date.now();
    const cycle = await ctx.db.get(args.cycleId);
    if (!cycle || cycle.status !== "open" || cycle.closesAt <= now) return;
    const state = await ctx.db
      .query("faAuctionState")
      .withIndex("by_cycle_fpid", (q) => q.eq("cycleId", args.cycleId).eq("fpid", args.fpid))
      .unique();
    if (!state?.leadingTeamId || state.leadingTeamId === args.teamId) return;
    const team = await ctx.db.get(args.teamId);
    if (!team) return;
    const { league, timeZone } = await loadSeasonContext(ctx, cycle.seasonId);
    const leader = await ctx.db.get(state.leadingTeamId);
    const name = await playerName(ctx, args.fpid);

    await deliverAlert(
      ctx,
      await teamRecipients(ctx, team, league),
      {
        seasonId: cycle.seasonId,
        kind: "outbid",
        title: `Outbid on ${name}`,
        body:
          `${leader?.name ?? "Another team"} now leads ${name} at $${state.currentPrice}` +
          `${state.leaderOnWaiver ? " on waiver" : ""}. ` +
          `Raise your max before the ${cycleLabel(cycle)} closes ${formatAlertTime(cycle.closesAt, timeZone)}.`,
        urgent: true,
        link: { tab: "myBids", fpid: args.fpid },
        key: `outbid:${args.cycleId}:${args.fpid}`,
        mode: "refresh",
      },
      now,
    );
  },
});

// The invalid-bid alert, in the words the user set (story 106): right away
// when a leading bid is flagged, and again with the closing-soon alerts if
// it still isn't fixed (reminder). Only the team's own managers get it.
async function sendInvalidBidAlert(
  ctx: Parameters<typeof deliverAlert>[0],
  bid: Doc<"faAuctionBids">,
  reminder: boolean,
  now: number,
): Promise<void> {
  if (bid.shortDropAt === undefined) return;
  const cycle = await ctx.db.get(bid.cycleId);
  if (!cycle || cycle.status !== "open" || cycle.closesAt <= now) return;
  const team = await ctx.db.get(bid.teamId);
  if (!team) return;
  const { league, settings } = await loadSeasonContext(ctx, bid.seasonId);
  const name = await playerName(ctx, bid.fpid);
  const day = nextRunDay(cycle.closesAt, settings);

  await deliverAlert(
    ctx,
    await teamRecipients(ctx, team, league),
    {
      seasonId: bid.seasonId,
      kind: "invalidBid",
      title: reminder ? `Still invalid: your bid on ${name}` : `Your bid on ${name} is invalid`,
      body:
        "This bid is invalid because your team doesn't have a drop for it. " +
        "If it isn't fixed before the window closes, the move will fail and " +
        `${name} will go into the bid cycle for ${day ?? "the next run"}. ` +
        "Add a player to your drop list or open a roster spot to fix it.",
      urgent: true,
      link: { tab: "myBids", fpid: bid.fpid },
      // Per flag: a bid flagged again after being fixed alerts again.
      key: `${reminder ? "invalidReminder" : "invalid"}:${bid._id}:${bid.shortDropAt}`,
      mode: "once",
    },
    now,
  );
}

export const notifyInvalidBid = internalMutation({
  args: { bidId: v.id("faAuctionBids") },
  handler: async (ctx, args): Promise<void> => {
    const bid = await ctx.db.get(args.bidId);
    if (!bid) return;
    await sendInvalidBidAlert(ctx, bid, false, Date.now());
  },
});

// A flagged bid's flag went away (lib/alerts.ts's scheduleInvalidBidCleared,
// story 242): its invalid-bid alert and reminder, for each of the team's
// managers, are marked read and say why, so a fixed bid no longer sits
// unread in the bell or the banner. Keyed by the flag that cleared - a bid
// flagged again since gets its own new alert, which this leaves alone.
// Touches only the team's own managers' alerts, and the text names only the
// team's own bid.
export const clearInvalidBidAlerts = internalMutation({
  args: {
    bidId: v.id("faAuctionBids"),
    seasonId: v.id("seasons"),
    teamId: v.id("seasonTeams"),
    fpid: v.number(),
    shortDropAt: v.number(),
    reason: v.union(v.literal("fixed"), v.literal("notLeading"), v.literal("removed")),
  },
  handler: async (ctx, args): Promise<void> => {
    // Still flagged by the same flag (not expected): nothing cleared.
    const bid = await ctx.db.get(args.bidId);
    if (bid && bid.shortDropAt === args.shortDropAt) return;
    const team = await ctx.db.get(args.teamId);
    if (!team) return;
    const { league } = await loadSeasonContext(ctx, args.seasonId);
    const recipients = await teamRecipients(ctx, team, league);
    const keys = [
      `invalid:${args.bidId}:${args.shortDropAt}`,
      `invalidReminder:${args.bidId}:${args.shortDropAt}`,
    ];
    let name: string | null = null;
    const now = Date.now();
    for (const userId of recipients) {
      for (const key of keys) {
        const rows = await ctx.db
          .query("faAlerts")
          .withIndex("by_user_key_read", (q) => q.eq("userId", userId).eq("key", key))
          .take(10);
        for (const alert of rows) {
          name ??= await playerName(ctx, args.fpid);
          await ctx.db.patch(alert._id, {
            ...invalidBidClearedText(name, args.reason),
            readAt: alert.readAt ?? now,
          });
        }
      }
    }
  },
});

function invalidBidClearedText(
  name: string,
  reason: InvalidBidClearedReason,
): { title: string; body: string } {
  switch (reason) {
    case "fixed":
      return {
        title: `Fixed: your bid on ${name}`,
        body: `Your team has a drop for your bid on ${name} now, so the bid is valid again.`,
      };
    case "notLeading":
      return {
        title: `No longer invalid: your bid on ${name}`,
        body:
          `You're not winning ${name} right now, so this bid doesn't need a drop. ` +
          "If you take the lead again, it will need one.",
      };
    case "removed":
      return {
        title: `No longer invalid: your bid on ${name}`,
        body: `Your bid on ${name} isn't open anymore, so it doesn't need a drop.`,
      };
  }
}

// An hour before a run closes: every team with a bid in it, once per run,
// plus a second invalid-bid alert for each bid still flagged. A job left
// over from before the close moved later does nothing.
export const notifyClosingSoon = internalMutation({
  args: { cycleId: v.id("faAuctionCycles") },
  handler: async (ctx, args): Promise<void> => {
    const now = Date.now();
    const cycle = await ctx.db.get(args.cycleId);
    if (!cycle || cycle.status !== "open") return;
    const left = cycle.closesAt - now;
    if (left <= 0 || left > CLOSING_SOON_MS + CLOSING_SOON_SLACK_MS) return;

    const bids = await ctx.db
      .query("faAuctionBids")
      .withIndex("by_cycle_fpid_team", (q) => q.eq("cycleId", args.cycleId))
      .collect();
    if (bids.length === 0) return;
    const { league, timeZone } = await loadSeasonContext(ctx, cycle.seasonId);

    const countByTeam = new Map<Id<"seasonTeams">, number>();
    for (const bid of bids) countByTeam.set(bid.teamId, (countByTeam.get(bid.teamId) ?? 0) + 1);
    const label = cycleLabel(cycle);
    for (const [teamId, count] of countByTeam) {
      const team = await ctx.db.get(teamId);
      if (!team) continue;
      await deliverAlert(
        ctx,
        await teamRecipients(ctx, team, league),
        {
          seasonId: cycle.seasonId,
          kind: "closingSoon",
          title: `The ${label} closes in about an hour`,
          body:
            `You have ${count} bid${count === 1 ? "" : "s"} in the ${label}, which closes ` +
            `${formatAlertTime(cycle.closesAt, timeZone)}. Check that you're still winning ` +
            "the players you want.",
          urgent: false,
          link: { tab: "myBids" },
          key: `closingSoon:${args.cycleId}`,
          mode: "once",
        },
        now,
      );
    }
    for (const bid of bids) {
      if (bid.shortDropAt !== undefined) await sendInvalidBidAlert(ctx, bid, true, now);
    }
  },
});

// After a run closes: each team that bid gets its results (won with the
// drop, lost, or failed with the reason); the commissioner gets the run
// report and, on Yahoo, the waiver dates to extend for failed wins.
export const notifyRunClosed = internalMutation({
  args: { cycleId: v.id("faAuctionCycles") },
  handler: async (ctx, args): Promise<void> => {
    const now = Date.now();
    const cycle = await ctx.db.get(args.cycleId);
    if (!cycle || cycle.status !== "closed") return;
    const { season, league, settings, timeZone } = await loadSeasonContext(ctx, cycle.seasonId);
    if (!season) return;

    const states = await ctx.db
      .query("faAuctionState")
      .withIndex("by_cycle_fpid", (q) => q.eq("cycleId", args.cycleId))
      .collect();
    const bids = await ctx.db
      .query("faAuctionBids")
      .withIndex("by_cycle_fpid_team", (q) => q.eq("cycleId", args.cycleId))
      .collect();
    const teams = await ctx.db
      .query("seasonTeams")
      .withIndex("by_season", (q) => q.eq("seasonId", cycle.seasonId))
      .collect();
    const teamName = new Map(teams.map((t) => [t._id, t.name]));
    const names = new Map<number, string>();
    const nameOf = async (fpid: number) => {
      let name = names.get(fpid);
      if (name === undefined) {
        name = await playerName(ctx, fpid);
        names.set(fpid, name);
      }
      return name;
    };
    const label = cycleLabel(cycle);
    const day = nextRunDay(cycle.closesAt, settings);

    // Where each failed win's player went: the next run (carried over), or
    // back to the pool when there was no run to carry it to.
    const carried = new Set<number>();
    for (const state of states) {
      if (state.resolvedFailedTeamId === undefined) continue;
      const lock = await ctx.db
        .query("faAuctionFpidCycles")
        .withIndex("by_season_fpid", (q) => q.eq("seasonId", cycle.seasonId).eq("fpid", state.fpid))
        .unique();
      if (lock?.carriedOver) carried.add(state.fpid);
    }
    const whereNext = (name: string, fpid: number) =>
      carried.has(fpid)
        ? `${name} moves to the ${day ?? "next"} run.`
        : `${name} is back in the player pool.`;

    // Each team's lines, one per player it bid on.
    const stateByFpid = new Map(states.map((s) => [s.fpid, s]));
    const linesByTeam = new Map<Id<"seasonTeams">, string[]>();
    const sortedBids = [...bids].sort((a, b) => a.fpid - b.fpid);
    for (const bid of sortedBids) {
      const state = stateByFpid.get(bid.fpid);
      const name = await nameOf(bid.fpid);
      let line: string;
      if (!state || state.resolvedAt === undefined) {
        line = `${name}: no result.`;
      } else if (state.resolvedWinnerTeamId === bid.teamId) {
        const move =
          state.resolvedDropFpid !== undefined
            ? `dropping ${await nameOf(state.resolvedDropFpid)}`
            : "into an open roster spot";
        line = `Won ${name} for $${state.resolvedPrice ?? state.currentPrice}, ${move}.`;
      } else if (state.resolvedWinnerTeamId !== undefined) {
        line =
          `Lost ${name} to ${teamName.get(state.resolvedWinnerTeamId) ?? "another team"} ` +
          `at $${state.resolvedPrice ?? state.currentPrice}.`;
      } else if (state.resolvedFailedTeamId === bid.teamId) {
        line = `Your win on ${name} failed: no drop was left. ${whereNext(name, bid.fpid)}`;
      } else if (state.resolvedFailedTeamId !== undefined) {
        line = `No one won ${name}. ${whereNext(name, bid.fpid)}`;
      } else {
        line = `No one won ${name}: the player cleared waivers before the run closed.`;
      }
      const lines = linesByTeam.get(bid.teamId) ?? [];
      lines.push(line);
      linesByTeam.set(bid.teamId, lines);
    }

    const closedAt = formatAlertTime(Math.min(cycle.closesAt, now), timeZone);
    for (const [teamId, lines] of linesByTeam) {
      const team = teams.find((t) => t._id === teamId);
      if (!team) continue;
      await deliverAlert(
        ctx,
        await teamRecipients(ctx, team, league),
        {
          seasonId: cycle.seasonId,
          kind: "results",
          title: `Results are in for the ${label}`,
          body: `The ${label} closed ${closedAt}.\n${lines.join("\n")}`,
          urgent: false,
          link: { tab: "results" },
          key: `results:${args.cycleId}`,
          mode: "once",
        },
        now,
      );
    }

    if (!league) return;
    const commissioner = [league.ownerId];
    const wins = states.filter((s) => s.resolvedWinnerTeamId !== undefined).length;
    const failed = states.filter((s) => s.resolvedFailedTeamId !== undefined);
    if (states.length > 0 || (cycle.warnings?.length ?? 0) > 0) {
      const parts = [
        `${wins} win${wins === 1 ? "" : "s"} to apply` +
          (failed.length > 0 ? `, ${failed.length} failed` : "") +
          ".",
      ];
      if (cycle.finishBy !== undefined && wins > 0) {
        parts.push(`The first move is due ${formatAlertTime(cycle.finishBy, timeZone)}.`);
      }
      if (cycle.rostersUnconfirmed) parts.push("Rosters weren't confirmed before the close.");
      if ((cycle.warnings?.length ?? 0) > 0) {
        parts.push(`The report has ${cycle.warnings!.length} note${cycle.warnings!.length === 1 ? "" : "s"} for you.`);
      }
      await deliverAlert(
        ctx,
        commissioner,
        {
          seasonId: cycle.seasonId,
          kind: "runReport",
          title: `The ${label} report is ready`,
          body: parts.join(" "),
          urgent: false,
          link: { tab: "results" },
          key: `runReport:${args.cycleId}`,
          mode: "once",
        },
        now,
      );
    }

    // Failed wins carried to the next run stay winnable only while Yahoo
    // keeps the player on waivers - the commissioner extends each one's
    // waiver date before Yahoo's weekly waiver run.
    const toExtend = failed.filter((s) => carried.has(s.fpid));
    if (season.yahooLeagueKey && toExtend.length > 0) {
      const playerNames = await Promise.all(toExtend.map((s) => nameOf(s.fpid)));
      await deliverAlert(
        ctx,
        commissioner,
        {
          seasonId: cycle.seasonId,
          kind: "waiverExtension",
          title: "Extend waiver dates on Yahoo",
          body:
            `${playerNames.join(", ")} ${toExtend.length === 1 ? "has" : "have"} a failed win ` +
            `and ${toExtend.length === 1 ? "moves" : "move"} to the ${day ?? "next"} run. ` +
            `Extend ${toExtend.length === 1 ? "the player's waiver date" : "each player's waiver date"} ` +
            `on Yahoo before Yahoo's weekly waiver run ` +
            `(${formatAlertTime(nextYahooWeeklyRun(now), timeZone)}).`,
          urgent: false,
          link: { tab: "results" },
          key: `waiverExtension:${args.cycleId}`,
          mode: "once",
        },
        now,
      );
    }
  },
});

// A win's move still isn't done on the platform past its deadline
// (moveChecks.ts flagged it late): the commissioner, once per win.
export const notifyMoveLate = internalMutation({
  args: { checkId: v.id("faAuctionMoveChecks") },
  handler: async (ctx, args): Promise<void> => {
    const check = await ctx.db.get(args.checkId);
    if (!check || check.status !== "waiting") return;
    if (!check.problems.some((p) => p.kind === "late")) return;
    const { season, league } = await loadSeasonContext(ctx, check.seasonId);
    if (!season || !league) return;
    const team = await ctx.db.get(check.teamId);
    const name = await playerName(ctx, check.fpid);
    const platform = season.yahooLeagueKey ? "Yahoo" : "the platform";
    // What's still missing on the platform: the add, the drop, or both.
    const dropName =
      check.dropFpid !== undefined && check.dropDoneAt === undefined
        ? await playerName(ctx, check.dropFpid)
        : null;
    const steps = [
      check.addedAt === undefined ? `add ${name}` : null,
      dropName ? `drop ${dropName}` : null,
    ].filter((step): step is string => step !== null);
    const todo = steps.length > 0 ? steps.join(" and ") : `finish the move for ${name}`;
    await deliverAlert(
      ctx,
      [league.ownerId],
      {
        seasonId: check.seasonId,
        kind: "movesNotDone",
        title: `Move not done on ${platform}: ${name}`,
        body:
          `${team?.name ?? "A team"}'s win on ${name} for $${check.price} isn't done on ` +
          `${platform} yet: ${todo} for ${team?.name ?? "the team"} on ${platform}.`,
        urgent: false,
        link: { tab: "results" },
        key: `moveLate:${args.checkId}`,
        mode: "once",
      },
      Date.now(),
    );
  },
});

// Deletes alerts older than ALERT_RETENTION_MS, a batch at a time (daily
// cron, convex/crons.ts) - reschedules itself while there's more.
export const purgeOldAlerts = internalMutation({
  args: {},
  handler: async (ctx): Promise<{ deleted: number }> => {
    const cutoff = Date.now() - ALERT_RETENTION_MS;
    const old = await ctx.db
      .query("faAlerts")
      .withIndex("by_created", (q) => q.lt("createdAt", cutoff))
      .take(PURGE_BATCH);
    for (const alert of old) await ctx.db.delete(alert._id);
    if (old.length === PURGE_BATCH) {
      await ctx.scheduler.runAfter(0, internal.infinileague.auction.alerts.purgeOldAlerts, {});
    }
    return { deleted: old.length };
  },
});

// ---- The app's bell ----

export interface AlertItem {
  _id: Id<"faAlerts">;
  seasonId: Id<"seasons">;
  kind: AlertKind;
  title: string;
  body: string;
  urgent: boolean;
  link: AlertLink;
  createdAt: number;
  read: boolean;
}

function toItem(alert: Doc<"faAlerts">): AlertItem {
  return {
    _id: alert._id,
    seasonId: alert.seasonId,
    kind: alert.kind,
    title: alert.title,
    body: alert.body,
    urgent: alert.urgent,
    link: alert.link,
    createdAt: alert.createdAt,
    read: alert.readAt !== undefined,
  };
}

// The seasons among `alerts` that still exist. A deleted league's alerts
// stay until leagues.ts's purgeSeasonData clears them a batch at a time, a
// few seconds at most; until then the bell leaves them out, so nothing
// links to a league that's gone (story 264). One read per league.
async function liveSeasonIds(
  ctx: Pick<QueryCtx, "db">,
  alerts: Doc<"faAlerts">[],
): Promise<Set<Id<"seasons">>> {
  const live = new Set<Id<"seasons">>();
  const checked = new Set<Id<"seasons">>();
  for (const alert of alerts) {
    if (checked.has(alert.seasonId)) continue;
    checked.add(alert.seasonId);
    if ((await ctx.db.get(alert.seasonId)) !== null) live.add(alert.seasonId);
  }
  return live;
}

export interface AlertSummary {
  // Capped at MAX_UNREAD_READ; `more` means there are at least that many.
  unreadCount: number;
  more: boolean;
  // The newest unread urgent alerts, for the banner.
  urgent: AlertItem[];
}

// The header's count and the banner - on every screen, so it reads only
// the user's unread alerts, by index, at most MAX_UNREAD_READ of them.
export const getMyAlertSummary = query({
  args: {},
  handler: async (ctx): Promise<AlertSummary | null> => {
    const userId = await getCurrentUserId(ctx);
    if (!userId) return null;
    const unread = await ctx.db
      .query("faAlerts")
      .withIndex("by_user_read_created", (q) => q.eq("userId", userId).eq("readAt", undefined))
      .order("desc")
      .take(MAX_UNREAD_READ);
    const live = await liveSeasonIds(ctx, unread);
    const shown = unread.filter((a) => live.has(a.seasonId));
    return {
      unreadCount: shown.length,
      more: unread.length === MAX_UNREAD_READ,
      urgent: shown
        .filter((a) => a.urgent)
        .slice(0, MAX_URGENT_SHOWN)
        .map(toItem),
    };
  },
});

export interface AlertListItem extends AlertItem {
  leagueName: string | null;
}

// The bell's list, newest first - read only while it's open.
export const listMyAlerts = query({
  args: { limit: v.optional(v.number()) },
  handler: async (ctx, args): Promise<AlertListItem[]> => {
    const userId = await getCurrentUserId(ctx);
    if (!userId) return [];
    const limit = Math.min(Math.max(args.limit ?? 30, 1), MAX_LIST);
    const alerts = await ctx.db
      .query("faAlerts")
      .withIndex("by_user_created", (q) => q.eq("userId", userId))
      .order("desc")
      .take(limit);
    // A season that's gone maps to undefined and its alerts are left out
    // (see liveSeasonIds above).
    const leagueNames = new Map<Id<"seasons">, string | null | undefined>();
    for (const alert of alerts) {
      if (leagueNames.has(alert.seasonId)) continue;
      const season = await ctx.db.get(alert.seasonId);
      const league = season ? await ctx.db.get(season.leagueId) : null;
      leagueNames.set(alert.seasonId, season ? (league?.name ?? null) : undefined);
    }
    return alerts.flatMap((a) => {
      const leagueName = leagueNames.get(a.seasonId);
      return leagueName === undefined ? [] : [{ ...toItem(a), leagueName }];
    });
  },
});

export const markAlertRead = mutation({
  args: { alertId: v.id("faAlerts") },
  handler: async (ctx, args): Promise<void> => {
    const userId = await getCurrentUserId(ctx);
    if (!userId) throw new Error("You must be signed in.");
    const alert = await ctx.db.get(args.alertId);
    if (!alert || alert.userId !== userId) throw new Error("Alert not found.");
    if (alert.readAt === undefined) await ctx.db.patch(alert._id, { readAt: Date.now() });
  },
});

// Marks up to MARK_ALL_BATCH unread alerts read; returns whether any are
// left (the app calls again).
export const markAllAlertsRead = mutation({
  args: {},
  handler: async (ctx): Promise<{ more: boolean }> => {
    const userId = await getCurrentUserId(ctx);
    if (!userId) throw new Error("You must be signed in.");
    const unread = await ctx.db
      .query("faAlerts")
      .withIndex("by_user_read_created", (q) => q.eq("userId", userId).eq("readAt", undefined))
      .take(MARK_ALL_BATCH);
    const now = Date.now();
    for (const alert of unread) await ctx.db.patch(alert._id, { readAt: now });
    return { more: unread.length === MARK_ALL_BATCH };
  },
});

export interface AlertPrefs {
  // The in-app kinds this user turned off.
  off: AlertKind[];
  // Owns a league, so the commissioner kinds apply.
  isCommissioner: boolean;
}

export const getMyAlertPrefs = query({
  args: {},
  handler: async (ctx): Promise<AlertPrefs | null> => {
    const userId = await getCurrentUserId(ctx);
    if (!userId) return null;
    const prefs = await ctx.db
      .query("faAlertPrefs")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .unique();
    const owned = await ctx.db
      .query("leagues")
      .withIndex("by_owner", (q) => q.eq("ownerId", userId))
      .first();
    return {
      off: (prefs?.off ?? []).filter((o) => o.channel === "inApp").map((o) => o.kind),
      isCommissioner: owned !== null,
    };
  },
});

// Turns one in-app alert kind on or off for the signed-in user. Every kind
// is on until turned off.
export const setAlertPref = mutation({
  args: { kind: alertKindValidator, on: v.boolean() },
  handler: async (ctx, args): Promise<void> => {
    const userId = await getCurrentUserId(ctx);
    if (!userId) throw new Error("You must be signed in.");
    const prefs = await ctx.db
      .query("faAlertPrefs")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .unique();
    const others = (prefs?.off ?? []).filter(
      (o) => !(o.kind === args.kind && o.channel === "inApp"),
    );
    const off = args.on ? others : [...others, { kind: args.kind, channel: "inApp" as const }];
    const now = Date.now();
    if (prefs) {
      await ctx.db.patch(prefs._id, { off, updatedAt: now });
    } else if (!args.on) {
      await ctx.db.insert("faAlertPrefs", { userId, off, updatedAt: now });
    }
  },
});
