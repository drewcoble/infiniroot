import { bracketRoundCount } from "./bracketMath";
import { isPowerOfTwo, losersRounds } from "./doubleElim";
import { serpentineSchedule } from "./serpentine";
import type {
  BracketStage,
  Bonus,
  DoubleElimStage,
  DraftState,
  GroupStage,
  ManualGroups,
  MatchupDraftFormation,
  PlayoffFormat,
  PointsStage,
  Stage,
  TeamSource,
  Tiebreaker,
} from "./format";

// Evaluates a PlayoffFormat against a season's scores. Pure and
// deterministic: the caller decides which scores go in - final and live
// for "where things stand", projections for the projected picture, a
// sampled season per simulation run, or a viewer's what-if picks.

export interface SeasonInput {
  teamIds: string[];
  // Regular-season head-to-head games from the platform schedule.
  schedule: { weeks: number[]; teamIds: [string, string] }[];
  // Every team also plays the week's median score (Sleeper).
  medianGame: boolean;
  // Raw points per team per week, where known.
  points: Record<string, Record<number, number>>;
  // Weeks up to here are final; later weeks' points are live or projected.
  finalThroughWeek: number;
  draft: DraftState;
  // Fill undecided draft and rematch picks with the drafter's weakest
  // option (lower strength = weaker), and hand-set groups' unset weeks
  // with serpentine pairs - simulations only.
  autoPick?: { strength: Record<string, number> } | undefined;
  // Group stages the commissioner set by hand (stage id -> groups): these
  // replace the stage's formation, and their teams are its entrants.
  manualGroups?: Record<string, ManualGroups> | undefined;
  // The commissioner's seeds, best first, in place of the standings'
  // order - and final as soon as they're set (a play-in settled early, a
  // tiebreak the platform saw differently). Teams left out follow in
  // standings order.
  seedOrder?: string[] | undefined;
  // Weeks past finalThroughWeek a team's score is already final in -
  // every starter's game over - so its games settle as soon as both
  // teams are done, not when the week rolls over.
  doneWeeks?: Record<string, number[]> | undefined;
  // Advance group stages from their tables as they stand, before their
  // games are done, and pick wildcards on the points so far - the "if the
  // groups ended today" picture for the stages after. Only once every
  // group is formed.
  provisionalGroups?: boolean | undefined;
}

export interface Standing {
  teamId: string;
  seed: number;
  tier: string | null;
  wins: number;
  losses: number;
  ties: number;
  pointsFor: number;
  pointsAgainst: number;
}

export interface GameResult {
  id: string;
  weeks: number[];
  teamIds: [string | null, string | null];
  // Points with bonuses - null before any week of the game has points.
  points: [number | null, number | null];
  bonus: [number, number];
  // Set once the game is final.
  winnerId: string | null;
  final: boolean;
  // Bracket games: the earlier game each spot is fed by (null for a team
  // that starts here, including off a bye).
  from?: [string | null, string | null];
}

export interface GroupRow {
  teamId: string;
  wins: number;
  losses: number;
  ties: number;
  // Group-stage points, bonuses included.
  points: number;
  // Raw points over the ranking's points tiebreaker span (no bonuses,
  // finished weeks only) - what decides a tied record. Null when the
  // ranking has no points rule.
  tiebreakPoints: number | null;
}

export interface GroupResult {
  headId: string | null;
  teamIds: string[];
  // Ranked - final games only.
  table: GroupRow[];
  games: GameResult[];
}

export interface RoundResult {
  round: number;
  name: string;
  weeks: number[];
  games: GameResult[];
}

export type DraftPhase =
  | { phase: "slots"; drafterId: string; openSlots: number[] }
  | { phase: "picks"; drafterId: string; pickNumber: number; openWeeks: number[] }
  | { phase: "rematches"; pending: { drafterId: string; week: number; options: string[] }[] }
  | { phase: "done" };

export interface StageResult {
  stageId: string;
  // In seed order within the stage. Null until every source is settled.
  entrants: string[] | null;
  // Both null until the stage is settled.
  advancers: string[] | null;
  eliminated: string[] | null;
  // Stage seed per entrant (1-based).
  seeds: Record<string, number>;
  groups?: GroupResult[];
  // Groups set by the commissioner rather than the formation.
  manual?: boolean;
  draft?: DraftPhase;
  rounds?: RoundResult[];
  // Points stages: entrants ranked by stage points so far.
  table?: { teamId: string; points: number }[];
  doubleElim?: DoubleElimResult;
}

export interface DoubleElimWeek {
  week: number;
  winners: GameResult[];
  losers: GameResult[];
  // Teams sitting the week out, by side.
  byes: { winners: string[]; losers: string[] };
}

export interface DoubleElimResult {
  // Each bracket week played or set so far.
  weeks: DoubleElimWeek[];
  // Who's still alive, after the last decided week.
  unbeaten: string[];
  onceBeaten: string[];
  // Set once the Rumble's field is known.
  rumble: {
    week: number;
    // Ranked by points (with bonuses) once any are in, else by seed.
    entries: { teamId: string; points: number | null }[];
    winnerId: string | null;
    final: boolean;
  } | null;
  // Set once a once-beaten team wins the Rumble.
  final: GameResult | null;
}

export interface PlayoffState {
  standings: Standing[];
  regularSeasonFinal: boolean;
  stages: Record<string, StageResult>;
  championId: string | null;
}

interface Ctx {
  format: PlayoffFormat;
  input: SeasonInput;
  standings: Standing[];
  seedOf: Map<string, number>;
  tierOf: Map<string, string>;
  regularSeasonFinal: boolean;
  stages: Record<string, StageResult>;
}

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

function pointsIn(input: SeasonInput, teamId: string, week: number): number | undefined {
  return input.points[teamId]?.[week];
}

