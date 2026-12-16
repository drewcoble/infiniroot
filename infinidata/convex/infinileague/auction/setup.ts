import { v } from "convex/values";
import { action, mutation, query, type MutationCtx, type QueryCtx } from "../../_generated/server";
import { internal } from "../../_generated/api";
import type { Doc, Id } from "../../_generated/dataModel";
import { requireSeasonOwner } from "../../lib/access";
import { seasonWaiverProvider, type WaiverProvider } from "../../lib/waiverSettingsCheck";
import { DEFAULT_SETTINGS, writeAuctionEnabled } from "./settings";
import { readPlatformWaiverSettings } from "./settingsCheck";

/**
 * The commissioner setup flow (story 88): connect the league, line up the
 * platform's waiver settings, the schedule and bid rules, the FAAB budget,
 * invites, then a review that turns the auction on.
 *
 * - The steps save through the mutations they already have (settings.ts's
 *   updateAuctionSettings and setFaabMode, leagues.ts's setFaabBudget,
 *   invites.ts). This file keeps only what's setup's own: which step to pick
 *   up on, the settings the commissioner checked by hand, and the last step
 *   that turns the auction on (the one way setup does it - story 114's note).
 * - That state lives on the league's faAuctionSettings row (its `setup`
 *   field), so any device picks up where the commissioner stopped.
 * - Step 2 and the review read the platform's settings as they open, and
 *   "I've changed it" and Check again re-read them straight away
 *   (recheckPlatformSettings), through the same read and store as the
 *   settings check (story 86, settingsCheck.ts). A league in setup has no
 *   other read: the scheduled syncs only cover leagues whose auction is on
 *   (story 307).
 */

// Step 1, connecting the league, happens before setup opens.
export const SETUP_FIRST_STEP = 2;
export const SETUP_LAST_STEP = 6;

// Room for every setting a platform can't report, with margin.
const MAX_HAND_CHECKS = 20;
const HAND_CHECK_KEY = /^[A-Za-z]{1,40}$/;

export interface SetupHandCheck {
  key: string;
  at: number;
}

export interface SetupState {
  leagueName: string;
  teamCount: number;
  provider: WaiverProvider | null;
  // The league on its platform, and the page its settings are on there
  // (Yahoo's is the league's settings page; Sleeper's live in its app, so
  // both are the league). Null for a league with no platform.
  leagueUrl: string | null;
  settingsUrl: string | null;
  // InfiniFaab's budget per team; null until set.
  faabBudget: number | null;
  auctionEnabled: boolean;
  // The step to pick up on; null before setup was started.
  step: number | null;
  handChecks: SetupHandCheck[];
  // When setup turned the auction on; null before.
  completedAt: number | null;
}

// "461.l.12345" -> "12345" (Yahoo's game code, then the league's number).
function yahooLeagueNumber(leagueKey: string): string | null {
  const match = /\.l\.(\d+)$/.exec(leagueKey);
  return match?.[1] ?? null;
}

export function platformLinks(season: {
  yahooLeagueKey?: string;
  sleeperLeagueId?: string;
  espnLeagueId?: string;
}): { leagueUrl: string; settingsUrl: string } | null {
  switch (seasonWaiverProvider(season)) {
    case "yahoo": {
      const number = season.yahooLeagueKey ? yahooLeagueNumber(season.yahooLeagueKey) : null;
      if (!number) return null;
      const leagueUrl = `https://football.fantasysports.yahoo.com/f1/${number}`;
      return { leagueUrl, settingsUrl: `${leagueUrl}/settings` };
    }
    case "sleeper": {
      const leagueUrl = `https://sleeper.com/leagues/${encodeURIComponent(season.sleeperLeagueId ?? "")}`;
      return { leagueUrl, settingsUrl: leagueUrl };
    }
    case "espn": {
      const id = encodeURIComponent(season.espnLeagueId ?? "");
      return {
        leagueUrl: `https://fantasy.espn.com/football/league?leagueId=${id}`,
        settingsUrl: `https://fantasy.espn.com/football/league/settings?leagueId=${id}`,
      };
    }
    default:
      return null;
  }
}

async function readSettingsRow(
  ctx: Pick<QueryCtx, "db">,
  seasonId: Id<"seasons">,
): Promise<Doc<"faAuctionSettings"> | null> {
  return await ctx.db
    .query("faAuctionSettings")
    .withIndex("by_season", (q) => q.eq("seasonId", seasonId))
    .unique();
}

type SetupField = NonNullable<Doc<"faAuctionSettings">["setup"]>;

