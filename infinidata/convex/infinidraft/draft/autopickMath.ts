import type { POSITIONS } from "../../positions";
import {
  assignPicksToSlots,
  assignSlotForPick,
  expandRosterSlots,
  type RosterSlotCounts,
  type SlotDescriptor,
} from "../../lib/rosterSlots";

// Story 459: what autopick drafts for a team whose pick clock ran out.
// Pure, so every rule is testable without a database (autopick.ts loads
// the inputs and records the pick).
//
// Drew's brief: never make a bad pick on purpose, but never be smart enough
// that autopicking every time becomes the best strategy. So autopick drafts
// the way an average manager would:
//
// 1. The team's own queue first (for now the host's ordered target list -
//    see autopick.ts), if a queued player fits an open roster spot.
// 2. Starter shortage check: if a starting slot the team still has to fill
//    is about to run dry before its next turn, take the best player at that
//    position now (the 18-team superflex case, where QBs run out long
//    before the rankings say).
// 3. Superflex and 2-QB leagues (story 561; Drew: most teams want at least
//    three quality QBs, since they're so hard to replace): a team's
//    superflex spot waits for its second QB while NFL starters are left
//    (after that, only for a backup within a round of the best player),
//    and once its lineup is full it takes a third starting QB if one is
//    ranked within a round of the best player left. No team takes a third
//    starting QB while that would leave another team without its second.
// 4. Otherwise the best available player by consensus rank (ADP, or ESPN's
//    superflex ranks in superflex and 2-QB leagues) - never InfiniValue,
//    projections or Jev. Starting spots before bench, capped backups, and
//    K/DST only at the very end.
//
// No tiers, bye weeks, draft-flow reads or randomness: those are the edges
// a real drafter has over autopick.

export type Position = (typeof POSITIONS)[number];

export interface AutopickRosterPick {
  position: Position;
  planSlotKey?: string;
}

export interface AutopickLeague {
  rosterSlots: RosterSlotCounts;
  flexPositions: readonly Position[];
  superflexPositions: readonly Position[];
  teamCount: number;
}

export interface AutopickInput {
  league: AutopickLeague;
  // Every player in the consensus ranking, best first, drafted ones
  // included (they still count toward "the top 32 RBs").
  ranked: ReadonlyArray<{ fpid: number; position: Position }>;
  drafted: ReadonlySet<number>;
  // Can't play (Out or IR): never auto-drafted, queue included, and not
  // counted as a starter left.
  unavailable: ReadonlySet<number>;
  // This team's avoid tags: never auto-drafted from the ranking, but still
  // on the board for everyone else, so they count as starters left.
  avoid: ReadonlySet<number>;
  // This team's picks so far (keepers included).
  teamPicks: readonly AutopickRosterPick[];
  // This team's own ordered queue, best first.
  queue: readonly number[];
  // Picks this team has left in the draft, this one included. Usually its
  // open roster spots, but traded picks can make it fewer or more.
  picksLeft: number;
  positionByFpid: ReadonlyMap<number, Position>;
  // Picks other teams make before this team picks again.
  picksBeforeNextTurn: number;
  // The other teams that pick before this team's next turn, by their
  // picks so far.
  teamsBeforeNextTurn: ReadonlyArray<readonly AutopickRosterPick[]>;
  // NFL depth-chart starting QBs (QB1s). null when depth charts aren't
  // loaded - then the top 32 QBs by rank stand in.
  qbStarters: ReadonlySet<number> | null;
  // Every other team's picks so far, whoever picks next (story 561: a
  // team's third QB can't cost another team its second).
  otherTeams: ReadonlyArray<readonly AutopickRosterPick[]>;
}

export type AutopickReason = "queue" | "shortage" | "thirdQb" | "rank" | "fallback";

export interface AutopickChoice {
  fpid: number;
  reason: AutopickReason;
}

const NFL_TEAMS = 32;
// Starters across the NFL at each position the shortage check covers: one
// QB, RB and TE per team and two WRs. Story 528: counting the league's own
// starting slots instead (teams x slots) made supply equal demand, so a
// position always looked one away from running out - every team took a TE
// in round 1, each reach setting off the next team's. The check stays
// quiet only while the pool beats demand by at least one player per team,
// so for RB, WR and TE the pool is the larger of the NFL's starters and one
// more than the league's slots per team (see starterDepth).
const NFL_STARTERS: Partial<Record<Position, number>> = {
  QB: NFL_TEAMS,
  RB: NFL_TEAMS,
  WR: 2 * NFL_TEAMS,
  TE: NFL_TEAMS,
};
// The most of a position autopick will roster when it has a choice.
// K and DST are capped at their starting slots (no backup kicker).
const BACKUP_CAPS: Partial<Record<Position, number>> = { QB: 3, TE: 3 };
const SUPERFLEX_QB_CAP = 4;
// K and DST wait for the team's last two picks (or more, if it has more
// K/DST slots than that left to fill).
const KDST_LAST_PICKS = 2;
// "Too few left": take a starter now if, after the teams ahead take one
// each, this many or fewer would remain.
const SHORTAGE_THRESHOLD = 1;