// Finished weeks only - a live week's points wait until the team is done,
// in step with the record, which only counts final games.
function rawPoints(input: SeasonInput, teamId: string, fromWeek: number, toWeek: number) {
  let total = 0;
  for (let week = fromWeek; week <= toWeek; week++) {
    if (teamDone(input, teamId, week)) total += pointsIn(input, teamId, week) ?? 0;
  }
  return total;
}

// ---------------------------------------------------------------- ranking

interface RecordBook {
  wins: Map<string, number>;
  losses: Map<string, number>;
  ties: Map<string, number>;
  // Final games, for head-to-head.
  games: { teamIds: [string, string]; winnerId: string | null }[];
}

function winPct(book: RecordBook, teamId: string): number {
  const w = book.wins.get(teamId) ?? 0;
  const l = book.losses.get(teamId) ?? 0;
  const t = book.ties.get(teamId) ?? 0;
  const games = w + l + t;
  return games === 0 ? 0 : (w + t / 2) / games;
}

// Sorts best-first: the first tiebreaker splits the teams into tied
// clusters, and each cluster is ordered by the remaining tiebreakers - so
// head-to-head is only ever counted among the teams actually tied.
function rank(
  teamIds: string[],
  tiebreakers: Tiebreaker[],
  book: RecordBook,
  ctx: Pick<Ctx, "input" | "seedOf">,
): string[] {
  if (teamIds.length <= 1 || tiebreakers.length === 0) {
    return [...teamIds].sort((a, b) => (ctx.seedOf.get(a) ?? 0) - (ctx.seedOf.get(b) ?? 0));
  }
  const [rule, ...rest] = tiebreakers as [Tiebreaker, ...Tiebreaker[]];
  const tied = new Set(teamIds);
  const score = (teamId: string): number => {
    switch (rule.kind) {
      case "winPct":
        return winPct(book, teamId);
      case "pointsFor":
        return rawPoints(ctx.input, teamId, rule.fromWeek, rule.toWeek);
      case "pointsAgainst":
        // Fewer allowed ranks higher.
        return -pointsAgainst(ctx.input, teamId, rule.fromWeek, rule.toWeek);
      case "headToHead": {
        let wins = 0;
        let games = 0;
        for (const game of book.games) {
          if (!game.teamIds.includes(teamId)) continue;
          const other = game.teamIds[0] === teamId ? game.teamIds[1] : game.teamIds[0];
          if (!tied.has(other)) continue;
          games++;
          if (game.winnerId === teamId) wins++;
          else if (game.winnerId === null) wins += 0.5;
        }
        return games === 0 ? 0 : wins / games;
      }
      case "seed":
        return -(ctx.seedOf.get(teamId) ?? 0);
    }
  };
  const scored = teamIds.map((teamId) => ({ teamId, value: score(teamId) }));
  scored.sort((a, b) => b.value - a.value);
  const result: string[] = [];
  for (let i = 0; i < scored.length; ) {
    let j = i + 1;
    while (j < scored.length && Math.abs(scored[j]!.value - scored[i]!.value) < 1e-9) j++;
    const cluster = scored.slice(i, j).map((entry) => entry.teamId);
    result.push(...(cluster.length > 1 ? rank(cluster, rest, book, ctx) : cluster));
    i = j;
  }
  return result;
}

function pointsAgainst(input: SeasonInput, teamId: string, fromWeek: number, toWeek: number) {
  let total = 0;
  for (const game of input.schedule) {
    if (!game.teamIds.includes(teamId)) continue;
    const other = game.teamIds[0] === teamId ? game.teamIds[1] : game.teamIds[0];
    for (const week of game.weeks) {
      if (week < fromWeek || week > toWeek) continue;
      if (teamDone(input, teamId, week) && teamDone(input, other, week)) {
        total += pointsIn(input, other, week) ?? 0;
      }
    }
  }
  return total;
}

function emptyBook(): RecordBook {
  return { wins: new Map(), losses: new Map(), ties: new Map(), games: [] };
}

function record(book: RecordBook, game: GameResult) {
  const [a, b] = game.teamIds;
  if (!game.final || a === null || b === null) return;
  const bump = (map: Map<string, number>, teamId: string) =>
    map.set(teamId, (map.get(teamId) ?? 0) + 1);
  if (game.winnerId === null) {
    bump(book.ties, a);
    bump(book.ties, b);
  } else {
    bump(book.wins, game.winnerId);
    bump(book.losses, game.winnerId === a ? b : a);
  }
  book.games.push({ teamIds: [a, b], winnerId: game.winnerId });
}

// ---------------------------------------------------------------- games

// A game over `weeks` - points summed over the weeks that have them, final
// once every week is final. `tieWinner` decides a final tie (brackets: the
// better seed); without one a tie stands.
// Whether a team's score for a week is final: the week's over, or every
// one of its starters has played.
function teamDone(input: SeasonInput, teamId: string, week: number): boolean {
  return week <= input.finalThroughWeek || (input.doneWeeks?.[teamId]?.includes(week) ?? false);
}

// The last week every one of these teams is final through - past
// finalThroughWeek once they've all finished a week.
function doneThrough(input: SeasonInput, teamIds: readonly string[]): number {
  let week = input.finalThroughWeek;
  while (teamIds.length > 0 && teamIds.every((teamId) => teamDone(input, teamId, week + 1))) {
    week++;
  }
  return week;
}

