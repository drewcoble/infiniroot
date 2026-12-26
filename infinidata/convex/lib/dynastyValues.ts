import type { Doc } from "../_generated/dataModel";
import type { RosterSlotCounts } from "./rosterSlots";

// Dynasty values for a dynasty league's draft (story 477; source picked on
// story 476: FantasyCalc, isDynasty=true). Pure helpers, shared by the
// fetch (convex/infinidraft/draft/dynastyValues.ts), the Trade tab's
// FantasyCalc cache (convex/infinileague/season/tradeValues.ts) and the
// draft's value engine (convex/draftValues.ts).

export interface FantasyCalcSettings {
  teams: number;
  qbs: number;
  ppr: number;
  dynasty: boolean;
}

// fantasyCalcValues.key: "teams:qbs:ppr" for redraft (the Trade tab's
// existing rows keep their keys), with a "d:" prefix for dynasty so the
// two never overwrite each other.
export function fantasyCalcKey(settings: FantasyCalcSettings): string {
  const base = `${settings.teams}:${settings.qbs}:${settings.ppr}`;
  return settings.dynasty ? `d:${base}` : base;
}

export function fantasyCalcUrl(settings: FantasyCalcSettings): string {
  return (
    `https://api.fantasycalc.com/values/current?isDynasty=${settings.dynasty}` +
    `&numQbs=${settings.qbs}&numTeams=${settings.teams}&ppr=${settings.ppr}`
  );
}

// The FantasyCalc settings that match a league: its team count, 1QB or
// superflex, and its PPR.
export function fantasyCalcSettingsOf(
  season: Pick<Doc<"seasons">, "teamCount" | "rosterSlots" | "scoring">,
  dynasty: boolean,
): FantasyCalcSettings {
  return {
    teams: season.teamCount,
    qbs: season.rosterSlots.SUPERFLEX > 0 ? 2 : 1,
    ppr: season.scoring === "PPR" ? 1 : season.scoring === "HALF" ? 0.5 : 0,
    dynasty,
  };
}

// FantasyCalc doesn't value kickers or defenses.
export const DYNASTY_UNPRICED_POSITIONS: ReadonlySet<string> = new Set(["K", "DST"]);

interface ValueRow {
  fpid: number;
  position: string;
  points: number;
  positionRank: number;
  valueOverReplacement: number;
  dollarValue: number;
}

// Turns a draft's redraft value rows into dynasty ones, in the same shape,
// so every screen that reads dollarValue, valueOverReplacement or
// positionRank (the board, ranks, My Team, the report card) follows dynasty
// order with no change of its own. The redraft numbers stay on each row as
// redraftDollarValue, redraftValueOverReplacement and redraftPositionRank
// (the player popover and the Players tab's Win now switch read them), and
// FantasyCalc's own number as dynastyValue.
//
// The same idea as the redraft VBD engine, on FantasyCalc's value instead
// of projected points: the player just outside the draftable spots sets the
// replacement value, and the spendable dollars above $1 a spot are split by
// how far each player is above it (FantasyCalc's values are already a
// market scale, so the split is linear). Kickers and defenses keep their
// redraft values, and their dollars come out of the split first.
export function applyDynastyValues<Row extends ValueRow>(
  rows: Row[],
  dynastyByFpid: ReadonlyMap<number, number>,
  league: {
    rosterSlots: RosterSlotCounts;
    teamCount: number;
    // Same two totals the redraft engine uses: spendable dollars (cap
    // minus keepers) and draftable spots (roster spots minus keepers).
    totalDraftDollars: number;
    draftableSpots: number;
  },
): (Row & {
  redraftDollarValue: number;
  redraftValueOverReplacement: number;
  redraftPositionRank: number;
  dynastyValue: number | null;
})[] {
  const priced = rows.filter((row) => !DYNASTY_UNPRICED_POSITIONS.has(row.position));
  const unpriced = rows.filter((row) => DYNASTY_UNPRICED_POSITIONS.has(row.position));
  const valueOf = (row: Row) => dynastyByFpid.get(row.fpid) ?? 0;

  const unpricedSpots =
    league.teamCount * (league.rosterSlots.K + league.rosterSlots.DST);
  const pricedSpots = Math.max(league.draftableSpots - unpricedSpots, 0);
  const ordered = [...priced].sort(
    (a, b) => valueOf(b) - valueOf(a) || b.points - a.points,
  );
  const replacement = ordered[pricedSpots] ? valueOf(ordered[pricedSpots]) : 0;

  const unpricedSurplus = unpriced.reduce(
    (sum, row) => sum + Math.max(row.dollarValue - 1, 0),
    0,
  );
  const surplus = Math.max(
    league.totalDraftDollars - league.draftableSpots - unpricedSurplus,
    0,
  );
  const totalWeight = priced.reduce(
    (sum, row) => sum + Math.max(valueOf(row) - replacement, 0),
    0,
  );

  // Position ranks by dynasty value, ties by points.
  const positionRankByFpid = new Map<number, number>();
  const byPosition = new Map<string, Row[]>();
  for (const row of ordered) {
    const list = byPosition.get(row.position) ?? [];
    list.push(row);
    byPosition.set(row.position, list);
  }
  for (const list of byPosition.values()) {
    list.forEach((row, index) => positionRankByFpid.set(row.fpid, index + 1));
  }

  return rows.map((row) => {
    const redraft = {
      redraftDollarValue: row.dollarValue,
      redraftValueOverReplacement: row.valueOverReplacement,
      redraftPositionRank: row.positionRank,
    };
    if (DYNASTY_UNPRICED_POSITIONS.has(row.position)) {
      return { ...row, ...redraft, dynastyValue: null };
    }
    const value = valueOf(row);
    const weight = Math.max(value - replacement, 0);
    return {
      ...row,
      positionRank: positionRankByFpid.get(row.fpid) ?? row.positionRank,
      valueOverReplacement: value - replacement,
      dollarValue: totalWeight > 0 ? 1 + (weight / totalWeight) * surplus : 1,
      ...redraft,
      dynastyValue: value,
    };
  });
}
