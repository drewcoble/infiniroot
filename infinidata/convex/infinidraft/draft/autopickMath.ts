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
// 3. Otherwise the best available player by consensus rank (ADP, or ESPN's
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
  // included (they still count toward "the top 24 RBs").
  ranked: ReadonlyArray<{ fpid: number; position: Position }>;
  drafted: ReadonlySet<number>;
  // Never auto-drafted from the ranking: Out or IR, no NFL team, or tagged
  // "avoid" by this team.
  unavailable: ReadonlySet<number>;
  // This team's picks so far (keepers included).
  teamPicks: readonly AutopickRosterPick[];
  // This team's own ordered queue, best first.
  queue: readonly number[];
  positionByFpid: ReadonlyMap<number, Position>;
  // Picks other teams make before this team picks again.
  picksBeforeNextTurn: number;
  // The other teams that pick before this team's next turn, by their
  // picks so far.
  teamsBeforeNextTurn: ReadonlyArray<readonly AutopickRosterPick[]>;
  // NFL depth-chart starting QBs (QB1s). null when depth charts aren't
  // loaded - then the top 32 QBs by rank stand in.
  qbStarters: ReadonlySet<number> | null;
}

export type AutopickReason = "queue" | "shortage" | "rank" | "fallback";

export interface AutopickChoice {
  fpid: number;
  reason: AutopickReason;
}

const NFL_TEAMS = 32;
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
    spotsLeft: Math.max(slots.length - picks.length, 0),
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
): boolean {
  const slot = slotFor(position, roster, league);
  if (!slot) return false;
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

// Starter-level players still on the board at a position. QB: NFL
// depth-chart starters (in an 18-team superflex league the rankings run
// well past the 32 real starters). Others: the top teams x starting slots
// at the position by rank.
export function startersLeft(position: Position, input: AutopickInput): number {
  const { league, ranked, drafted, unavailable } = input;
  const open = (fpid: number) => !drafted.has(fpid) && !unavailable.has(fpid);
  if (position === "QB" && input.qbStarters) {
    let count = 0;
    for (const fpid of input.qbStarters) {
      if (open(fpid) && input.positionByFpid.get(fpid) === "QB") count++;
    }
    return count;
  }
  const depth =
    position === "QB" ? NFL_TEAMS : league.teamCount * league.rosterSlots[position];
  let seen = 0;
  let count = 0;
  for (const player of ranked) {
    if (player.position !== position) continue;
    seen++;
    if (seen > depth) break;
    if (open(player.fpid)) count++;
  }
  return count;
}

// The test Drew approved: assume each other team that picks before this
// team's next turn and still needs a starter at the position takes one,
// capped at the picks in between. Short when 1 or fewer would be left.
export function isShort(position: Position, input: AutopickInput): boolean {
  const left = startersLeft(position, input);
  const demand = input.teamsBeforeNextTurn.filter((picks) =>
    needsStarter(picks, position, input.league),
  ).length;
  return left - Math.min(demand, input.picksBeforeNextTurn) <= SHORTAGE_THRESHOLD;
}

export function chooseAutopick(input: AutopickInput): AutopickChoice | null {
  const { league, ranked, drafted, unavailable } = input;
  const roster = rosterState(input.teamPicks, league);

  // 1. The team's own queue: its choice, so only the roster has to allow
  //    it (an open spot, and a starter when no spare spot is left).
  for (const fpid of input.queue) {
    if (drafted.has(fpid)) continue;
    const position = input.positionByFpid.get(fpid);
    if (!position) continue;
    const slot = slotFor(position, roster, league);
    if (!slot) continue;
    if (mustFillStarter(roster) && isBench(slot)) continue;
    return { fpid, reason: "queue" };
  }

  const available = ranked.filter(
    (p) => !drafted.has(p.fpid) && !unavailable.has(p.fpid),
  );
  const bestAt = (position: Position) =>
    available.find(
      (p) => p.position === position && fitsRanked(p.position, roster, league),
    );

  // 2. Starter shortage: of the positions about to run dry, the one with
  //    fewer starters left goes first.
  const short = shortagePositions(roster, league)
    .filter((position) => isShort(position, input) && bestAt(position))
    .map((position) => ({ position, left: startersLeft(position, input) }))
    .sort((a, b) => a.left - b.left);
  const urgent = short[0];
  if (urgent) {
    const player = bestAt(urgent.position)!;
    return { fpid: player.fpid, reason: "shortage" };
  }

  // 3. Best available by consensus rank, with roster sense.
  const ranked3 = available.find((p) => fitsRanked(p.position, roster, league));
  if (ranked3) return { fpid: ranked3.fpid, reason: "rank" };

  // Nothing passes every rule (say every TE is gone and TE is the last
  // open starter): relax to anyone who fits an open spot, then anyone
  // left, so the draft never stalls on an autopick.
  const fits = available.find((p) => slotFor(p.position, roster, league));
  if (fits) return { fpid: fits.fpid, reason: "fallback" };
  const anyone = ranked.find((p) => !drafted.has(p.fpid));
  return anyone ? { fpid: anyone.fpid, reason: "fallback" } : null;
}
