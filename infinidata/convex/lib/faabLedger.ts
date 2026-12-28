import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";

/**
 * InfiniFaab's FAAB ledger math (schema.ts's faAuctionLedger). A team's
 * remaining FAAB depends on the league's FAAB mode (faAuctionSettings.
 * faabMode):
 *
 * - "infinifaab" (platform FAAB off - the Yahoo default): the ledger is the
 *   only record. Remaining = budget (or the team's override) + every ledger
 *   amount: awards (negative), commissioner adjustments and FAAB trades.
 *   The platform's spent is ignored.
 * - "mirrored" (the platform keeps FAAB too): the platform's spent is the
 *   record, and the ledger covers only what it hasn't caught up to yet.
 *   Remaining = budget - platform spent - awards still pending on the
 *   platform + commissioner adjustments. A platform sync settles pending
 *   awards once its spent covers them (reconcilePlatformSpend), so none is
 *   counted twice; trades are the platform's to track here.
 *
 * A voided win (story 97, "awardVoid") reverses its award: +price, so in
 * InfiniFaab-only mode the two cancel out. While mirrored, an award still
 * pending is marked "voided" and stops counting (the platform never
 * charges it), and a void of an award the platform already charged counts
 * until a sync shows the platform's spent come down by its amount. If a
 * sync then shows the platform charged a voided award after all (story
 * 238), that award settles and its void becomes such a pending refund.
 *
 * Either way a win lowers remaining FAAB the moment its run closes, so the
 * same dollars can't be bid again in the next run.
 */

export type FaabMode = "infinifaab" | "mirrored";

export const DEFAULT_FAAB_MODE: FaabMode = "infinifaab";

type LedgerAmount = Pick<Doc<"faAuctionLedger">, "kind" | "amount" | "platformStatus">;

export function computeRemainingFaab(input: {
  mode: FaabMode;
  budget: number;
  platformSpent: number;
  entries: LedgerAmount[];
}): number {
  let remaining = input.budget;
  if (input.mode === "mirrored") remaining -= input.platformSpent;
  for (const entry of input.entries) {
    if (input.mode === "infinifaab" || countsWhileMirrored(entry)) remaining += entry.amount;
  }
  return remaining;
}

// What a team has paid for wins this season (the Dashboard's Spent):
// awards less the wins voided since. Adjustments and FAAB trades move a
// team's budget, not its spending, so they stay out. While mirrored, the
// platform's spent is the record plus any award (or void) it hasn't caught
// up to yet - the same entries computeRemainingFaab counts. Like remaining
// FAAB, it never counts open bids.
export function computeSpentFaab(input: {
  mode: FaabMode;
  platformSpent: number;
  entries: LedgerAmount[];
}): number {
  let spent = input.mode === "mirrored" ? input.platformSpent : 0;
  for (const entry of input.entries) {
    if (entry.kind !== "award" && entry.kind !== "awardVoid") continue;
    if (input.mode === "infinifaab" || countsWhileMirrored(entry)) spent -= entry.amount;
  }
  // 0 - x stores no -0 when nothing was spent.
  return spent === 0 ? 0 : spent;
}

// Mirrored: adjustments always count; an award only while it's pending on
// the platform, and a void only while its refund is (story 97). One written
// before the league mirrored (no platformStatus) was never the platform's
// to catch up to.
function countsWhileMirrored(entry: LedgerAmount): boolean {
  if (entry.kind === "adjustment") return true;
  if (entry.kind === "award" || entry.kind === "awardVoid") {
    return entry.platformStatus === "pending";
  }
  return false;
}

// The largest set of pending awards the exact-match search tries; past it,
// only the oldest are considered. 2^16 subsets is still cheap.
const MAX_MATCH_AWARDS = 16;

