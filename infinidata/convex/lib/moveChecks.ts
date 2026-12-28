import type { MutationCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";

/**
 * Story 96: matching the moves on the platform to InfiniFaab's results.
 *
 * The platform is read-only to InfiniFaab - the commissioner adds each
 * winner (and makes the win's drop) by hand. Every win on a league whose
 * platform InfiniFaab can check (Yahoo for now) gets a move check at close
 * (createMoveCheck, called by cycles.ts's closeCycle). The 20-minute
 * transactions poll (convex/infinileague/auction/drops.ts) then hands each
 * new platform transaction to moveChecks.ts's processPlatformMoves, which
 * uses the plain functions here:
 *
 * - an add of the won player to the winning team marks the add done, and a
 *   drop in the same move is checked against the win's drop (applyAdd);
 * - a later drop of the win's drop player by the winning team marks the
 *   drop done (applyDrop);
 * - an add of the won player to another team is a problem (otherTeam);
 * - any other platform waiver claim is not from an InfiniFaab result - the
 *   league rule is "no platform claims" - so it's listed for the
 *   commissioner to reverse. Free agent adds are left alone.
 *
 * Story 210 cut three false alarms: claims from before the auction was on
 * (claimsCheckedFrom), a team's two wins with their drops swapped (the
 * otherDrops argument of applyAdd), and an add the roster sync saw before
 * the transactions did (recheckSeenMove).
 *
 * The synced rosters back the transactions up (evaluateCheck), so a move
 * the poll couldn't read (an unmatched player, an unexpected transaction
 * shape) still shows as done once the next roster sync has it. They also
 * say when the player is a free agent now (off the waiver list and on no
 * roster), so the commissioner hears before someone else picks him up.
 */

export type MoveCheck = Doc<"faAuctionMoveChecks">;
export type MoveProblem = MoveCheck["problems"][number];
export type MoveProblemKind = MoveProblem["kind"];

const HOUR = 60 * 60 * 1000;

// A move not done this long after close is flagged late. The tightest real
// deadline is when the player clears the platform's waivers (about 2 hours
// after a daily run's close on Yahoo's recommended settings, story 85) -
// that one is caught directly by clearedWaivers, from the waiver sync. This
// is the backstop for everything else, e.g. a weekly win the commissioner
// hasn't got to by the next morning.
export const MOVE_LATE_AFTER_MS = 12 * HOUR;

// While the league mirrors FAAB on the platform, how long after the add the
// award may stay unsettled before the commissioner hears the platform's
// FAAB hasn't been charged. Rosters (and with them the platform's spent)
// sync every 30 minutes.
export const FAAB_CHARGE_GRACE_MS = HOUR;

// Problems that stay once seen, even after the move is done - the
// commissioner has to look at them. The rest describe the move's current
// state and are re-checked on every poll while it's waiting.
const STICKY: ReadonlySet<MoveProblemKind> = new Set(["wrongDrop", "priceDiffers"]);

// Where a platform add came from: the waiver pool or free agency. "other"
// covers anything else the platform reports (trades never reach here).
export type MoveSource = "waivers" | "freeagents" | "other";

export interface PlatformMove {
  fpid: number;
  kind: "add" | "drop";
  source?: MoveSource;
  // The team the player went to (an add) or left (a drop), when it's one
  // of the league's teams; its platform name otherwise.
  teamId?: Id<"seasonTeams">;
  platformTeamName?: string;
}

export interface PlatformTransaction {
  transactionId: string;
  at: number;
  // What the platform charged, when the transaction says (a FAB waiver
  // claim does; a commissioner's roster edit may not).
  faabBid?: number;
  moves: PlatformMove[];
}

// Whether the platform can be checked for this league's moves. Sleeper and
// ESPN come later; their wins get no check, so they're never flagged late.
export function supportsMoveChecks(season: Doc<"seasons">): boolean {
  return season.yahooLeagueKey !== undefined;
}

// The move check for one win, written by closeCycle in the same
// transaction as the win itself.
export async function createMoveCheck(
  ctx: MutationCtx,
  args: {
    cycle: Doc<"faAuctionCycles">;
    fpid: number;
    teamId: Id<"seasonTeams">;
    price: number;
    drop: { dropFpid: number } | { openSpot: true };
    ledgerEntryId: Id<"faAuctionLedger">;
    now: number;
  },
): Promise<void> {
  await ctx.db.insert("faAuctionMoveChecks", {
    seasonId: args.cycle.seasonId,
    cycleId: args.cycle._id,
    fpid: args.fpid,
    teamId: args.teamId,
    price: args.price,
    ...("openSpot" in args.drop ? { openSpot: true } : { dropFpid: args.drop.dropFpid }),
    ledgerEntryId: args.ledgerEntryId,
    closedAt: args.now,
    deadlineAt: args.now + MOVE_LATE_AFTER_MS,
    status: "waiting",
    problems: [],
  });
}

// The fields the poll changes - a working copy it edits in memory and
// writes back once, only when something changed.
export type CheckDraft = Pick<
  MoveCheck,
  | "_id"
  | "cycleId"
  | "teamId"
  | "fpid"
  | "price"
  | "dropFpid"
  | "openSpot"
  | "closedAt"
  | "deadlineAt"
  | "status"
  | "addedAt"
  | "addTransactionId"
  | "dropDoneAt"
  | "doneAt"
  | "problems"
>;

function withProblem(problems: MoveProblem[], problem: MoveProblem): MoveProblem[] {
  const existing = problems.find((p) => p.kind === problem.kind);
  // Same problem as before: keep it as it was, `at` included, so an
  // unchanged check isn't rewritten.
  if (existing && sameProblem(existing, problem)) return problems;
  return [...problems.filter((p) => p.kind !== problem.kind), problem];
}

function withoutProblem(problems: MoveProblem[], kind: MoveProblemKind): MoveProblem[] {
  return problems.some((p) => p.kind === kind) ? problems.filter((p) => p.kind !== kind) : problems;
}

function sameProblem(a: MoveProblem, b: MoveProblem): boolean {
  return (
    a.kind === b.kind &&
    a.teamId === b.teamId &&
    a.platformTeamName === b.platformTeamName &&
    (a.viaWaiverClaim ?? false) === (b.viaWaiverClaim ?? false) &&
    a.fpid === b.fpid &&
    a.platformPrice === b.platformPrice
  );
}

// Whether a platform add at `at` belongs to this check - the move the
// commissioner makes for the win, or a move that beat them to it. A check
// still waiting covers any add after its close. A done one covers only the
// add that the roster sync saw before the poll did (done with no
// transaction yet, and the add no later than that). A closed one covers adds
// up to when the commissioner closed it. Older wins on the same player
// never explain a later claim.
export function coversAdd(check: CheckDraft, at: number): boolean {
  if (at < check.closedAt) return false;
  if (check.status === "waiting") return true;
  if (check.status === "done") {
    return check.addTransactionId === undefined && check.addedAt !== undefined && at <= check.addedAt;
  }
  return check.doneAt !== undefined && at <= check.doneAt;
}

// An add of this check's player, in transaction `txn`. To the winning team
// it's the move: the add is done, the platform's charge (if it says one) is
// compared to the price, and any drop the winning team made in the same
// move is checked against the win's drop. To another team it's a problem.
// otherDrops: the drops of the team's other wins in the same run. A drop
// of one of those isn't a wrong drop - the commissioner paired the adds
// and drops the other way round, and the roster still ends up right (story
// 210). Each drop still finishes its own win's check (applyDrop).
export function applyAdd(
  check: CheckDraft,
  txn: PlatformTransaction,
  add: PlatformMove,
  otherDrops: ReadonlySet<number> = new Set(),
): CheckDraft {
  let next = { ...check };
  if (add.teamId !== check.teamId) {
    if (next.addedAt !== undefined) return next;
    next.problems = withProblem(next.problems, {
      kind: "otherTeam",
      at: txn.at,
      ...(add.teamId !== undefined ? { teamId: add.teamId } : {}),
      ...(add.teamId === undefined && add.platformTeamName !== undefined
        ? { platformTeamName: add.platformTeamName }
        : {}),
      ...(add.source === "waivers" ? { viaWaiverClaim: true } : {}),
    });
    return next;
  }

  if (next.addedAt === undefined) next.addedAt = txn.at;
  if (next.addTransactionId === undefined) next.addTransactionId = txn.transactionId;
  if (txn.faabBid !== undefined && txn.faabBid !== check.price) {
    next.problems = withProblem(next.problems, {
      kind: "priceDiffers",
      at: txn.at,
      platformPrice: txn.faabBid,
    });
  }
  for (const drop of txn.moves) {
    if (drop.kind !== "drop" || drop.teamId !== check.teamId) continue;
    if (drop.fpid === check.dropFpid) {
      next = applyDrop(next, txn, drop);
    } else if (!otherDrops.has(drop.fpid)) {
      next.problems = withProblem(next.problems, { kind: "wrongDrop", at: txn.at, fpid: drop.fpid });
    }
  }
  return next;
}

// The add of a check the roster sync already marked done, now seen in the
// transactions (story 210). The move itself is settled, but the platform's
// charge and the move's drops weren't checked yet: the same rules as
// applyAdd run, and only the sticky problems they find (price differs,
// wrong drop) and the transaction id are kept. The id also means a later
// transaction is never taken for this move again (coversAdd).
export function recheckSeenMove(
  check: CheckDraft,
  txn: PlatformTransaction,
  add: PlatformMove,
  otherDrops: ReadonlySet<number> = new Set(),
): CheckDraft {
  const applied = applyAdd(check, txn, add, otherDrops);
  return {
    ...check,
    ...(applied.addTransactionId !== undefined
      ? { addTransactionId: applied.addTransactionId }
      : {}),
    problems:
      applied.problems === check.problems
        ? check.problems
        : applied.problems.filter((p) => STICKY.has(p.kind)),
  };
}

// A platform waiver claim is listed as one to undo only when it's dated
// after this time (story 210). Claims from before the auction was turned on, or before bidding
// opens on the season calendar, are how the league ran then - not a break
// of the "no platform claims" rule. A league turned on before enabledAt
// existed: its first poll reads the whole feed (50 transactions on Yahoo)
// as new, so that poll only logs it (`now`); after that, every transaction
// the poll hasn't seen is newer than ones it has (0).
export function claimsCheckedFrom(args: {
  enabledAt: number | undefined;
  biddingOpensAt: number | undefined;
  firstPoll: boolean;
  now: number;
}): number {
  const base = args.enabledAt ?? (args.firstPoll ? args.now : 0);
  return Math.max(base, args.biddingOpensAt ?? 0);
}

// A drop on the platform: the win's drop, made by the winning team, marks
// the drop half of the move done - in the same move as the add or not.
export function applyDrop(
  check: CheckDraft,
  txn: PlatformTransaction,
  drop: PlatformMove,
): CheckDraft {
  if (
    check.dropFpid === undefined ||
    check.dropDoneAt !== undefined ||
    drop.fpid !== check.dropFpid ||
    drop.teamId !== check.teamId ||
    txn.at < check.closedAt
  ) {
    return check;
  }
  return { ...check, dropDoneAt: txn.at };
}

// What the synced rosters, waiver list and ledger say right now.
export interface CheckFacts {
  now: number;
  // The team that has the player on its synced roster, or null.
  rosterTeamId: Id<"seasonTeams"> | null;
  // Whether the win's drop player is still on the winning team's roster.
  dropStillOnTeam: boolean;
  // Whether the player is on the platform's waiver list.
  onWaivers: boolean;
  // The league mirrors FAAB and the award hasn't settled on the platform.
  faabPending: boolean;
}

// The check's next state from the rosters and the clock: fills in an add
// or drop the transactions didn't show, re-checks the problems that
// describe the move's current state, and marks it done once everything
// landed. Only waiting checks are evaluated.
export function evaluateCheck(check: CheckDraft, facts: CheckFacts): CheckDraft {
  if (check.status !== "waiting") return check;
  const next = { ...check };
  let problems = next.problems;

  if (next.addedAt === undefined && facts.rosterTeamId === check.teamId) {
    next.addedAt = facts.now;
  }
  if (next.dropFpid !== undefined && next.dropDoneAt === undefined && !facts.dropStillOnTeam) {
    next.dropDoneAt = facts.now;
  }
  const added = next.addedAt !== undefined;
  const dropped = next.dropFpid === undefined || next.dropDoneAt !== undefined;

  if (added) {
    problems = withoutProblem(problems, "otherTeam");
  } else if (facts.rosterTeamId !== null) {
    const existing = problems.find((p) => p.kind === "otherTeam");
    // Keep what the transaction said about the same team (its waiver
    // claim mark); a roster on another team replaces it.
    if (existing?.teamId !== facts.rosterTeamId) {
      problems = withProblem(problems, {
        kind: "otherTeam",
        at: facts.now,
        teamId: facts.rosterTeamId,
      });
    }
  }

  problems =
    !added && facts.rosterTeamId === null && !facts.onWaivers
      ? withProblem(problems, { kind: "clearedWaivers", at: facts.now })
      : withoutProblem(problems, "clearedWaivers");

  problems =
    (!added || !dropped) && facts.now >= next.deadlineAt
      ? withProblem(problems, { kind: "late", at: facts.now })
      : withoutProblem(problems, "late");

  problems =
    added && facts.faabPending && facts.now >= next.addedAt! + FAAB_CHARGE_GRACE_MS
      ? withProblem(problems, { kind: "faabNotCharged", at: facts.now })
      : withoutProblem(problems, "faabNotCharged");

  if (added && dropped && !facts.faabPending) {
    next.status = "done";
    next.doneAt = facts.now;
    problems = problems.filter((p) => STICKY.has(p.kind));
  }
  next.problems = problems;
  return next;
}

// The fields of `next` that differ from `prev` - what the poll patches.
export function checkChanges(
  prev: CheckDraft,
  next: CheckDraft,
): Partial<Omit<CheckDraft, "_id">> | null {
  const patch: Partial<Omit<CheckDraft, "_id">> = {};
  const keys = [
    "status",
    "addedAt",
    "addTransactionId",
    "dropDoneAt",
    "doneAt",
  ] as const;
  for (const key of keys) {
    if (prev[key] !== next[key]) (patch as Record<string, unknown>)[key] = next[key];
  }
  if (prev.problems !== next.problems) {
    const same =
      prev.problems.length === next.problems.length &&
      prev.problems.every((p, i) => {
        const q = next.problems[i]!;
        return sameProblem(p, q) && p.at === q.at;
      });
    if (!same) patch.problems = next.problems;
  }
  return Object.keys(patch).length > 0 ? patch : null;
}