// Changes the setup field, seeding the settings row from DEFAULT_SETTINGS
// the first time, like settings.ts's single-field mutations.
async function updateSetup(
  ctx: MutationCtx,
  seasonId: Id<"seasons">,
  change: (setup: SetupField) => SetupField,
): Promise<void> {
  const existing = await readSettingsRow(ctx, seasonId);
  if (existing) {
    await ctx.db.patch(existing._id, { setup: change(existing.setup ?? {}) });
  } else {
    await ctx.db.insert("faAuctionSettings", { seasonId, ...DEFAULT_SETTINGS, setup: change({}) });
  }
}

// Commissioner only.
export const getSetupState = query({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args): Promise<SetupState> => {
    const { season, league } = await requireSeasonOwner(ctx, args.seasonId);
    const settings = await readSettingsRow(ctx, args.seasonId);
    const links = platformLinks(season);
    return {
      leagueName: league.name,
      teamCount: season.teamCount,
      provider: seasonWaiverProvider(season),
      leagueUrl: links?.leagueUrl ?? null,
      settingsUrl: links?.settingsUrl ?? null,
      faabBudget: season.faabBudget ?? null,
      auctionEnabled: settings?.enabled ?? false,
      step: settings?.setup?.step ?? null,
      handChecks: settings?.setup?.handChecks ?? [],
      completedAt: settings?.setup?.completedAt ?? null,
    };
  },
});

// Where to pick up next time: each step saves it when the commissioner
// moves on, and Save and exit saves the step they're on.
export const saveSetupStep = mutation({
  args: { seasonId: v.id("seasons"), step: v.number() },
  handler: async (ctx, args): Promise<void> => {
    await requireSeasonOwner(ctx, args.seasonId);
    if (!Number.isInteger(args.step) || args.step < SETUP_FIRST_STEP || args.step > SETUP_LAST_STEP) {
      throw new Error(`Setup step must be ${SETUP_FIRST_STEP} to ${SETUP_LAST_STEP}.`);
    }
    await updateSetup(ctx, args.seasonId, (setup) => ({ ...setup, step: args.step }));
  },
});

// A setting InfiniFaab can't read (Lock Teams, the league rule) that the
// commissioner confirmed by hand, or took back (checked: false).
export const setSetupHandCheck = mutation({
  args: { seasonId: v.id("seasons"), key: v.string(), checked: v.boolean() },
  handler: async (ctx, args): Promise<void> => {
    await requireSeasonOwner(ctx, args.seasonId);
    if (!HAND_CHECK_KEY.test(args.key)) throw new Error("Unknown setting.");
    await updateSetup(ctx, args.seasonId, (setup) => {
      const others = (setup.handChecks ?? []).filter((check) => check.key !== args.key);
      if (args.checked && others.length >= MAX_HAND_CHECKS) {
        throw new Error("Too many settings checked by hand.");
      }
      return {
        ...setup,
        handChecks: args.checked ? [...others, { key: args.key, at: Date.now() }] : others,
      };
    });
  },
});

// The review step's last action: turns the auction on and marks setup
// done. A setting still different on the platform doesn't block it (the
// screen warns first, and story 86's warning stays up until it matches).
export const finishSetup = mutation({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args): Promise<void> => {
    await requireSeasonOwner(ctx, args.seasonId);
    const existing = await readSettingsRow(ctx, args.seasonId);
    await writeAuctionEnabled(ctx, args.seasonId, true, {
      setup: { ...(existing?.setup ?? {}), step: SETUP_LAST_STEP, completedAt: Date.now() },
    });
  },
});

export interface RecheckResult {
  // When the platform was read (the check's own readAt moves only when a
  // setting changed).
  checkedAt: number;
}

// Reads the league's settings from its platform now: when setup's step 2
// or review opens, on "I've changed it" and on Check again, instead of
// waiting for the next 30-minute sync (which skips a league whose auction
// is off). Commissioner only. The check (settingsCheck.ts's
// getWaiverSettingsCheck) updates on its own.
export const recheckPlatformSettings = action({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args): Promise<RecheckResult> => {
    const { season, league } = await ctx.runQuery(internal.rosterSync.requireOwnedSeasonForSync, {
      seasonId: args.seasonId,
    });
    const checkedAt = Date.now();
    let read: Awaited<ReturnType<typeof readPlatformWaiverSettings>>;
    try {
      read = await readPlatformWaiverSettings(ctx, season, league);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`Setup re-check failed for season ${args.seasonId}: ${message}`);
      // eslint-disable-next-line preserve-caught-error -- the apps' lib target predates Error `cause`
      throw new Error("Couldn't read your league's settings just now. Try again in a minute.");
    }
    if (read) {
      await ctx.runMutation(internal.infinileague.auction.settingsCheck.recordWaiverReadings, {
        seasonId: args.seasonId,
        provider: read.provider,
        readings: read.readings,
        keepTeamBalances: true,
      });
    }
    return { checkedAt };
  },
});
