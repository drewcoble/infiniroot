import { v } from "convex/values";
import { mutation, query, type MutationCtx } from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";
import { requireSeasonOwner, requireSeasonParticipant } from "../../lib/access";
import { DEFAULT_FAAB_MODE, type FaabMode } from "../../lib/faabLedger";
import { BID_RULE_DEFAULTS } from "./ranking";
import { clearSeasonJobHealth } from "./jobHealth";
import { seedWaiverOrderIfUnset } from "./waiverOrder";

// The only time zone infinifaab's auction schedule ever runs on - not a
// per-league setting. Not exposed as a mutation arg at all (see
// updateAuctionSettings below), so there's no client-facing path that could
// ever write a different value here, not just a UI that happens to hide the
// control.
export const AUCTION_TIME_ZONE = "America/New_York";

// Sensible defaults for a season that's never configured the auction
// before - Tuesday 10pm Eastern, bidding from $0 in $1 steps, 5-minute
// anti-snipe, dropped players up for bid the next day. Ties aren't a
// setting: every league uses first bid wins, with a waiver option.
// Never written on their own; only used to seed a real faAuctionSettings
// row the first time the commissioner opens Settings or saves a change.
export const DEFAULT_SETTINGS = {
  enabled: false,
  closeWeekday: 2, // Tuesday
  closeHour: 22,
  closeMinute: 0,
  timeZone: AUCTION_TIME_ZONE,
  ...BID_RULE_DEFAULTS,
  dropDelayDays: 1,
  faabMode: DEFAULT_FAAB_MODE,
  // FAAB trades between teams (faabTrades.ts) stay off until the league
  // says it allows them.
  faabTradesAllowed: false,
};

type AuctionSettingsPayload = Omit<
  Doc<"faAuctionSettings">,
  | "_id"
  | "_creationTime"
  | "seasonId"
  | "dropCycleDurationHours"
  | "dropDelayDays"
  | "tieBreakMode"
  | "faabMode"
  | "faabTradesAllowed"
  | "enabledAt"
  | "setup"
> & { dropDelayDays: number; faabMode: FaabMode; faabTradesAllowed: boolean };

// Drops the keys whose value is undefined, so the payload only carries the
// calendar fields a league actually set.
function pickDefined<T extends Record<string, unknown>>(fields: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined),
  ) as Partial<T>;
}

// Stamps enabledAt when the auction goes from off (or no row) to on - each
// time, so a league turned back on doesn't list claims from while it was
// off (story 210).
function turnedOnStamp(
  existing: Doc<"faAuctionSettings"> | null,
  enabled: boolean,
): { enabledAt?: number } {
  return enabled && !existing?.enabled ? { enabledAt: Date.now() } : {};
}

// Turning the auction off stops its jobs, so a failing one would never
// clear; turning it back on starts them fresh. Either way the season's job
// health starts over (story 196, jobHealth.ts).
async function clearJobHealthIfToggled(
  ctx: MutationCtx,
  seasonId: Id<"seasons">,
  existing: Doc<"faAuctionSettings"> | null,
  enabled: boolean,
): Promise<void> {
  if ((existing?.enabled ?? false) !== enabled) await clearSeasonJobHealth(ctx, seasonId);
}

// Any participant can read the settings (they need the close time and bid
// steps on the board), but only the commissioner can change them.
// dropDelayDays, faabMode and faabTradesAllowed are normalized to concrete values here (both
// added after launch as v.optional, see schema.ts) so no caller has to
// repeat the fallback.
export const getAuctionSettings = query({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args): Promise<AuctionSettingsPayload> => {
    await requireSeasonParticipant(ctx, args.seasonId);
    const existing = await ctx.db
      .query("faAuctionSettings")
      .withIndex("by_season", (q) => q.eq("seasonId", args.seasonId))
      .unique();
    if (!existing) return DEFAULT_SETTINGS;
    // Field by field, so the retired tie setting and drop window stay out.
    return {
      enabled: existing.enabled,
      closeWeekday: existing.closeWeekday,
      closeHour: existing.closeHour,
      closeMinute: existing.closeMinute,
      timeZone: existing.timeZone,
      minIncrement: existing.minIncrement,
      startingBid: existing.startingBid,
      antiSnipeMinutes: existing.antiSnipeMinutes,
      dropDelayDays: existing.dropDelayDays ?? DEFAULT_SETTINGS.dropDelayDays,
      faabMode: existing.faabMode ?? DEFAULT_SETTINGS.faabMode,
      faabTradesAllowed: existing.faabTradesAllowed ?? DEFAULT_SETTINGS.faabTradesAllowed,
      // Story 120's season calendar (calendar.ts) - absent when never set.
      ...pickDefined({
        biddingOpensAt: existing.biddingOpensAt,
        biddingStopsAt: existing.biddingStopsAt,
        biddingStopKind: existing.biddingStopKind,
        biddingStopWeek: existing.biddingStopWeek,
        runsPaused: existing.runsPaused,
        eliminatedTeamsCanBid: existing.eliminatedTeamsCanBid,
        eliminatedTeamIds: existing.eliminatedTeamIds,
      }),
    };
  },
});

