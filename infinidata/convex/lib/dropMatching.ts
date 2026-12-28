/**
 * Per-bid drop lists, the math (Shortcut #301). Pure functions, no
 * database: lib/dropList.ts loads a team's bids and roster and asks these
 * questions.
 *
 * Each bid a team is winning needs its own drop: an open roster spot, or a
 * different player from its own list. A player can be on any number of
 * bids' lists, as long as the lists together can give every bid a
 * different player - a one-to-one assignment (a matching). Open spots
 * count as a drop for any bid.
 *
 * Bids are always passed in priority order (earlier close, then higher
 * price - the order wins resolve in at close), so when not every bid can be
 * covered, the ones left without a drop are the lowest-priority ones.
 */

export interface DropClaim<K = string> {
  key: K;
  // Usable drops on this bid's own list, first choice first: players still
  // on the team in an active spot, each once.
  list: readonly number[];
}

export type DropChoice = { openSpot: true } | { dropFpid: number };

// Kuhn's augmenting paths over a growing set of bids. `owner` maps a player
// to the index of the bid holding that player. Small inputs (a team's bids times its
// roster), so the plain algorithm is plenty.
class Matcher {
  private readonly owner = new Map<number, number>();
  private readonly lists: Array<readonly number[]> = [];

  constructor(private readonly unavailable: ReadonlySet<number> = new Set()) {}

  // Adds a bid and tries to give it a player, moving earlier bids to other
  // players on their own lists if that helps. Returns whether it got one;
  // a bid that didn't stays out of the matching for good.
  add(list: readonly number[]): boolean {
    const index = this.lists.length;
    this.lists.push(list);
    return this.augment(index, new Set());
  }

  private augment(index: number, seen: Set<number>): boolean {
    for (const fpid of this.lists[index]!) {
      if (this.unavailable.has(fpid) || seen.has(fpid)) continue;
      seen.add(fpid);
      const holder = this.owner.get(fpid);
      if (holder === undefined || this.augment(holder, seen)) {
        this.owner.set(fpid, index);
        return true;
      }
    }
    return false;
  }

  // Which player each matched bid holds, by bid index.
  assignment(): Map<number, number> {
    const byBid = new Map<number, number>();
    for (const [fpid, index] of this.owner) byBid.set(index, fpid);
    return byBid;
  }
}

export interface Coverage<K> {
  // Bids that get a drop, in the order given.
  covered: K[];
  // Bids left without one, lowest priority first in the sense that every
  // bid here lost out to the bids ahead of it.
  short: K[];
  // One full assignment for the covered bids: a player, or an open spot.
  assignment: Map<K, DropChoice>;
}

// Gives drops to bids in priority order, keeping each bid only if every
// bid kept so far can still be covered with it. That's the best set there
// is in priority order: no assignment covers a higher-priority bid this
// one leaves short. A bid no player can cover still takes an open spot if
// one is left.
export function coverInOrder<K>(
  claims: ReadonlyArray<DropClaim<K>>,
  openSpots: number,
  unavailable: ReadonlySet<number> = new Set(),
): Coverage<K> {
  const matcher = new Matcher(unavailable);
  const covered: K[] = [];
  const short: K[] = [];
  const matchedIndex = new Map<K, number>();
  const onOpenSpot: K[] = [];
  let spotsLeft = openSpots;
  let added = 0;
  for (const claim of claims) {
    if (matcher.add(claim.list)) {
      matchedIndex.set(claim.key, added);
      covered.push(claim.key);
    } else if (spotsLeft > 0) {
      spotsLeft--;
      onOpenSpot.push(claim.key);
      covered.push(claim.key);
    } else {
      short.push(claim.key);
    }
    added++;
  }
  const byIndex = matcher.assignment();
  const assignment = new Map<K, DropChoice>();
  for (const [key, index] of matchedIndex) {
    const fpid = byIndex.get(index);
    // Every bid the matcher took keeps a player as later ones are added.
    if (fpid !== undefined) assignment.set(key, { dropFpid: fpid });
  }
  for (const key of onOpenSpot) assignment.set(key, { openSpot: true });
  return { covered, short, assignment };
}

// Which of `others` (priority order) stay covered, as a vector to compare:
// covering a higher-priority bid beats covering any number of lower ones.
function coverVector<K>(
  others: ReadonlyArray<DropClaim<K>>,
  openSpots: number,
  unavailable: ReadonlySet<number>,
): boolean[] {
  const { covered } = coverInOrder(others, openSpots, unavailable);
  const kept = new Set(covered);
  return others.map((claim) => kept.has(claim.key));
}

function betterVector(a: boolean[], b: boolean[]): boolean {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i]!;
  }
  return false;
}

// The close-time choice for one win (the highest-priority bid still
// unresolved): an open spot if one is left, else its own list in order -
// but never a choice that costs a later bid (`others`, priority order) a
// drop it could otherwise keep. Order only decides who gets a preferred
// player, never whether a bid keeps a drop. Null when nothing is left.
export function chooseDrop<K>(
  claim: DropClaim<K>,
  others: ReadonlyArray<DropClaim<K>>,
  openSpots: number,
  unavailable: ReadonlySet<number> = new Set(),
): DropChoice | null {
  const options: DropChoice[] = [];
  if (openSpots > 0) options.push({ openSpot: true });
  for (const fpid of claim.list) {
    if (!unavailable.has(fpid)) options.push({ dropFpid: fpid });
  }
  let best: DropChoice | null = null;
  let bestVector: boolean[] | null = null;
  for (const option of options) {
    const vector =
      "openSpot" in option
        ? coverVector(others, openSpots - 1, unavailable)
        : coverVector(others, openSpots, new Set([...unavailable, option.dropFpid]));
    if (bestVector === null || betterVector(vector, bestVector)) {
      best = option;
      bestVector = vector;
    }
  }
  return best;
}

// What closing every run now would do: each bid in priority order takes
// chooseDrop's choice. A bid with no choice left gets null (the win would
// fail).
export function planDrops<K>(
  claims: ReadonlyArray<DropClaim<K>>,
  openSpots: number,
  unavailable: ReadonlySet<number> = new Set(),
): Map<K, DropChoice | null> {
  const plan = new Map<K, DropChoice | null>();
  const used = new Set(unavailable);
  let spotsLeft = openSpots;
  claims.forEach((claim, index) => {
    const choice = chooseDrop(claim, claims.slice(index + 1), spotsLeft, used);
    plan.set(claim.key, choice);
    if (choice && "openSpot" in choice) spotsLeft--;
    else if (choice) used.add(choice.dropFpid);
  });
  return plan;
}
