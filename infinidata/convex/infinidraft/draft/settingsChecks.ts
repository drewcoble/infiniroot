import type { MutationCtx } from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";
import { expandRosterSlots } from "../../lib/rosterSlots";
import { resolveDraftType } from "../../draftType";
import { listTouchedSlots } from "./pickSlots";

// Story 491 (warn, not lock): once a draft has started, league settings can
// still change, but never into a state the picks already made can't fit.
// These are the hard limits behind the app's warnings:
// - the budget can't drop below what any team has already spent,
// - roster spots can't drop below the most players any team already has,
// - and (snake/linear) not below a round that has a traded or forfeited pick.
// Everything else (scoring, flex rules, a bigger roster or budget) just
// changes, and syncDraftStatus re-checks completion and the clock after.

type TeamTotals = {
  spentByTeam: Map<Id<"seasonTeams">, number>;
  countByTeam: Map<Id<"seasonTeams">, number>;
};

async function loadTeamTotals(
  ctx: MutationCtx,
  draftId: Id<"drafts">,
): Promise<TeamTotals> {
  const picks = await ctx.db
    .query("draftPicks")
    .withIndex("by_draft_sequence", (q) => q.eq("draftId", draftId))
    .collect();
  const spentByTeam = new Map<Id<"seasonTeams">, number>();
  const countByTeam = new Map<Id<"seasonTeams">, number>();
  for (const pick of picks) {
    spentByTeam.set(pick.teamId, (spentByTeam.get(pick.teamId) ?? 0) + (pick.price ?? 0));
    countByTeam.set(pick.teamId, (countByTeam.get(pick.teamId) ?? 0) + 1);
  }
  return { spentByTeam, countByTeam };
}

async function teamName(ctx: MutationCtx, teamId: Id<"seasonTeams">): Promise<string> {
  return (await ctx.db.get(teamId))?.name ?? "A team";
}

function largest(
  map: Map<Id<"seasonTeams">, number>,
): [Id<"seasonTeams">, number] | null {
  let best: [Id<"seasonTeams">, number] | null = null;
  for (const entry of map) {
    if (!best || entry[1] > best[1]) best = entry;
  }
  return best;
}

// The league budget can't go below what a team on it has spent (a team
// with its own budget, salaryCapOverride, isn't affected).
export async function assertBudgetFitsSpend(
  ctx: MutationCtx,
  season: Doc<"seasons">,
  draft: Doc<"drafts">,
  salaryCap: number,
): Promise<void> {
  if (resolveDraftType(season, draft) !== "auction") return;
  if (salaryCap >= season.salaryCap) return;
  const { spentByTeam } = await loadTeamTotals(ctx, draft._id);
  const onLeagueBudget = new Map<Id<"seasonTeams">, number>();
  for (const [teamId, spent] of spentByTeam) {
    const team = await ctx.db.get(teamId);
    if (team && team.salaryCapOverride === undefined) onLeagueBudget.set(teamId, spent);
  }
  const top = largest(onLeagueBudget);
  if (top && top[1] > salaryCap) {
    throw new Error(
      `${await teamName(ctx, top[0])} has already spent $${top[1]}, so the budget can't go below $${top[1]}.`,
    );
  }
}

// One team's own budget can't go below what it has spent.
export async function assertTeamBudgetFitsSpend(
  ctx: MutationCtx,
  draft: Doc<"drafts">,
  team: Doc<"seasonTeams">,
  salaryCap: number,
): Promise<void> {
  const spent =
    (await loadTeamTotals(ctx, draft._id)).spentByTeam.get(team._id) ?? 0;
  if (spent > salaryCap) {
    throw new Error(
      `${team.name} has already spent $${spent}, so its budget can't go below $${spent}.`,
    );
  }
}

// A team's spend after a keeper price is added or raised can't pass its
// budget. Checked once the draft has started, like the rest of this file.
export async function assertTeamCanAfford(
  ctx: MutationCtx,
  season: Doc<"seasons">,
  draft: Doc<"drafts">,
  teamId: Id<"seasonTeams">,
  extraSpend: number,
): Promise<void> {
  if (resolveDraftType(season, draft) !== "auction" || extraSpend <= 0) return;
  const team = await ctx.db.get(teamId);
  const cap = team?.salaryCapOverride ?? season.salaryCap;
  const spent =
    (await loadTeamTotals(ctx, draft._id)).spentByTeam.get(teamId) ?? 0;
  if (spent + extraSpend > cap) {
    throw new Error(
      `${team?.name ?? "This team"} has $${Math.max(cap - spent, 0)} left, so this keeper doesn't fit its budget.`,
    );
  }
}