const isKdst = (position: Position) => position === "K" || position === "DST";
const isBench = (slot: SlotDescriptor) => slot.label.startsWith("BN");

// Superflex (a superflex slot QBs can fill) or a 2-QB league: QBs go far
// earlier, so the rankings and caps change.
export function isSuperflexLeague(league: {
  rosterSlots: RosterSlotCounts;
  superflexPositions: readonly Position[];
}): boolean {
  return (
    league.rosterSlots.QB >= 2 ||
    (league.rosterSlots.SUPERFLEX > 0 && league.superflexPositions.includes("QB"))
  );
}

function positionCap(position: Position, league: AutopickLeague): number {
  if (position === "K") return league.rosterSlots.K;
  if (position === "DST") return league.rosterSlots.DST;
  if (position === "QB" && isSuperflexLeague(league)) return SUPERFLEX_QB_CAP;
  return BACKUP_CAPS[position] ?? Infinity;
}

interface RosterState {
  slots: SlotDescriptor[];
  filled: Set<string>;
  openStarters: SlotDescriptor[];
  // Open starting slots other than K/DST.
  openCoreStarters: number;
  openKdst: number;
  spotsLeft: number;
  countByPosition: Map<Position, number>;
}

function rosterState(
  picks: readonly AutopickRosterPick[],
  league: AutopickLeague,
  picksLeft = Infinity,
): RosterState {
  const slots = expandRosterSlots(league.rosterSlots);
  const filled = new Set(
    assignPicksToSlots(
      picks,
      league.rosterSlots,
      league.flexPositions,
      league.superflexPositions,
    ).keys(),
  );
  const openStarters = slots.filter((s) => !filled.has(s.key) && !isBench(s));
  const countByPosition = new Map<Position, number>();
  for (const pick of picks) {
    countByPosition.set(pick.position, (countByPosition.get(pick.position) ?? 0) + 1);
  }
  const openKdst = openStarters.filter(
    (s) => s.position !== null && isKdst(s.position),
  ).length;
  return {
    slots,
    filled,
    openStarters,
    openCoreStarters: openStarters.length - openKdst,
    openKdst,
    // Whichever runs out first: roster spots or the team's picks.
    spotsLeft: Math.min(Math.max(slots.length - picks.length, 0), picksLeft),
    countByPosition,
  };
}

// The slot this player would take on this roster, or undefined if none.
function slotFor(position: Position, roster: RosterState, league: AutopickLeague) {
  const key = assignSlotForPick(
    position,
    league.rosterSlots,
    roster.filled,
    league.flexPositions,
    league.superflexPositions,
  );
  return key === undefined ? undefined : roster.slots.find((s) => s.key === key);
}

// No spare spots left: every remaining pick has to fill a starting slot.
function mustFillStarter(roster: RosterState): boolean {
  return roster.spotsLeft <= roster.openStarters.length;
}

// Roster sense for a ranking pick: fits an open spot, stays under its cap,
// fills a starting slot while any non-K/DST starter is open (and whenever
// no spare spot is left), and leaves K/DST to the last picks.
function fitsRanked(
  position: Position,
  roster: RosterState,
  league: AutopickLeague,
  holdSuperflex = false,
): boolean {
  const slot = slotFor(position, roster, league);
  if (!slot) return false;
  if (holdSuperflex && position !== "QB" && slot.label.startsWith("SFLEX")) return false;
  if ((roster.countByPosition.get(position) ?? 0) >= positionCap(position, league)) {
    return false;
  }
  if (isKdst(position)) {
    const window = Math.max(KDST_LAST_PICKS, roster.openKdst);
    if (roster.spotsLeft > window) return false;
  }
  if ((roster.openCoreStarters > 0 || mustFillStarter(roster)) && isBench(slot)) {
    return false;
  }
  return true;
}

// The positions the team's open starting slots need, for the shortage
// check. A superflex slot needs a QB; FLEX, K and DST never run short
// enough to matter (any of three positions fill a FLEX, and there are 32
// of each K and DST).
function shortagePositions(roster: RosterState, league: AutopickLeague): Position[] {
  const positions = new Set<Position>();
  for (const slot of roster.openStarters) {
    if (slot.position !== null) {
      if (!isKdst(slot.position)) positions.add(slot.position);
    } else if (slot.label.startsWith("SFLEX") && league.superflexPositions.includes("QB")) {
      positions.add("QB");
    }
  }
  return [...positions];
}