// Which pending awards (oldest first) a rise in the platform's spent paid
// for: a set whose prices add up to the rise exactly - the oldest awards
// first when there's a choice. Null when no set matches (or the spent went
// down), which is a mismatch: nothing settles, so the awards keep counting
// and the team can't spend money it may not have.
export function matchPlatformSpend<T extends { price: number }>(
  rise: number,
  pending: T[],
): T[] | null {
  if (rise <= 0) return rise === 0 ? [] : null;

  let prefixTotal = 0;
  for (let i = 0; i < pending.length; i++) {
    prefixTotal += pending[i]!.price;
    if (prefixTotal === rise) return pending.slice(0, i + 1);
    if (prefixTotal > rise) break;
  }

  // Awards entered on the platform out of order. Masks count up, and bit i
  // is the i-th oldest award, so sets of older awards are tried first.
  const candidates = pending.slice(0, MAX_MATCH_AWARDS);
  for (let mask = 1; mask < 1 << candidates.length; mask++) {
    let total = 0;
    for (let i = 0; i < candidates.length; i++) {
      if (mask & (1 << i)) total += candidates[i]!.price;
    }
    if (total === rise) return candidates.filter((_, i) => mask & (1 << i));
  }
  return null;
}

export async function readFaabMode(
  ctx: QueryCtx,
  seasonId: Id<"seasons">,
): Promise<FaabMode> {
  const settings = await ctx.db
    .query("faAuctionSettings")
    .withIndex("by_season", (q) => q.eq("seasonId", seasonId))
    .unique();
  return settings?.faabMode ?? DEFAULT_FAAB_MODE;
}

// The league's FAAB mode when it uses InfiniFaab (the auction is turned
// on), or null when it doesn't - then other apps keep the platform's own
// number (budget - platform spent). One indexed read.
export async function readInfiniFaabMode(
  ctx: QueryCtx,
  seasonId: Id<"seasons">,
): Promise<FaabMode | null> {
  const settings = await ctx.db
    .query("faAuctionSettings")
    .withIndex("by_season", (q) => q.eq("seasonId", seasonId))
    .unique();
  if (!settings?.enabled) return null;
  return settings.faabMode ?? DEFAULT_FAAB_MODE;
}

// Every team's remaining FAAB from the ledger - one indexed read of the
// whole league's ledger, never one per team. The same number teamRemaining
// Faab gives one team: the Dashboard, InfiniLeague's standings and its FAAB
// suggestions all read it here, so they can't drift apart. Never counts
// open bids.
export async function leagueRemainingFaab(
  ctx: QueryCtx,
  season: Doc<"seasons">,
  teams: Doc<"seasonTeams">[],
  mode: FaabMode,
): Promise<Map<Id<"seasonTeams">, number>> {
  const faab = await leagueFaab(ctx, season, teams, mode);
  return new Map([...faab].map(([teamId, { remaining }]) => [teamId, remaining]));
}

// leagueRemainingFaab plus what each team has spent on wins (computeSpent
// Faab), from the same single read of the league's ledger.
export async function leagueFaab(
  ctx: QueryCtx,
  season: Doc<"seasons">,
  teams: Doc<"seasonTeams">[],
  mode: FaabMode,
): Promise<Map<Id<"seasonTeams">, { remaining: number; spent: number }>> {
  const ledger = await ctx.db
    .query("faAuctionLedger")
    .withIndex("by_season_team", (q) => q.eq("seasonId", season._id))
    .collect();
  const entriesByTeam = new Map<Id<"seasonTeams">, Doc<"faAuctionLedger">[]>();
  for (const entry of ledger) {
    const entries = entriesByTeam.get(entry.teamId) ?? [];
    entries.push(entry);
    entriesByTeam.set(entry.teamId, entries);
  }
  return new Map(
    teams.map((team) => {
      const platformSpent = team.faabSpent ?? 0;
      const entries = entriesByTeam.get(team._id) ?? [];
      return [
        team._id,
        {
          remaining: computeRemainingFaab({
            mode,
            budget: teamBudget(season, team),
            platformSpent,
            entries,
          }),
          spent: computeSpentFaab({ mode, platformSpent, entries }),
        },
      ];
    }),
  );
}

// One team's ledger, oldest first.
export async function listTeamLedger(
  ctx: QueryCtx,
  seasonId: Id<"seasons">,
  teamId: Id<"seasonTeams">,
): Promise<Doc<"faAuctionLedger">[]> {
  return await ctx.db
    .query("faAuctionLedger")
    .withIndex("by_season_team", (q) => q.eq("seasonId", seasonId).eq("teamId", teamId))
    .collect();
}

export function teamBudget(season: Doc<"seasons">, team: Doc<"seasonTeams">): number {
  return team.faabBudgetOverride ?? season.faabBudget ?? 0;
}