function playGame(
  input: SeasonInput,
  id: string,
  weeks: number[],
  teamIds: [string | null, string | null],
  bonusPerWeek: [number, number],
  tieWinner?: string | null,
): GameResult {
  const side = (teamId: string | null, bonus: number): number | null => {
    if (teamId === null) return null;
    const played = weeks.filter((week) => pointsIn(input, teamId, week) !== undefined);
    if (played.length === 0) return null;
    return sum(played.map((week) => pointsIn(input, teamId, week)!)) + bonus * played.length;
  };
  const bonus: [number, number] = [bonusPerWeek[0] * weeks.length, bonusPerWeek[1] * weeks.length];
  const points: [number | null, number | null] = [
    side(teamIds[0], bonusPerWeek[0]),
    side(teamIds[1], bonusPerWeek[1]),
  ];
  const final =
    teamIds[0] !== null &&
    teamIds[1] !== null &&
    weeks.every(
      (week) => teamDone(input, teamIds[0]!, week) && teamDone(input, teamIds[1]!, week),
    ) &&
    weeks.every(
      (week) =>
        pointsIn(input, teamIds[0]!, week) !== undefined &&
        pointsIn(input, teamIds[1]!, week) !== undefined,
    );
  let winnerId: string | null = null;
  if (final) {
    const [a, b] = points as [number, number];
    winnerId = a > b ? teamIds[0] : b > a ? teamIds[1] : (tieWinner ?? null);
  }
  return { id, weeks, teamIds, points, bonus, winnerId, final };
}

function bonusFor(
  ctx: Ctx,
  bonus: Bonus | undefined,
  teamId: string | null,
  seed?: number,
  round?: number,
) {
  if (!bonus || teamId === null) return 0;
  let total = 0;
  const tier = ctx.tierOf.get(teamId);
  if (bonus.byTier && tier !== undefined) total += bonus.byTier[tier] ?? 0;
  if (bonus.bySeedRound && seed !== undefined && round !== undefined) {
    total += bonus.bySeedRound[seed]?.[round - 1] ?? 0;
  }
  return total;
}

// ---------------------------------------------------------------- regular season

function regularSeason(format: PlayoffFormat, input: SeasonInput) {
  const end = format.regularSeasonEndWeek;
  const book = emptyBook();
  const games = input.schedule
    .filter((game) => game.weeks.every((week) => week <= end))
    .map((game, i) => playGame(input, `rs${i}`, game.weeks, game.teamIds, [0, 0]));
  for (const game of games) record(book, game);
  // Final through here league-wide - a week counts once every team's done.
  const leagueFinal = doneThrough(input, input.teamIds);
  if (input.medianGame) {
    for (let week = 1; week <= Math.min(end, leagueFinal); week++) {
      const scored = input.teamIds.filter((teamId) => pointsIn(input, teamId, week) !== undefined);
      if (scored.length < 2) continue;
      const sorted = scored.map((teamId) => pointsIn(input, teamId, week)!).sort((a, b) => a - b);
      const mid = Math.floor(sorted.length / 2);
      const median = sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!;
      for (const teamId of scored) {
        const points = pointsIn(input, teamId, week)!;
        const map = points > median ? book.wins : points < median ? book.losses : book.ties;
        map.set(teamId, (map.get(teamId) ?? 0) + 1);
      }
    }
  }
  const finalWeek = Math.min(end, leagueFinal);
  const seedOf = new Map<string, number>();
  const ranked = rank(input.teamIds, format.seeding, book, { input, seedOf });
  const handSet = (input.seedOrder ?? []).filter((teamId) => input.teamIds.includes(teamId));
  const order = handSet.length
    ? [...handSet, ...ranked.filter((teamId) => !handSet.includes(teamId))]
    : ranked;
  order.forEach((teamId, i) => seedOf.set(teamId, i + 1));
  const tierOf = new Map<string, string>();
  for (const tier of format.tiers) {
    for (const teamId of order.slice(tier.firstSeed - 1, tier.lastSeed)) {
      tierOf.set(teamId, tier.name);
    }
  }
  const standings: Standing[] = order.map((teamId, i) => ({
    teamId,
    seed: i + 1,
    tier: tierOf.get(teamId) ?? null,
    wins: book.wins.get(teamId) ?? 0,
    losses: book.losses.get(teamId) ?? 0,
    ties: book.ties.get(teamId) ?? 0,
    pointsFor: rawPoints(input, teamId, 1, finalWeek),
    pointsAgainst: pointsAgainst(input, teamId, 1, finalWeek),
  }));
  const regularSeasonFinal = handSet.length > 0 || leagueFinal >= end;
  return { standings, seedOf, tierOf, regularSeasonFinal };
}

// ---------------------------------------------------------------- sources

// A source's teams, best first - or null while it isn't settled yet.
function resolveSource(ctx: Ctx, source: TeamSource): string[] | null {
  const bySeed = (teamIds: string[]) =>
    [...teamIds].sort((a, b) => (ctx.seedOf.get(a) ?? 0) - (ctx.seedOf.get(b) ?? 0));
  switch (source.from) {
    case "seeds":
      if (!ctx.regularSeasonFinal) return null;
      return ctx.standings
        .filter((row) => row.seed >= source.firstSeed && row.seed <= source.lastSeed)
        .map((row) => row.teamId);
    case "advancers": {
      const stage = ctx.stages[source.stageId];
      const advancers = stage?.advancers ?? null;
      if (!advancers || source.place === undefined) return advancers && bySeed(advancers);
      const placed = (stage?.groups ?? []).flatMap((group) => {
        const row = group.table[source.place! - 1];
        return row && advancers.includes(row.teamId) ? [row.teamId] : [];
      });
      return bySeed(placed);
    }
    case "eliminated": {
      const eliminated = ctx.stages[source.stageId]?.eliminated ?? null;
      return eliminated && bySeed(eliminated);
    }
    case "nonEntrants": {
      const entrants = ctx.stages[source.stageId]?.entrants ?? null;
      if (!entrants) return null;
      return ctx.standings.map((row) => row.teamId).filter((teamId) => !entrants.includes(teamId));
    }
    case "pointsLeaders": {
      if (!ctx.regularSeasonFinal) return null;
      const pool = ctx.standings
        .filter((row) => row.seed >= source.firstSeed && row.seed <= source.lastSeed)
        .map((row) => row.teamId);
      if (doneThrough(ctx.input, pool) < source.toWeek) return null;
      const ranked = rank(
        pool,
        [{ kind: "pointsFor", fromWeek: source.fromWeek, toWeek: source.toWeek }],
        emptyBook(),
        ctx,
      );
      return bySeed(ranked.slice(0, source.count));
    }
    case "wildcards": {
      const pools = source.stageIds.map((id) => ctx.stages[id]?.eliminated ?? null);
      if (pools.some((pool) => pool === null)) return null;
      const pool = pools.flatMap((p) => p!);
      // Provisional groups: the points so far.
      if (!ctx.input.provisionalGroups && doneThrough(ctx.input, pool) < source.toWeek) {
        return null;
      }
      const ranked = rank(
        pool,
        [{ kind: "pointsFor", fromWeek: source.fromWeek, toWeek: source.toWeek }],
        emptyBook(),
        ctx,
      );
      return ranked.slice(0, source.count);
    }
  }
}