// No timeZone arg - deliberately not client-settable at all (see
// AUCTION_TIME_ZONE above). closeHour/closeMinute are still stored/
// interpreted as Eastern wall-clock time regardless of what the caller's
// own local time zone is.
export const updateAuctionSettings = mutation({
  args: {
    seasonId: v.id("seasons"),
    enabled: v.boolean(),
    closeWeekday: v.number(),
    closeHour: v.number(),
    closeMinute: v.number(),
    minIncrement: v.number(),
    startingBid: v.number(),
    antiSnipeMinutes: v.number(),
    dropDelayDays: v.number(),
  },
  handler: async (ctx, args): Promise<void> => {
    await requireSeasonOwner(ctx, args.seasonId);
    if (!Number.isInteger(args.dropDelayDays) || args.dropDelayDays < 1 || args.dropDelayDays > 7) {
      throw new Error("Days until a dropped player is up for bid must be 1 to 7.");
    }
    const { seasonId, ...fields } = args;
    const existing = await ctx.db
      .query("faAuctionSettings")
      .withIndex("by_season", (q) => q.eq("seasonId", seasonId))
      .unique();
    const stamp = turnedOnStamp(existing, args.enabled);
    await clearJobHealthIfToggled(ctx, seasonId, existing, args.enabled);
    if (existing) {
      await ctx.db.patch(existing._id, { ...fields, timeZone: AUCTION_TIME_ZONE, ...stamp });
    } else {
      await ctx.db.insert("faAuctionSettings", {
        seasonId,
        ...fields,
        timeZone: AUCTION_TIME_ZONE,
        ...stamp,
      });
    }
    if (args.enabled) await seedWaiverOrderIfUnset(ctx, seasonId);
  },
});

// Single-field counterpart to updateAuctionSettings above, for the dashboard
// league card's quick "Enable auction" action (infinifaab's index.tsx) -
// letting a commissioner flip this on without first opening the full
// Settings tab and re-submitting every schedule field. Seeds the rest of the
// row from DEFAULT_SETTINGS the first time, same as getAuctionSettings's own
// fallback, so a season that's never had a faAuctionSettings row gets sane
// defaults instead of a partial one.
export const setAuctionEnabled = mutation({
  args: { seasonId: v.id("seasons"), enabled: v.boolean() },
  handler: async (ctx, args): Promise<void> => {
    await requireSeasonOwner(ctx, args.seasonId);
    await writeAuctionEnabled(ctx, args.seasonId, args.enabled);
  },
});

// setAuctionEnabled's write, for callers that already checked access - the
// setup flow (setup.ts's finishSetup) turns the auction on through it.
export async function writeAuctionEnabled(
  ctx: MutationCtx,
  seasonId: Id<"seasons">,
  enabled: boolean,
  extra: Partial<Doc<"faAuctionSettings">> = {},
): Promise<void> {
  const existing = await ctx.db
    .query("faAuctionSettings")
    .withIndex("by_season", (q) => q.eq("seasonId", seasonId))
    .unique();
  const stamp = turnedOnStamp(existing, enabled);
  await clearJobHealthIfToggled(ctx, seasonId, existing, enabled);
  if (existing) {
    await ctx.db.patch(existing._id, { ...extra, enabled, ...stamp });
  } else {
    await ctx.db.insert("faAuctionSettings", {
      seasonId,
      ...DEFAULT_SETTINGS,
      ...extra,
      enabled,
      ...stamp,
    });
  }
  if (enabled) await seedWaiverOrderIfUnset(ctx, seasonId);
}

// The league's FAAB mode (lib/faabLedger.ts): "infinifaab" when InfiniFaab's
// ledger is the only record of FAAB spent (platform FAAB off), "mirrored"
// when the platform keeps it too. Set by the setup flow from the settings
// check - no Settings control of its own. Seeds the rest of the row from
// DEFAULT_SETTINGS the first time, like setAuctionEnabled. Awards from
// before a switch to "mirrored" were never on the platform's books, so
// they stop counting (see computeRemainingFaab).
export const setFaabMode = mutation({
  args: {
    seasonId: v.id("seasons"),
    faabMode: v.union(v.literal("infinifaab"), v.literal("mirrored")),
  },
  handler: async (ctx, args): Promise<void> => {
    await requireSeasonOwner(ctx, args.seasonId);
    const existing = await ctx.db
      .query("faAuctionSettings")
      .withIndex("by_season", (q) => q.eq("seasonId", args.seasonId))
      .unique();
    if (existing) {
      await ctx.db.patch(existing._id, { faabMode: args.faabMode });
    } else {
      await ctx.db.insert("faAuctionSettings", {
        seasonId: args.seasonId,
        ...DEFAULT_SETTINGS,
        faabMode: args.faabMode,
      });
    }
  },
});

// Whether the commissioner can record FAAB traded between teams
// (faabTrades.ts's recordFaabTrade). Its own switch, saved on its own, like
// setFaabMode. Turning it off keeps trades already recorded.
export const setFaabTradesAllowed = mutation({
  args: { seasonId: v.id("seasons"), allowed: v.boolean() },
  handler: async (ctx, args): Promise<void> => {
    await requireSeasonOwner(ctx, args.seasonId);
    const existing = await ctx.db
      .query("faAuctionSettings")
      .withIndex("by_season", (q) => q.eq("seasonId", args.seasonId))
      .unique();
    if (existing) {
      await ctx.db.patch(existing._id, { faabTradesAllowed: args.allowed });
    } else {
      await ctx.db.insert("faAuctionSettings", {
        seasonId: args.seasonId,
        ...DEFAULT_SETTINGS,
        faabTradesAllowed: args.allowed,
      });
    }
  },
});