// Whether a team with these picks still has an empty starting slot that a
// player at `position` could fill: its own slot, or a superflex slot for a
// QB.
function needsStarter(
  picks: readonly AutopickRosterPick[],
  position: Position,
  league: AutopickLeague,
): boolean {
  const roster = rosterState(picks, league);
  return roster.openStarters.some(
    (slot) =>
      slot.position === position ||
      (position === "QB" &&
        slot.label.startsWith("SFLEX") &&
        league.superflexPositions.includes("QB")),
  );
}

// How many players at a position count as starters. QB: the NFL's 32
// (superflex leagues want the QB run to show). RB, WR and TE: the NFL's
// starters, or one more than the league's slots per team when that's more
// (an 18-team league with 2 RB slots starts 36 RBs - a pool of 32 would
// look short all draft and set off the same chain of reaches).
function starterDepth(position: Position, league: AutopickLeague): number {
  const nfl = NFL_STARTERS[position] ?? NFL_TEAMS;
  if (position === "QB") return nfl;
  return Math.max(nfl, league.teamCount * (league.rosterSlots[position] + 1));
}

// Starter-level players still on the board at a position, best first.
// QB: the depth-chart starters when depth charts are loaded (in an 18-team
// superflex league the rankings run well past the 32 real starters).
// Others, and QB without depth charts: the top starterDepth at the
// position by rank. Players who can't play don't count; the host's avoid tags do,
// since other teams can still take them.
export function startersOnBoard(position: Position, input: AutopickInput): number[] {
  const { league, ranked, drafted, unavailable } = input;
  const open = (fpid: number) => !drafted.has(fpid) && !unavailable.has(fpid);
  const qbStarters = position === "QB" ? input.qbStarters : null;
  const depth = starterDepth(position, league);
  const starters: number[] = [];
  let seen = 0;
  for (const player of ranked) {
    if (player.position !== position) continue;
    if (qbStarters) {
      if (qbStarters.has(player.fpid) && open(player.fpid)) starters.push(player.fpid);
      continue;
    }
    seen++;
    if (seen > depth) break;
    if (open(player.fpid)) starters.push(player.fpid);
  }
  // A depth-chart starter the ranking doesn't list still counts.
  if (qbStarters) {
    const listed = new Set(starters);
    for (const fpid of qbStarters) {
      if (!listed.has(fpid) && open(fpid) && input.positionByFpid.get(fpid) === "QB") {
        starters.push(fpid);
      }
    }
  }
  return starters;
}

export function startersLeft(position: Position, input: AutopickInput): number {
  return startersOnBoard(position, input).length;
}

// The test Drew approved: assume each other team that picks before this
// team's next turn and still needs a starter at the position takes one,
// capped at the picks in between. Short when 1 or fewer would be left.
export function isShort(position: Position, input: AutopickInput): boolean {
  const left = startersLeft(position, input);
  const demand = input.teamsBeforeNextTurn.filter((picks) =>
    needsStarter(picks, position, input.league),
  ).length;
  // With none left there's nothing to protect: the ranking takes over.
  if (left === 0) return false;
  return left - Math.min(demand, input.picksBeforeNextTurn) <= SHORTAGE_THRESHOLD;
}

// Story 561: QB starting spots are the QB slots plus any superflex slot a
// QB can fill (two in a superflex or 2-QB league).
function qbStartingSpots(league: AutopickLeague): number {
  return (
    league.rosterSlots.QB +
    (league.superflexPositions.includes("QB") ? league.rosterSlots.SUPERFLEX : 0)
  );
}

const qbCount = (picks: readonly AutopickRosterPick[]) =>
  picks.filter((pick) => pick.position === "QB").length;

interface QbDepth {
  spots: number;
  // This team's QBs so far.
  have: number;
  // NFL starting QBs still on the board.
  starters: Set<number>;
  // QBs the other teams still need to fill their starting spots, added
  // up (a team with none needs two in a superflex league).
  othersShort: number;
}

function qbDepth(input: AutopickInput): QbDepth | null {
  if (!isSuperflexLeague(input.league)) return null;
  const spots = qbStartingSpots(input.league);
  return {
    spots,
    have: qbCount(input.teamPicks),
    starters: new Set(startersOnBoard("QB", input)),
    othersShort: input.otherTeams.reduce(
      (sum, picks) => sum + Math.max(spots - qbCount(picks), 0),
      0,
    ),
  };
}