function resolveEntrants(ctx: Ctx, sources: TeamSource[], regularSeasonOrder: boolean) {
  const lists = sources.map((source) => resolveSource(ctx, source));
  if (lists.some((list) => list === null)) return null;
  const all = lists.flatMap((list) => list!);
  if (!regularSeasonOrder) return all;
  return [...all].sort((a, b) => (ctx.seedOf.get(a) ?? 0) - (ctx.seedOf.get(b) ?? 0));
}

// ---------------------------------------------------------------- groups

function unsettled(stageId: string, seeds: Record<string, number>): StageResult {
  return { stageId, entrants: null, advancers: null, eliminated: null, seeds };
}

function weakest(options: string[], strength: Record<string, number>): string {
  return options.reduce((best, teamId) =>
    (strength[teamId] ?? 0) < (strength[best] ?? 0) ? teamId : best,
  );
}

// Draft slots in snake (or straight) order for every pick.
function pickOrder(slotOrder: string[], rounds: number, snake: boolean): string[] {
  const order: string[] = [];
  for (let round = 0; round < rounds; round++) {
    const forward = !snake || round % 2 === 0;
    order.push(...(forward ? slotOrder : [...slotOrder].reverse()));
  }
  return order;
}

interface FormedGroup {
  headId: string | null;
  teamIds: string[];
  // Week -> the week's pairs.
  pairs: Map<number, [string, string][]>;
}

function matchupDraftGroups(
  ctx: Ctx,
  formation: MatchupDraftFormation,
  entrants: string[],
): { groups: FormedGroup[]; draft: DraftPhase } {
  const drafters = entrants.filter((teamId) => ctx.tierOf.get(teamId) === formation.drafterTier);
  const pool = entrants.filter((teamId) => !drafters.includes(teamId));
  const strength = ctx.input.autoPick?.strength;
  const draft = ctx.input.draft;

  // Slots, chosen in seed order.
  const slotByDrafter = new Map(
    draft.slots.filter((s) => drafters.includes(s.drafterId)).map((s) => [s.drafterId, s.slot]),
  );
  for (const drafterId of drafters) {
    if (slotByDrafter.has(drafterId)) continue;
    const taken = new Set(slotByDrafter.values());
    const open = drafters.map((_, i) => i + 1).filter((slot) => !taken.has(slot));
    if (!strength) {
      return {
        groups: drafters.map((headId) => ({ headId, teamIds: [headId], pairs: new Map() })),
        draft: { phase: "slots", drafterId, openSlots: open },
      };
    }
    slotByDrafter.set(drafterId, open[0]!);
  }
  const slotOrder = [...drafters].sort(
    (a, b) => (slotByDrafter.get(a) ?? 0) - (slotByDrafter.get(b) ?? 0),
  );

  // Picks, snaking through the slots.
  const order = pickOrder(slotOrder, formation.draftWeeks.length, formation.snake);
  const picks = [...draft.picks];
  let draftPhase: DraftPhase | null = null;
  for (let i = picks.length; i < order.length; i++) {
    const drafterId = order[i]!;
    const usedWeeks = new Set(picks.filter((p) => p.drafterId === drafterId).map((p) => p.week));
    const openWeeks = formation.draftWeeks.filter((week) => !usedWeeks.has(week));
    if (!strength) {
      draftPhase = { phase: "picks", drafterId, pickNumber: i + 1, openWeeks };
      break;
    }
    const taken = new Set(picks.map((p) => p.opponentId));
    const opponentId = weakest(
      pool.filter((teamId) => !taken.has(teamId)),
      strength,
    );
    picks.push({ drafterId, opponentId, week: openWeeks[0]! });
  }

  const groups: FormedGroup[] = slotOrder.map((headId) => {
    const own = picks.filter((p) => p.drafterId === headId);
    const pairs = new Map<number, [string, string][]>();
    const members = [headId, ...own.map((p) => p.opponentId)];
    // Once the group is full, the head's opponent each week leaves the
    // other two to play each other.
    for (const pick of own) {
      const rest = members.filter((teamId) => teamId !== headId && teamId !== pick.opponentId);
      const weekPairs: [string, string][] = [[headId, pick.opponentId]];
      if (members.length === 4) weekPairs.push([rest[0]!, rest[1]!]);
      pairs.set(pick.week, weekPairs);
    }
    return { headId, teamIds: members, pairs };
  });

  if (draftPhase) return { groups, draft: draftPhase };

  // Rematches - each drafter's choice is independent, so all are open at
  // once.
  const pending: { drafterId: string; week: number; options: string[] }[] = [];
  for (const group of groups) {
    const headId = group.headId!;
    for (const week of formation.rematchWeeks) {
      const options = group.teamIds.filter((teamId) => teamId !== headId);
      let choice = ctx.input.draft.rematches.find(
        (r) => r.drafterId === headId && r.week === week,
      )?.opponentId;
      if (choice === undefined && strength) choice = weakest(options, strength);
      if (choice === undefined) {
        pending.push({ drafterId: headId, week, options });
        continue;
      }
      const rest = options.filter((teamId) => teamId !== choice);
      const weekPairs: [string, string][] = [[headId, choice]];
      if (rest.length === 2) weekPairs.push([rest[0]!, rest[1]!]);
      group.pairs.set(week, weekPairs);
    }
  }
  return {
    groups,
    draft: pending.length > 0 ? { phase: "rematches", pending } : { phase: "done" },
  };
}