// A team's remaining FAAB from its ledger - what placeBid's cap and the
// Dashboard both start from. Never counts open bids.
export async function teamRemainingFaab(
  ctx: QueryCtx,
  season: Doc<"seasons">,
  team: Doc<"seasonTeams">,
  mode: FaabMode,
): Promise<number> {
  return computeRemainingFaab({
    mode,
    budget: teamBudget(season, team),
    platformSpent: team.faabSpent ?? 0,
    entries: await listTeamLedger(ctx, season._id, team._id),
  });
}

// Writes the ledger entry for one win, at the price paid. While mirrored,
// it waits on the platform ("pending") - except a $0 win, which the
// platform's spent never shows. Returns the entry, for the win's move
// check (moveChecks.ts).
export async function recordAward(
  ctx: MutationCtx,
  args: {
    cycle: Doc<"faAuctionCycles">;
    teamId: Id<"seasonTeams">;
    fpid: number;
    price: number;
    mode: FaabMode;
    now: number;
  },
): Promise<Id<"faAuctionLedger">> {
  const mirrored = args.mode === "mirrored";
  return await ctx.db.insert("faAuctionLedger", {
    seasonId: args.cycle.seasonId,
    teamId: args.teamId,
    kind: "award",
    // 0 - price, not -price, so a $0 win isn't stored as -0.
    amount: 0 - args.price,
    createdAt: args.now,
    fpid: args.fpid,
    cycleId: args.cycle._id,
    cycleType: args.cycle.type ?? "weekly",
    ...(mirrored && args.price > 0 ? { platformStatus: "pending" as const } : {}),
    ...(mirrored && args.price === 0
      ? { platformStatus: "settled" as const, settledAt: args.now }
      : {}),
  });
}

// Whether the platform shows a voided win (story 238): its player is on
// the team's roster in this sync, or the win's move check (story 96) saw
// the add before the void. One indexed read per voided award, and a team
// has only a few.
async function voidedWinOnPlatform(
  ctx: MutationCtx,
  award: Doc<"faAuctionLedger">,
  rosterFpids: ReadonlySet<number>,
): Promise<boolean> {
  const fpid = award.fpid;
  if (fpid === undefined) return false;
  if (rosterFpids.has(fpid)) return true;
  if (award.cycleId === undefined) return false;
  const checks = await ctx.db
    .query("faAuctionMoveChecks")
    .withIndex("by_season_fpid", (q) => q.eq("seasonId", award.seasonId).eq("fpid", fpid))
    .collect();
  return checks.some(
    (check) =>
      check.cycleId === award.cycleId &&
      check.teamId === award.teamId &&
      check.addedAt !== undefined,
  );
}

async function findOpenDropFlag(ctx: MutationCtx, team: Doc<"seasonTeams">) {
  const open = await ctx.db
    .query("faAuctionFaabMismatches")
    .withIndex("by_season_dismissed", (q) =>
      q.eq("seasonId", team.seasonId).eq("dismissedAt", undefined),
    )
    .collect();
  return open.find((row) => row.teamId === team._id && row.kind === "drop") ?? null;
}

