import { v, type Infer } from "convex/values";
import type { QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import type { FaabMode } from "./faabLedger";

/**
 * The waiver settings check (story 86): the league's real waiver settings,
 * as last read from its platform, against the settings InfiniFaab
 * recommends (story 85) so it runs every waiver award.
 *
 * - Readings come from InfiniFaab's own platform sync (platformSync.ts:
 *   every 30 minutes and right before each close) and from a settings-only
 *   read when a run opens (infinileague/auction/settingsCheck.ts). They're
 *   stored as read (faPlatformWaiverSettings); the comparison runs here, on
 *   every read, so a change on InfiniFaab's side (its budget, the FAAB
 *   mode) shows straight away.
 * - Each setting comes back with its recommended value, its current value
 *   (or null: InfiniFaab can't read it, the commissioner confirms it by
 *   hand), and a status. Only "needsChange" raises the commissioner's
 *   warning, so a setting InfiniFaab can't read never nags.
 * - Yahoo is the launch platform and has the full list (decided Dec 13,
 *   2026 - story 85 comment 186). Sleeper and ESPN are drafts until a
 *   league on those platforms signs up: FAAB on with the same budget.
 *
 * Yahoo's settings field names and codes below are NOT confirmed against a
 * live response (see YAHOO.md and story 141's live check). A code that isn't
 * recognized reads as "confirm by hand" (with the raw value shown), never as
 * a wrong setting, so a wrong guess can't put up a false warning.
 */

export const waiverReadingsValidator = v.object({
  // The platform's FAAB is on (Yahoo uses_faab, Sleeper waiver_type 2,
  // ESPN isUsingAcquisitionBudget).
  usesFaab: v.optional(v.boolean()),
  // The league-wide FAAB budget, where the platform reports one (Sleeper,
  // ESPN). Yahoo's settings don't.
  faabBudget: v.optional(v.number()),
  // Yahoo: the most FAAB any team has left, from the roster sync's team
  // balances - the only budget signal Yahoo gives (see yahooBudgetCheck).
  maxTeamFaabLeft: v.optional(v.number()),
  // Yahoo's raw settings values: waiver_rule, waiver_time (days),
  // waiver_type and post_draft_players.
  waiverRule: v.optional(v.string()),
  waiverDays: v.optional(v.number()),
  waiverTypeCode: v.optional(v.string()),
  postDraftPlayers: v.optional(v.string()),
  // When the league's season ends on the platform, playoffs included
  // (Yahoo end_week and end_date, e.g. 17 and "2026-12-28"). Not compared
  // with a recommendation: calendar.ts's applyPlatformSeasonEnd uses them
  // for the default season stop (story 279).
  seasonEndWeek: v.optional(v.number()),
  seasonEndDate: v.optional(v.string()),
});

export type WaiverReadings = Infer<typeof waiverReadingsValidator>;

export const waiverProviderValidator = v.union(
  v.literal("yahoo"),
  v.literal("sleeper"),
  v.literal("espn"),
);

export type WaiverProvider = Infer<typeof waiverProviderValidator>;

export type WaiverSettingStatus = "ok" | "needsChange" | "confirmByHand";

export interface WaiverSettingCheck {
  key: string;
  // The setting's name as the platform shows it.
  label: string;
  recommended: string;
  // null: InfiniFaab can't read it - the commissioner confirms it by hand.
  current: string | null;
  status: WaiverSettingStatus;
  // Plain-language reason for the recommendation.
  why: string;
}

export interface WaiverSettingsInput {
  provider: WaiverProvider;
  // null before the first read.
  readings: WaiverReadings | null;
  // InfiniFaab's budget (seasons.faabBudget); undefined when not set yet.
  infiniFaabBudget: number | undefined;
  faabMode: FaabMode;
}

export const RECOMMENDED_YAHOO_WAIVER_DAYS = 2;

const NO_CLAIMS_RULE: Omit<WaiverSettingCheck, "label"> = {
  key: "leagueRule",
  recommended: "Bid on InfiniFaab, don't claim waivers on the platform",
  current: null,
  status: "confirmByHand",
  why: "The platform can't block waiver claims while free agent adds stay open, so the league agrees not to claim. Post the rule for your managers.",
};

function dollars(amount: number): string {
  return `$${amount}`;
}

function budgetRecommendation(budget: number | undefined): string {
  return budget === undefined ? "Same as InfiniFaab's budget (not set yet)" : dollars(budget);
}

// A value InfiniFaab read, against one it knows is right. Unrecognized
// values are shown as read and left to the commissioner.
function compare(
  current: string | null,
  ok: boolean | undefined,
): Pick<WaiverSettingCheck, "current" | "status"> {
  if (current === null) return { current: null, status: "confirmByHand" };
  if (ok === undefined) return { current, status: "confirmByHand" };
  return { current, status: ok ? "ok" : "needsChange" };
}

// Yahoo's waiver_rule codes. Only "gametime" is the recommended rule;
// "continuous" and "none" are clearly not it. Anything else (Yahoo's codes
// for Sunday - Tuesday and First Game - Tuesday aren't known) is shown
// raw for the commissioner to confirm.
const YAHOO_WAIVER_RULES: Record<string, { label: string; ok: boolean }> = {
  gametime: { label: "Game Time - Tuesday", ok: true },
  continuous: { label: "Continuous", ok: false },
  none: { label: "None", ok: false },
};

const YAHOO_POST_DRAFT: Record<string, { label: string; ok: boolean }> = {
  W: { label: "Follow Waiver Rules", ok: true },
  FA: { label: "Free Agents", ok: false },
};

function yahooCode(
  raw: string | undefined,
  known: Record<string, { label: string; ok: boolean }>,
): Pick<WaiverSettingCheck, "current" | "status"> {
  if (raw === undefined || raw === "") return compare(null, undefined);
  const match = known[raw];
  if (match) return compare(match.label, match.ok);
  return compare(`Yahoo reports "${raw}"`, undefined);
}

// Yahoo's settings don't carry the FAB budget, but each team's FAAB left
// does (the roster sync reads it). A team can't have more left than the
// budget, so more than InfiniFaab's budget means Yahoo's is bigger. With
// InfiniFaab's ledger as the only record nobody spends on Yahoo, so the
// most any team has left is Yahoo's budget. When Yahoo mirrors FAAB, every
// team may have spent some, so less than the budget proves nothing.
function yahooBudgetCheck(
  input: WaiverSettingsInput,
): Pick<WaiverSettingCheck, "current" | "status"> {
  const most = input.readings?.maxTeamFaabLeft;
  const budget = input.infiniFaabBudget;
  if (most === undefined || budget === undefined || input.readings?.usesFaab === false) {
    return compare(null, undefined);
  }
  if (most > budget) return compare(`At least ${dollars(most)} (a team has that much left)`, false);
  if (most === budget) return compare(dollars(most), true);
  if (input.faabMode === "infinifaab") {
    return compare(`${dollars(most)} (the most any team has left)`, false);
  }
  return compare(`Can't tell: the most any team has left is ${dollars(most)}`, undefined);
}

function yahooChecks(input: WaiverSettingsInput): WaiverSettingCheck[] {
  const r = input.readings ?? {};
  const days = r.waiverDays;
  const usesFaab = r.usesFaab;
  return [
    {
      key: "waiverRule",
      label: "Waiver Rule",
      recommended: "Game Time - Tuesday",
      ...yahooCode(r.waiverRule, YAHOO_WAIVER_RULES),
      why: "Players stay on waivers from kickoff to Tuesday night, so InfiniFaab's weekly run settles them before they become free agents.",
    },
    {
      key: "waiverDays",
      label: "Time Players Are On Waivers",
      recommended: `${RECOMMENDED_YAHOO_WAIVER_DAYS} days`,
      ...compare(
        days === undefined ? null : days === 0 ? "No waivers" : `${days} day${days === 1 ? "" : "s"}`,
        days === undefined ? undefined : days === RECOMMENDED_YAHOO_WAIVER_DAYS,
      ),
      why: "A dropped player stays on waivers long enough for InfiniFaab's next-day run, then reaches free agency soon after if nobody bid.",
    },
    {
      key: "waiverPriority",
      label: "Determine Waiver Priority By",
      recommended: "FAB w/ Continual rolling list tiebreak",
      // FAB on/off is readable; which tiebreak isn't (Yahoo's waiver_type
      // codes aren't known), so FAB on still needs a look.
      ...(usesFaab === undefined
        ? compare(null, undefined)
        : usesFaab
          ? compare(
              r.waiverTypeCode
                ? `FAB on (Yahoo reports "${r.waiverTypeCode}")`
                : "FAB on (tiebreak can't be read)",
              undefined,
            )
          : compare("FAB off", false)),
      why: "Teams have FAAB budgets on Yahoo, and the rolling list matches InfiniFaab's waiver order.",
    },
    {
      key: "postDraft",
      label: "After Draft, Make All Un-rostered Players",
      recommended: "Follow Waiver Rules",
      ...yahooCode(r.postDraftPlayers, YAHOO_POST_DRAFT),
      why: "Undrafted players go through waivers, and InfiniFaab's board, instead of becoming free agents right after the draft.",
    },
    {
      key: "faabBudget",
      label: "FAB budget",
      recommended: budgetRecommendation(input.infiniFaabBudget),
      ...yahooBudgetCheck(input),
      why: "Managers see the same budget on Yahoo and InfiniFaab.",
    },
    {
      key: "lockTeams",
      label: "Lock Teams",
      recommended: "Off",
      current: null,
      status: "confirmByHand",
      why: "Locking roster changes would also block free agent adds, which stay open on Yahoo.",
    },
    { ...NO_CLAIMS_RULE, label: "League rule: no Yahoo waiver claims" },
  ];
}

// Sleeper and ESPN (drafts): FAAB on, with InfiniFaab's budget.
function faabChecks(
  input: WaiverSettingsInput,
  labels: { faab: string; budget: string; platform: string },
): WaiverSettingCheck[] {
  const r = input.readings ?? {};
  const budget = input.infiniFaabBudget;
  const platformBudget = r.usesFaab === false ? undefined : r.faabBudget;
  return [
    {
      key: "usesFaab",
      label: labels.faab,
      recommended: "FAAB",
      ...compare(
        r.usesFaab === undefined ? null : r.usesFaab ? "FAAB" : "No FAAB",
        r.usesFaab,
      ),
      why: "Teams have FAAB budgets on the platform too.",
    },
    {
      key: "faabBudget",
      label: labels.budget,
      recommended: budgetRecommendation(budget),
      ...compare(
        platformBudget === undefined ? null : dollars(platformBudget),
        platformBudget === undefined || budget === undefined ? undefined : platformBudget === budget,
      ),
      why: `Managers see the same budget on ${labels.platform} and InfiniFaab.`,
    },
    { ...NO_CLAIMS_RULE, label: `League rule: no ${labels.platform} waiver claims` },
  ];
}

export function evaluateWaiverSettings(input: WaiverSettingsInput): WaiverSettingCheck[] {
  switch (input.provider) {
    case "yahoo":
      return yahooChecks(input);
    case "sleeper":
      return faabChecks(input, { faab: "Waiver type", budget: "Waiver budget", platform: "Sleeper" });
    case "espn":
      return faabChecks(input, {
        faab: "Use FAAB",
        budget: "FAAB budget",
        platform: "ESPN",
      });
  }
}

export function countNeedsChange(checks: WaiverSettingCheck[]): number {
  return checks.filter((check) => check.status === "needsChange").length;
}

export function seasonWaiverProvider(season: {
  yahooLeagueKey?: string;
  sleeperLeagueId?: string;
  espnLeagueId?: string;
}): WaiverProvider | null {
  if (season.yahooLeagueKey) return "yahoo";
  if (season.sleeperLeagueId) return "sleeper";
  if (season.espnLeagueId) return "espn";
  return null;
}

// Readings equal field by field - the sync writes only when something
// changed, so screens reading the check don't re-run every 30 minutes.
export function sameReadings(a: WaiverReadings, b: WaiverReadings): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof WaiverReadings>;
  for (const key of keys) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

export async function readWaiverSettingsRow(
  ctx: Pick<QueryCtx, "db">,
  seasonId: Id<"seasons">,
): Promise<Doc<"faPlatformWaiverSettings"> | null> {
  return await ctx.db
    .query("faPlatformWaiverSettings")
    .withIndex("by_season", (q) => q.eq("seasonId", seasonId))
    .unique();
}

// The check for one season, from rows the caller already has - shared by
// infinileague/auction/settingsCheck.ts and leagues.ts's dashboard cards.
// Null for a league with no platform.
export function checkSeasonWaiverSettings(
  season: Doc<"seasons">,
  row: Doc<"faPlatformWaiverSettings"> | null,
  faabMode: "infinifaab" | "mirrored",
): { provider: WaiverProvider; settings: WaiverSettingCheck[] } | null {
  const provider = seasonWaiverProvider(season);
  if (!provider) return null;
  // Readings from another platform (the league was re-linked) don't count.
  const readings = row && row.provider === provider ? row.readings : null;
  return {
    provider,
    settings: evaluateWaiverSettings({
      provider,
      readings,
      infiniFaabBudget: season.faabBudget,
      faabMode,
    }),
  };
}

// The Dashboard card's count - one indexed read (leagues.ts asks only for
// an owner's leagues). 0 with the auction off or no platform.
export async function seasonSettingsNeedChange(
  ctx: Pick<QueryCtx, "db">,
  season: Doc<"seasons">,
  settings: Doc<"faAuctionSettings"> | null,
): Promise<number> {
  if (!settings?.enabled || !seasonWaiverProvider(season)) return 0;
  const check = checkSeasonWaiverSettings(
    season,
    await readWaiverSettingsRow(ctx, season._id),
    settings.faabMode ?? "infinifaab",
  );
  return check ? countNeedsChange(check.settings) : 0;
}