// Serpentine groups (see serpentine.ts), each headed by its top seed.
function serpentineGroups(stage: GroupStage, entrants: string[]): FormedGroup[] {
  return serpentineSchedule(stage.groupCount, entrants, stage.weeks).map((group) => ({
    headId: group.teamIds[0] ?? null,
    teamIds: group.teamIds,
    pairs: group.pairs,
  }));
}

// The commissioner's groups as formed groups. A simulation fills any week
// still to be set with the group's serpentine pairs (its teams in seed
// order), so the stage can finish.
function manualFormedGroups(ctx: Ctx, stage: GroupStage, manual: ManualGroups): FormedGroup[] {
  return manual.groups.map((group) => {
    const pairs = new Map<number, [string, string][]>();
    for (const { week, teamIds } of group.pairs) {
      pairs.set(week, [...(pairs.get(week) ?? []), teamIds]);
    }
    if (ctx.input.autoPick && stage.weeks.some((week) => !pairs.has(week))) {
      const bySeed = [...group.teamIds].sort(
        (a, b) => (ctx.seedOf.get(a) ?? 0) - (ctx.seedOf.get(b) ?? 0),
      );
      const filled = serpentineSchedule(1, bySeed, stage.weeks)[0]!.pairs;
      for (const week of stage.weeks) {
        if (!pairs.has(week)) pairs.set(week, filled.get(week) ?? []);
      }
    }
    return { headId: group.teamIds[0] ?? null, teamIds: group.teamIds, pairs };
  });
}

function evaluateGroups(ctx: Ctx, stage: GroupStage): StageResult {
  const manual = ctx.input.manualGroups?.[stage.id];
  const entrants = manual
    ? manual.groups
        .flatMap((group) => group.teamIds)
        .sort((a, b) => (ctx.seedOf.get(a) ?? 0) - (ctx.seedOf.get(b) ?? 0))
    : resolveEntrants(ctx, stage.entrants, true);
  const seeds = Object.fromEntries((entrants ?? []).map((teamId, i) => [teamId, i + 1]));
  if (!entrants) return unsettled(stage.id, seeds);

  const formed = manual
    ? { groups: manualFormedGroups(ctx, stage, manual), draft: undefined }
    : stage.formation.kind === "matchupDraft"
      ? matchupDraftGroups(ctx, stage.formation, entrants)
      : { groups: serpentineGroups(stage, entrants), draft: undefined };

  const formedFully = formed.draft === undefined || formed.draft.phase === "done";
  let settled = formedFully;
  // Hand-set groups aren't done while a week is still to be set.
  if (manual) {
    settled = formed.groups.every(
      (group) =>
        group.teamIds.length < 2 ||
        stage.weeks.every((week) => (group.pairs.get(week)?.length ?? 0) > 0),
    );
  }
  const groups: GroupResult[] = formed.groups.map((group, g) => {
    const book = emptyBook();
    const games: GameResult[] = [];
    for (const week of stage.weeks) {
      for (const [a, b] of group.pairs.get(week) ?? []) {
        const id = `${stage.id}g${g}w${week}${games.length}`;
        const bonus: [number, number] = [
          bonusFor(ctx, stage.bonus, a),
          bonusFor(ctx, stage.bonus, b),
        ];
        const game = playGame(ctx.input, id, [week], [a, b], bonus);
        games.push(game);
        record(book, game);
      }
    }
    if (games.some((game) => !game.final)) settled = false;
    const order = rank(group.teamIds, stage.ranking, book, ctx);
    const pointsRule = stage.ranking.find((rule) => rule.kind === "pointsFor");
    const table = order.map((teamId) => ({
      teamId,
      wins: book.wins.get(teamId) ?? 0,
      losses: book.losses.get(teamId) ?? 0,
      ties: book.ties.get(teamId) ?? 0,
      points: sum(
        games.flatMap((game) =>
          game.teamIds.flatMap((id, side) =>
            id === teamId && game.final ? [game.points[side] ?? 0] : [],
          ),
        ),
      ),
      tiebreakPoints:
        pointsRule?.kind === "pointsFor"
          ? rawPoints(ctx.input, teamId, pointsRule.fromWeek, pointsRule.toWeek)
          : null,
    }));
    return { headId: group.headId, teamIds: group.teamIds, table, games };
  });

  const advancers =
    settled || (ctx.input.provisionalGroups && formedFully)
      ? groups.flatMap((group) =>
          group.table.slice(0, stage.advancePerGroup).map((row) => row.teamId),
        )
      : null;
  return {
    stageId: stage.id,
    entrants,
    advancers,
    eliminated: advancers && entrants.filter((teamId) => !advancers.includes(teamId)),
    seeds,
    groups,
    ...(manual ? { manual: true } : {}),
    ...(formed.draft ? { draft: formed.draft } : {}),
  };
}

// ---------------------------------------------------------------- brackets

export function roundName(round: number, roundCount: number): string {
  const fromEnd = roundCount - round;
  if (fromEnd === 0) return "Final";
  if (fromEnd === 1) return "Semifinals";
  if (fromEnd === 2) return "Quarterfinals";
  return `Round ${round}`;
}