// Called by every provider roster sync (rosterSync.ts's
// replaceRosterForTeam) before it stores the platform's new spent: when the
// league mirrors FAAB, settles the pending awards the change covers, or
// flags the change to the commissioner when it can't be explained. A
// team's first sync (no stored spent yet) with nothing pending just sets
// the starting point.
//
// Returns the spent to store. While mirrored, a drop in the platform's spent
// is not trusted (a failed read looks the same): the stored spent stays, so
// remaining FAAB doesn't rise, and one open "drop" flag per team waits for
// the commissioner to accept the lower value (acceptFaabDrop).
//
// rosterFpids: the team's roster in this sync. Story 238 matches a rise to
// a voided win only when the platform shows that win: its player is on
// this roster, or its move check saw the add.
export async function reconcilePlatformSpend(
  ctx: MutationCtx,
  team: Doc<"seasonTeams">,
  platformSpent: number,
  now: number,
  rosterFpids: ReadonlySet<number> = new Set(),
): Promise<number> {
  const before = team.faabSpent ?? 0;
  const mirrored = (await readFaabMode(ctx, team.seasonId)) === "mirrored";
  // A reading that's no longer lower retires the team's open drop flag, so
  // accepting it can't lower spent below what the platform now says.
  if (mirrored && platformSpent >= before) {
    const stale = await findOpenDropFlag(ctx, team);
    if (stale) await ctx.db.patch(stale._id, { dismissedAt: now });
  }
  if (platformSpent === before || !mirrored) return platformSpent;

  const entries = await listTeamLedger(ctx, team.seasonId, team._id);
  const pending = entries
    .filter((entry) => entry.kind === "award" && entry.platformStatus === "pending")
    .map((entry) => ({ entry, price: -entry.amount }));
  const pendingTotal = pending.reduce((sum, { price }) => sum + price, 0);

  if (team.faabSpent !== undefined && platformSpent < before) {
    // Story 97: a drop that's exactly some voided wins' refunds is the
    // commissioner refunding them on the platform - they settle and the
    // lower spent is trusted. Anything else is held for the commissioner.
    const refunds = entries
      .filter((entry) => entry.kind === "awardVoid" && entry.platformStatus === "pending")
      .map((entry) => ({ entry, price: entry.amount }));
    const refunded = refunds.length > 0 ? matchPlatformSpend(before - platformSpent, refunds) : null;
    if (refunded && refunded.length > 0) {
      for (const { entry } of refunded) {
        await ctx.db.patch(entry._id, { platformStatus: "settled", settledAt: now });
      }
      const stale = await findOpenDropFlag(ctx, team);
      if (stale) await ctx.db.patch(stale._id, { dismissedAt: now });
      return platformSpent;
    }
    const existing = await findOpenDropFlag(ctx, team);
    if (existing) {
      // Newest reading, so accepting applies what the platform says now.
      if (existing.platformSpentAfter !== platformSpent) {
        await ctx.db.patch(existing._id, { platformSpentAfter: platformSpent });
      }
    } else {
      await ctx.db.insert("faAuctionFaabMismatches", {
        seasonId: team.seasonId,
        teamId: team._id,
        kind: "drop",
        platformSpentBefore: before,
        platformSpentAfter: platformSpent,
        pendingTotal,
        createdAt: now,
      });
    }
    return before;
  }

  if (team.faabSpent === undefined && pending.length === 0) return platformSpent;

  const rise = platformSpent - before;
  const matched = matchPlatformSpend(rise, pending);
  if (matched) {
    for (const { entry } of matched) {
      await ctx.db.patch(entry._id, { platformStatus: "settled", settledAt: now });
    }
    return platformSpent;
  }

  // Story 238: a win voided while its award was still pending may already
  // have been charged on the platform before a sync showed it. Only when
  // the pending awards alone can't explain the rise, try them together
  // with the voided ones the platform shows it has (onPlatform): a voided
  // award the rise covers settles (the platform charged it), and its void
  // turns into a refund still to make on the platform - "pending" like any
  // other charged win's void, so it counts while mirrored and the voided
  // win still costs nothing. A rise that only happens to equal a voided
  // win's price, with no sign the platform has that win, stays a mismatch
  // for the commissioner to look at.
  const voided: Array<{ entry: Doc<"faAuctionLedger">; price: number }> = [];
  for (const entry of entries) {
    if (entry.kind !== "award" || entry.platformStatus !== "voided") continue;
    if (!(await voidedWinOnPlatform(ctx, entry, rosterFpids))) continue;
    voided.push({ entry, price: -entry.amount });
  }
  const withVoided = voided.length > 0 ? matchPlatformSpend(rise, [...pending, ...voided]) : null;
  if (withVoided) {
    for (const { entry } of withVoided) {
      await ctx.db.patch(entry._id, { platformStatus: "settled", settledAt: now });
      if (entry.platformStatus !== "voided") continue;
      const reversal = entries.find(
        (row) => row.kind === "awardVoid" && row.reversesEntryId === entry._id,
      );
      if (reversal) await ctx.db.patch(reversal._id, { platformStatus: "pending" });
    }
    return platformSpent;
  }
  await ctx.db.insert("faAuctionFaabMismatches", {
    seasonId: team.seasonId,
    teamId: team._id,
    platformSpentBefore: before,
    platformSpentAfter: platformSpent,
    pendingTotal,
    createdAt: now,
  });
  return platformSpent;
}