// A team whose QB spots are full takes another QB only when enough
// starters would still be left for every QB spot the other teams have open.
// Once the starters run short (an 18-team league), it takes no backup QB
// either while other teams still need one to start.
function spareQb(depth: QbDepth, fpid: number): boolean {
  if (depth.have < depth.spots) return true;
  if (depth.starters.has(fpid)) return depth.starters.size > depth.othersShort;
  return depth.othersShort === 0 || depth.starters.size > depth.othersShort;
}

export function chooseAutopick(input: AutopickInput): AutopickChoice | null {
  const { league, ranked, drafted, unavailable, avoid } = input;
  const roster = rosterState(input.teamPicks, league, input.picksLeft);
  const depth = qbDepth(input);
  const available = ranked.filter(
    (p) => !drafted.has(p.fpid) && !unavailable.has(p.fpid) && !avoid.has(p.fpid),
  );
  // The superflex spot waits for the team's second QB, so a back or
  // receiver ranked just above doesn't take it, while NFL starters are
  // left. Once they're gone (an 18-team league starts 36), it waits only
  // for a backup ranked within a round of the best player left, the same
  // reach as the third-QB rule.
  const bestRanked = available.findIndex((p) => slotFor(p.position, roster, league));
  const holdSuperflex =
    depth !== null &&
    league.superflexPositions.includes("QB") &&
    depth.have < depth.spots &&
    (depth.starters.size > 0 ||
      available.some(
        (p, index) =>
          p.position === "QB" &&
          (bestRanked < 0 || index - bestRanked <= league.teamCount),
      ));
  const fits = (position: Position) => fitsRanked(position, roster, league, holdSuperflex);

  // 1. The team's own queue: its choice, so only the roster has to allow
  //    it (an open spot, and a starter when no spare spot is left) - and
  //    the player has to be able to play.
  for (const fpid of input.queue) {
    if (drafted.has(fpid) || unavailable.has(fpid)) continue;
    const position = input.positionByFpid.get(fpid);
    if (!position) continue;
    const slot = slotFor(position, roster, league);
    if (!slot) continue;
    if (mustFillStarter(roster) && isBench(slot)) continue;
    return { fpid, reason: "queue" };
  }

  // 2. Starter shortage: of the positions about to run dry, the one with
  //    fewer starters left goes first, and autopick takes the best of
  //    those starters (not a backup ranked above them).
  const short = shortagePositions(roster, league)
    .filter((position) => isShort(position, input))
    .map((position) => {
      const starters = startersOnBoard(position, input);
      const pick = starters.find((fpid) => !avoid.has(fpid) && fits(position));
      return { left: starters.length, pick };
    })
    .filter((entry) => entry.pick !== undefined)
    .sort((a, b) => a.left - b.left);
  const urgent = short[0];
  if (urgent) return { fpid: urgent.pick!, reason: "shortage" };

  // Roster sense, and no starting QB another team needs more.
  const allowed = (p: { fpid: number; position: Position }) =>
    fits(p.position) && (p.position !== "QB" || depth === null || spareQb(depth, p.fpid));
  const bestIndex = available.findIndex(allowed);

  // 3. Superflex: once the lineup is full, a third starting QB (one more
  //    than the QB spots) if one is ranked within a round of the best
  //    player left - a lean, not a reach past the rest of the board.
  if (
    depth !== null &&
    depth.have === depth.spots &&
    roster.openCoreStarters === 0 &&
    !mustFillStarter(roster)
  ) {
    const qbIndex = available.findIndex(
      (p) => p.position === "QB" && depth.starters.has(p.fpid) && allowed(p),
    );
    if (qbIndex >= 0 && (bestIndex < 0 || qbIndex - bestIndex <= league.teamCount)) {
      return { fpid: available[qbIndex]!.fpid, reason: "thirdQb" };
    }
  }

  // 4. Best available by consensus rank, with roster sense.
  const best = available[bestIndex];
  if (best) return { fpid: best.fpid, reason: "rank" };

  // Nothing passes every rule (say every TE is gone and TE is the last
  // open starter): relax to anyone who fits an open spot, then anyone who
  // can play, then anyone left, so the draft never stalls on an autopick.
  const fitsSpot = available.find((p) => slotFor(p.position, roster, league));
  if (fitsSpot) return { fpid: fitsSpot.fpid, reason: "fallback" };
  const healthy = available[0];
  if (healthy) return { fpid: healthy.fpid, reason: "fallback" };
  const anyone = ranked.find((p) => !drafted.has(p.fpid));
  return anyone ? { fpid: anyone.fpid, reason: "fallback" } : null;
}