// Bracket slot order for a power-of-two bracket - 1 v 8, 4 v 5, 3 v 6,
// 2 v 7 for eight: the top seeds can only meet in the final, the 2 seed at
// the far end from the 1. Built by halves (each round's slots flip in every
// other pair, so the next-best seed lands at the bottom), then each game
// lists its better seed first.
export function seedSlotOrder(size: number): number[] {
  let order = [1];
  while (order.length < size) {
    const next = order.length * 2 + 1;
    order = order.flatMap((seed, i) => (i % 2 === 0 ? [seed, next - seed] : [next - seed, seed]));
  }
  for (let i = 0; i + 1 < order.length; i += 2) {
    if (order[i]! > order[i + 1]!) [order[i], order[i + 1]] = [order[i + 1]!, order[i]!];
  }
  return order;
}

function evaluateBracket(ctx: Ctx, stage: BracketStage): StageResult {
  const roundCount = stage.roundWeeks.length;
  const size = 2 ** roundCount;
  const entrants = resolveEntrants(ctx, stage.entrants, stage.seeding === "regularSeason");
  const seeds = Object.fromEntries((entrants ?? []).map((teamId, i) => [teamId, i + 1]));
  const seedOf = (teamId: string | null) =>
    teamId === null ? Infinity : (seeds[teamId] ?? Infinity);

  // Each slot is a team, a TBD (null), or empty (a bye).
  // `from` is the game that filled the slot.
  type Slot = { teamId: string | null; bye: boolean; from: string | null };
  let slots: Slot[] = seedSlotOrder(size).map((seed) =>
    entrants
      ? { teamId: entrants[seed - 1] ?? null, bye: seed > entrants.length, from: null }
      : { teamId: null, bye: false, from: null },
  );
  const rounds: RoundResult[] = [];
  let settled = entrants !== null;

  for (let round = 1; round <= roundCount; round++) {
    const weeks = stage.roundWeeks[round - 1] ?? [];
    if (stage.reseed && slots.every((slot) => slot.bye || slot.teamId !== null)) {
      const alive = slots
        .filter((slot) => !slot.bye)
        .sort((a, b) => seedOf(a.teamId) - seedOf(b.teamId));
      const reordered = seedSlotOrder(slots.length).map(
        (seed) => alive[seed - 1] ?? { teamId: null, bye: true, from: null },
      );
      slots = reordered;
    }
    const games: GameResult[] = [];
    const next: Slot[] = [];
    for (let i = 0; i < slots.length; i += 2) {
      const a = slots[i]!;
      const b = slots[i + 1]!;
      if (a.bye || b.bye) {
        next.push(a.bye ? b : a);
        continue;
      }
      const better = seedOf(a.teamId) <= seedOf(b.teamId) ? a.teamId : b.teamId;
      const bonus: [number, number] = [
        bonusFor(ctx, stage.bonus, a.teamId, a.teamId ? seeds[a.teamId] : undefined, round),
        bonusFor(ctx, stage.bonus, b.teamId, b.teamId ? seeds[b.teamId] : undefined, round),
      ];
      // A tie goes to the better seed - so in a toilet bowl, the worse seed
      // moves on.
      const game = playGame(
        ctx.input,
        `${stage.id}r${round}g${games.length + 1}`,
        weeks,
        [a.teamId, b.teamId],
        bonus,
        better,
      );
      game.from = [a.from, b.from];
      games.push(game);
      if (!game.final) {
        settled = false;
        next.push({ teamId: null, bye: false, from: game.id });
        continue;
      }
      const winnerId = game.winnerId!;
      const loserId = winnerId === a.teamId ? b.teamId! : a.teamId!;
      next.push({ teamId: stage.loserAdvances ? loserId : winnerId, bye: false, from: game.id });
    }
    rounds.push({ round, name: roundName(round, roundCount), weeks, games });
    slots = next;
  }

  const championId = settled ? (slots[0]?.teamId ?? null) : null;
  return {
    stageId: stage.id,
    entrants,
    advancers: championId ? [championId] : null,
    eliminated: championId && entrants ? entrants.filter((teamId) => teamId !== championId) : null,
    seeds,
    rounds,
  };
}

// ---------------------------------------------------------------- double elimination

// Best seed vs worst among `teams`; in an odd field the best seed sits out.
function pairBestWorst(teams: string[], seedOf: (teamId: string) => number) {
  const sorted = [...teams].sort((a, b) => seedOf(a) - seedOf(b));
  const byes = sorted.length % 2 === 1 ? [sorted.shift()!] : [];
  const pairs: [string, string][] = [];
  while (sorted.length >= 2) pairs.push([sorted.shift()!, sorted.pop()!]);
  return { pairs: inBracketOrder(pairs), byes };
}

// A seeded bracket's slots paired off in order: two teams play, one alone
// (or the last one standing) has a bye.
function slotPairs(slots: (string | null)[]) {
  if (slots.length === 1) return { pairs: [], byes: slots.filter((id) => id !== null) };
  const pairs: [string, string][] = [];
  const byes: string[] = [];
  for (let i = 0; i + 1 < slots.length; i += 2) {
    const a = slots[i] ?? null;
    const b = slots[i + 1] ?? null;
    if (a !== null && b !== null) pairs.push([a, b]);
    else if (a !== null || b !== null) byes.push((a ?? b)!);
  }
  return { pairs, byes };
}

// Games listed best first (1 v 8, 2 v 7, 3 v 6, 4 v 5) put in a bracket's
// order (1 v 8, 4 v 5, 3 v 6, 2 v 7) - where chalk winners would meet next
// week sit side by side, the 2 seed at the far end from the 1.
export function inBracketOrder<T>(bestFirst: T[]): T[] {
  const count = bestFirst.length;
  if (count < 3) return bestFirst;
  const slots = seedSlotOrder(2 ** Math.ceil(Math.log2(count * 2)));
  // Each game's place: where its better seed (its rank in the list) sits.
  const place = (rank: number) => slots.indexOf(rank);
  return bestFirst
    .map((game, i) => ({ game, at: place(i + 1) }))
    .sort((a, b) => a.at - b.at)
    .map(({ game }) => game);
}