// One more player for a team has to fit its roster.
export async function assertTeamHasOpenSpot(
  ctx: MutationCtx,
  season: Doc<"seasons">,
  draft: Doc<"drafts">,
  teamId: Id<"seasonTeams">,
): Promise<void> {
  const count =
    (await loadTeamTotals(ctx, draft._id)).countByTeam.get(teamId) ?? 0;
  if (count >= expandRosterSlots(season.rosterSlots).length) {
    throw new Error(`${await teamName(ctx, teamId)}'s roster is full.`);
  }
}

// Story 569: what's off about an auction win before it's recorded: a team
// with no open spot, or a price above the team's max bid (its money left,
// less $1 for each of its other open spots). The app shows these as a
// warning the host can override (story 491's warn, not lock), so this
// returns them instead of throwing. Same math as the app's max bid
// (teamBudget.ts computeTeamBudgetStats).
export async function auctionWinWarnings(
  ctx: MutationCtx,
  season: Doc<"seasons">,
  draft: Doc<"drafts">,
  team: Doc<"seasonTeams">,
  price: number,
): Promise<string[]> {
  const totals = await loadTeamTotals(ctx, draft._id);
  const filled = totals.countByTeam.get(team._id) ?? 0;
  const spent = totals.spentByTeam.get(team._id) ?? 0;
  const spots = expandRosterSlots(season.rosterSlots).length;
  const open = spots - filled;
  if (open <= 0) {
    return [`${team.name}'s roster is full, with ${filled} of ${spots} spots filled.`];
  }
  const remaining = (team.salaryCapOverride ?? season.salaryCap) - spent;
  const maxBid = remaining - (open - 1);
  if (price <= maxBid) return [];
  // The app shows a max bid below $0 as $0.
  const shownMax = Math.max(maxBid, 0);
  if (price > remaining) {
    const over = price - remaining;
    return [
      remaining > 0
        ? `${team.name}'s max bid is $${shownMax}. It has $${remaining} left, so $${price} would put it $${over} over its budget.`
        : `${team.name}'s max bid is $${shownMax}. It has no money left, so $${price} would put it $${over} over its budget.`,
    ];
  }
  const others = open - 1;
  return [
    `${team.name}'s max bid is $${shownMax}. At $${price}, it couldn't fill its other ${others} open ${others === 1 ? "spot" : "spots"} at $1 each.`,
  ];
}

// Roster spots can't drop below the most players any team already has, or
// (snake/linear) below a round that has a traded or forfeited pick or a
// keeper.
export async function assertRosterFitsPicks(
  ctx: MutationCtx,
  draft: Doc<"drafts">,
  rosterSlots: Doc<"seasons">["rosterSlots"],
): Promise<void> {
  const total = expandRosterSlots(rosterSlots).length;
  const top = largest((await loadTeamTotals(ctx, draft._id)).countByTeam);
  if (top && top[1] > total) {
    throw new Error(
      `${await teamName(ctx, top[0])} already has ${top[1]} players, so roster spots can't go below ${top[1]}.`,
    );
  }
  let highestRound = 0;
  for (const row of await listTouchedSlots(ctx, draft._id)) highestRound = Math.max(highestRound, row.round);
  if (highestRound > total) {
    throw new Error(
      `Round ${highestRound} has a traded or forfeited pick, so roster spots can't go below ${highestRound}.`,
    );
  }
  const picks = await ctx.db
    .query("draftPicks")
    .withIndex("by_draft_sequence", (q) => q.eq("draftId", draft._id))
    .collect();
  const keeperRound = picks
    .filter((p) => p.isKeeper === true)
    .reduce((max, p) => Math.max(max, p.round ?? 0), 0);
  if (keeperRound > total) {
    throw new Error(
      `A keeper is in round ${keeperRound}, so roster spots can't go below ${keeperRound}.`,
    );
  }
}