function evaluateDoubleElim(ctx: Ctx, stage: DoubleElimStage): StageResult {
  const entrants = resolveEntrants(ctx, stage.entrants, true);
  const seeds = Object.fromEntries((entrants ?? []).map((teamId, i) => [teamId, i + 1]));
  if (!entrants) return unsettled(stage.id, seeds);
  const seedOf = (teamId: string) => seeds[teamId] ?? Infinity;
  const better = (a: string, b: string) => (seedOf(a) <= seedOf(b) ? a : b);
  const bonus = (teamId: string) => bonusFor(ctx, stage.bonus, teamId, seedOf(teamId), 1);

  let unbeaten = [...entrants];
  let onceBeaten: string[] = [];
  // Not reseeded: the unbeaten side's bracket slots (null = a bye).
  let slots: (string | null)[] = seedSlotOrder(2 ** Math.ceil(Math.log2(entrants.length))).map(
    (seed) => entrants[seed - 1] ?? null,
  );
  const weeks: DoubleElimWeek[] = [];
  // Every week so far decided - later weeks' pairings depend on it.
  let decided = true;

  for (const week of stage.weeks) {
    const side = (field: { pairs: [string, string][]; byes: string[] }, tag: string) => {
      const { pairs, byes } = field;
      const games = pairs.map(([a, b], i) =>
        playGame(ctx.input, `${stage.id}${tag}w${week}g${i + 1}`, [week], [a, b], [
          bonus(a),
          bonus(b),
        ], better(a, b)),
      );
      return { games, byes };
    };
    const winners = side(
      stage.reseed ? pairBestWorst(unbeaten, seedOf) : slotPairs(slots),
      "W",
    );
    const losers = side(pairBestWorst(onceBeaten, seedOf), "L");
    weeks.push({
      week,
      winners: winners.games,
      losers: losers.games,
      byes: { winners: winners.byes, losers: losers.byes },
    });
    if ([...winners.games, ...losers.games].some((game) => !game.final)) {
      decided = false;
      break;
    }
    const loserOf = (game: GameResult) =>
      game.winnerId === game.teamIds[0] ? game.teamIds[1]! : game.teamIds[0]!;
    const dropped = winners.games.map(loserOf);
    if (stage.reseed) {
      unbeaten = [...winners.byes, ...winners.games.map((game) => game.winnerId!)];
    } else if (slots.length > 1) {
      // Each pair of slots is a game or a bye; its team keeps the spot.
      slots = Array.from({ length: slots.length / 2 }, (_, p) => {
        const a = slots[2 * p] ?? null;
        const b = slots[2 * p + 1] ?? null;
        if (a === null || b === null) return a ?? b;
        return winners.games.find((game) => game.teamIds.includes(a))?.winnerId ?? null;
      });
      unbeaten = slots.filter((teamId): teamId is string => teamId !== null);
    }
    onceBeaten = [...losers.byes, ...losers.games.map((game) => game.winnerId!), ...dropped];
  }

  let rumble: DoubleElimResult["rumble"] = null;
  let final: GameResult | null = null;
  let championId: string | null = null;
  if (decided) {
    const field = [...unbeaten, ...onceBeaten];
    const week = stage.rumbleWeek;
    const pointsOf = (teamId: string) => {
      const points = pointsIn(ctx.input, teamId, week);
      return points === undefined ? null : points + bonus(teamId);
    };
    const entries = field
      .map((teamId) => ({ teamId, points: pointsOf(teamId) }))
      .sort(
        (a, b) => (b.points ?? -1) - (a.points ?? -1) || seedOf(a.teamId) - seedOf(b.teamId),
      );
    const rumbleFinal = entries.every(
      (entry) => entry.points !== null && teamDone(ctx.input, entry.teamId, week),
    );
    const winnerId = rumbleFinal ? (entries[0]?.teamId ?? null) : null;
    rumble = { week, entries, winnerId, final: rumbleFinal };
    if (winnerId !== null) {
      if (unbeaten.includes(winnerId)) {
        championId = winnerId;
      } else {
        const unbeatenBest = [...unbeaten].sort((a, b) => seedOf(a) - seedOf(b))[0] ?? null;
        if (unbeatenBest !== null) {
          final = playGame(
            ctx.input,
            `${stage.id}final`,
            [stage.finalWeek],
            [unbeatenBest, winnerId],
            [bonus(unbeatenBest), bonus(winnerId)],
            better(unbeatenBest, winnerId),
          );
          championId = final.winnerId;
        } else {
          championId = winnerId;
        }
      }
    }
  }

  return {
    stageId: stage.id,
    entrants,
    advancers: championId ? [championId] : null,
    eliminated: championId ? entrants.filter((teamId) => teamId !== championId) : null,
    seeds,
    doubleElim: { weeks, unbeaten, onceBeaten, rumble, final },
  };
}


// The grand-final double elimination (see doubleElim.ts): a seeded winners
// bracket, the losers bracket a week behind it, then the two champions -
// the winners' with finalBonus and the tiebreak.
function evaluateGrandFinalDoubleElim(ctx: Ctx, stage: DoubleElimStage): StageResult {
  const entrants = resolveEntrants(ctx, stage.entrants, true);
  const seeds = Object.fromEntries((entrants ?? []).map((teamId, i) => [teamId, i + 1]));
  if (!entrants || !isPowerOfTwo(entrants.length)) return unsettled(stage.id, seeds);
  const seedOf = (teamId: string) => seeds[teamId] ?? Infinity;
  const better = (a: string, b: string) => (seedOf(a) <= seedOf(b) ? a : b);
  const bonus = (teamId: string) => bonusFor(ctx, stage.bonus, teamId, seedOf(teamId), 1);
  const loserOf = (game: GameResult) =>
    game.winnerId === game.teamIds[0] ? game.teamIds[1]! : game.teamIds[0]!;
  const play = (id: string, week: number, a: string, b: string) =>
    playGame(ctx.input, id, [week], [a, b], [bonus(a), bonus(b)], better(a, b));

  const size = entrants.length;
  const winnersRounds = bracketRoundCount(size);
  const rounds = losersRounds(size);
  // Bracket order, so the top seeds can only meet late.
  let winners = seedSlotOrder(size).map((seed) => entrants[seed - 1]!);
  let losers: string[] = [];
  // Winners round -> its losers, in game order.
  const drops = new Map<number, string[]>();
  const weeks: DoubleElimWeek[] = [];
  let decided = true;

  for (const [i, week] of stage.weeks.entries()) {
    const winnersGames: GameResult[] = [];
    if (i < winnersRounds) {
      // Reseeded: the survivors re-pair best seed vs worst, in bracket order.
      if (stage.reseed && i > 0) {
        const bySeed = [...winners].sort((a, b) => seedOf(a) - seedOf(b));
        winners = seedSlotOrder(bySeed.length).map((seed) => bySeed[seed - 1]!);
      }
      for (let g = 0; g < winners.length; g += 2) {
        const id = `${stage.id}Ww${week}g${g / 2 + 1}`;
        winnersGames.push(play(id, week, winners[g]!, winners[g + 1]!));
      }
    }
    const losersGames: GameResult[] = [];
    const round = i > 0 ? rounds[i - 1] : undefined;
    if (round?.kind === "minor") {
      const field = i === 1 ? (drops.get(1) ?? []) : losers;
      for (let g = 0; g + 1 < field.length; g += 2) {
        losersGames.push(play(`${stage.id}Lw${week}g${g / 2 + 1}`, week, field[g]!, field[g + 1]!));
      }
    } else if (round?.kind === "major") {
      // Crossed, so a dropped team doesn't meet who it just beat's side.
      const dropped = [...(drops.get(round.winnersRound) ?? [])].reverse();
      losers.forEach((teamId, g) => {
        const other = dropped[g];
        if (other) losersGames.push(play(`${stage.id}Lw${week}g${g + 1}`, week, teamId, other));
      });
    }
    weeks.push({
      week,
      winners: winnersGames,
      losers: losersGames,
      byes: { winners: [], losers: [] },
    });
    if ([...winnersGames, ...losersGames].some((game) => !game.final)) {
      decided = false;
      break;
    }
    if (winnersGames.length) {
      drops.set(i + 1, winnersGames.map(loserOf));
      winners = winnersGames.map((game) => game.winnerId!);
    }
    if (losersGames.length) losers = losersGames.map((game) => game.winnerId!);
  }

  let final: GameResult | null = null;
  let championId: string | null = null;
  const winnersChamp = winners.length === 1 ? winners[0]! : null;
  const losersChamp = losers.length === 1 ? losers[0]! : null;
  if (decided && winnersChamp && losersChamp) {
    final = playGame(
      ctx.input,
      `${stage.id}final`,
      [stage.finalWeek],
      [winnersChamp, losersChamp],
      [bonus(winnersChamp) + (stage.finalBonus ?? 0), bonus(losersChamp)],
      winnersChamp,
    );
    championId = final.final ? final.winnerId : null;
  }

  return {
    stageId: stage.id,
    entrants,
    advancers: championId ? [championId] : null,
    eliminated: championId ? entrants.filter((teamId) => teamId !== championId) : null,
    seeds,
    doubleElim: { weeks, unbeaten: winners, onceBeaten: losers, rumble: null, final },
  };
}
// ---------------------------------------------------------------- points

function evaluatePoints(ctx: Ctx, stage: PointsStage): StageResult {
  const entrants = resolveEntrants(ctx, stage.entrants, true);
  const seeds = Object.fromEntries((entrants ?? []).map((teamId, i) => [teamId, i + 1]));
  if (!entrants) return unsettled(stage.id, seeds);
  const table = entrants
    .map((teamId) => ({
      teamId,
      points: sum(
        stage.weeks.map((week) => {
          const points = pointsIn(ctx.input, teamId, week);
          if (points === undefined) return 0;
          return points + bonusFor(ctx, stage.bonus, teamId, seeds[teamId], 1);
        }),
      ),
    }))
    .sort((a, b) => b.points - a.points || seeds[a.teamId]! - seeds[b.teamId]!);
  const settled = doneThrough(ctx.input, entrants) >= Math.max(...stage.weeks);
  const advancers = settled ? table.slice(0, stage.advance).map((row) => row.teamId) : null;
  return {
    stageId: stage.id,
    entrants,
    advancers,
    eliminated: advancers && entrants.filter((teamId) => !advancers.includes(teamId)),
    seeds,
    table,
  };
}

// ---------------------------------------------------------------- entry

export function evaluate(format: PlayoffFormat, input: SeasonInput): PlayoffState {
  const { standings, seedOf, tierOf, regularSeasonFinal } = regularSeason(format, input);
  const ctx: Ctx = { format, input, standings, seedOf, tierOf, regularSeasonFinal, stages: {} };
  for (const stage of format.stages) ctx.stages[stage.id] = evaluateStage(ctx, stage);
  const championId = ctx.stages[format.championshipStageId]?.advancers?.[0] ?? null;
  return { standings, regularSeasonFinal, stages: ctx.stages, championId };
}

function evaluateStage(ctx: Ctx, stage: Stage): StageResult {
  switch (stage.kind) {
    case "groups":
      return evaluateGroups(ctx, stage);
    case "bracket":
      return evaluateBracket(ctx, stage);
    case "points":
      return evaluatePoints(ctx, stage);
    case "doubleElim":
      return stage.ending === "grandFinal"
        ? evaluateGrandFinalDoubleElim(ctx, stage)
        : evaluateDoubleElim(ctx, stage);
  }
}
