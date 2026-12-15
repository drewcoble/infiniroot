import { v } from "convex/values";
import { internalMutation, mutation, query } from "../../_generated/server";
import type { QueryCtx } from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";
import { requireSeasonParticipant, requireTeamAccess } from "../../lib/access";
import {
  bidDropList,
  checkDrops,
  leadingPriority,
  listLeadingTeamBids,
  listOpenTeamBids,
  loadDropContext,
  newBidPriority,
  planTeamDrops,
  revalidateTeamDrops,
  usableDrops,
  type CheckBid,
  type DropContext,
  type OpenTeamBid,
} from "../../lib/dropList";
import { readFaabMode, teamRemainingFaab } from "../../lib/faabLedger";
import { resolveOpenCycleForFpid } from "./cycleScope";

// The bid sheet's drop lists (Shortcut #93, per bid since #301 - the rules
// are in lib/dropList.ts). Secret, like a max bid: every function here
// works only for the team's own managers. Placing a bid with its list, and
// with players added to the team's other bids in the same call, is
// bids.ts's placeBid.

// Only the team's own managers - for the commissioner, just their own team
// (displayTeamIds), even though they may bid as any team.
export async function requireOwnTeam(
  ctx: QueryCtx,
  seasonId: Id<"seasons">,
  teamId: Id<"seasonTeams">,
): Promise<Doc<"seasons">> {
  const { season, displayTeamIds } = await requireSeasonParticipant(ctx, seasonId);
  if (!displayTeamIds.includes(teamId)) {
    throw new Error("Only this team's managers can see or change its drop lists.");
  }
  return season;
}

// A drop list sent by a client: rostered players, each once. IR/taxi
// players may be listed (they just don't open an active spot).
export function assertValidDropList(fpids: readonly number[], context: DropContext): void {
  if (new Set(fpids).size !== fpids.length) {
    throw new Error("A player can only be on a bid's drop list once.");
  }
  if (fpids.some((fpid) => !context.rosterFpids.has(fpid))) {
    throw new Error("Only players on your roster can go on a drop list.");
  }
}

export async function playerNames(ctx: QueryCtx, fpids: Iterable<number>): Promise<Map<number, string>> {
  const unique = [...new Set(fpids)];
  const players = await Promise.all(
    unique.map((fpid) =>
      ctx.db
        .query("players")
        .withIndex("by_fpid", (q) => q.eq("fpid", fpid))
        .first(),
    ),
  );
  return new Map(unique.map((fpid, index) => [fpid, players[index]?.name ?? `Player #${fpid}`]));
}

// For each player on `list`, the team's other open bids (by player bid on)
// that also list that player - the bid sheet's "Also on your ... bid" callout.
function sharedWith(
  list: readonly number[],
  others: ReadonlyArray<{ fpid: number; list: readonly number[] }>,
): Array<{ fpid: number; alsoOnBids: number[] }> {
  return list.map((fpid) => ({
    fpid,
    alsoOnBids: others.filter((other) => other.list.includes(fpid)).map((other) => other.fpid),
  }));
}

export interface DropListPlayer {
  fpid: number;
  name: string;
  position: string | null;
  // In an IR/taxi spot: can stay listed, but dropping them doesn't open an
  // active spot, so that player doesn't count as a drop.
  reserve: boolean;
}

export interface MyBidDrops {
  cycleId: Id<"faAuctionCycles">;
  fpid: number;
  // The team's own max on this bid - private like the list, and this query
  // only ever answers for the viewer's own teams.
  maxBid: number;
  // This bid's own list, first choice first (rostered players only).
  dropFpids: number[];
  // For each listed player, the team's other open bids that list that player too.
  shared: Array<{ fpid: number; alsoOnBids: number[] }>;
  leading: boolean;
  shortDrop: boolean;
  // Leading bids only: what closing every run now would do - the player
  // it would drop, an open spot, or null when the win would fail. The Bids
  // tab's "if bidding closed now" plan.
  plannedDrop: { openSpot: true } | { dropFpid: number } | null;
}

export interface MyDropList {
  teamId: Id<"seasonTeams">;
  teamName: string;
  roster: DropListPlayer[];
  openSpots: number;
  winningBids: number;
  // Different drops the winning bids need (bids minus open spots), and the
  // different usable players their lists hold together.
  needed: number;
  have: number;
  // The Bids tab's FAAB card (story 102): the ledger's remaining FAAB (the
  // same figure every team sees), the maxes on the bids the team is
  // winning (held against it until close), and the part of those maxes on
  // flagged bids. Bidding power is faabRemaining - winningMaxTotal.
  faabRemaining: number;
  winningMaxTotal: number;
  flaggedMaxTotal: number;
  bids: MyBidDrops[];
}

// The signed-in manager's own bids' drop lists, for the bid sheet and the
// Bids tab. Never another team's (displayTeamIds).
export const getMyDropList = query({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args): Promise<MyDropList[]> => {
    const { season, displayTeamIds } = await requireSeasonParticipant(ctx, args.seasonId);
    const now = Date.now();
    const faabMode = readFaabMode(ctx, args.seasonId);
    const result: MyDropList[] = [];
    for (const teamId of displayTeamIds) {
      const team = await ctx.db.get(teamId);
      if (!team) continue;
      const [openBids, roster, faabRemaining] = await Promise.all([
        listOpenTeamBids(ctx, args.seasonId, teamId),
        ctx.db
          .query("rosterPlayers")
          .withIndex("by_team", (q) => q.eq("teamId", teamId))
          .collect(),
        faabMode.then((mode) => teamRemainingFaab(ctx, season, team, mode)),
      ]);
      const [context, leading] = await Promise.all([
        loadDropContext(
          ctx,
          season,
          teamId,
          now,
          openBids.map((row) => row.bid),
        ),
        listLeadingTeamBids(ctx, args.seasonId, teamId, openBids),
      ]);
      const lists = new Map(openBids.map(({ bid }) => [bid._id, bidDropList(bid, context)]));
      const winning: CheckBid<Id<"faAuctionBids">>[] = leading.map((row) => ({
        key: row.bid._id,
        priority: leadingPriority(row),
        list: lists.get(row.bid._id)!,
      }));
      const check = checkDrops(winning, context);
      const plan = planTeamDrops(winning, context);
      const players = await Promise.all(
        roster.map((row) =>
          ctx.db
            .query("players")
            .withIndex("by_fpid", (q) => q.eq("fpid", row.fpid))
            .first(),
        ),
      );

      result.push({
        teamId,
        teamName: team.name,
        roster: roster.map((row, index) => ({
          fpid: row.fpid,
          name: players[index]?.name ?? `Player #${row.fpid}`,
          position: players[index]?.position ?? null,
          reserve: row.reserve ?? false,
        })),
        openSpots: context.openSpots,
        winningBids: leading.length,
        needed: check.needed,
        have: check.have,
        faabRemaining,
        winningMaxTotal: leading.reduce((total, { bid }) => total + bid.maxBid, 0),
        flaggedMaxTotal: leading
          .filter(({ bid }) => bid.shortDropAt !== undefined)
          .reduce((total, { bid }) => total + bid.maxBid, 0),
        bids: openBids.map(({ bid, cycle }) => {
          const list = lists.get(bid._id)!;
          const others = openBids
            .filter((other) => other.bid._id !== bid._id)
            .map((other) => ({ fpid: other.bid.fpid, list: lists.get(other.bid._id)! }));
          return {
            cycleId: cycle._id,
            fpid: bid.fpid,
            maxBid: bid.maxBid,
            dropFpids: list,
            shared: sharedWith(list, others),
            leading: plan.has(bid._id),
            shortDrop: bid.shortDropAt !== undefined,
            plannedDrop: plan.get(bid._id) ?? null,
          };
        }),
      });
    }
    return result;
  },
});

// For the commissioner bidding as another team (ownTeam false), only ok
// and thisBidShort are filled in - the same two facts placeBid's own
// answer would give - since that team's other bids and lists are secret:
// shortBids and shared are empty, needed and have null.
export interface BidDropPreview {
  ownTeam: boolean;
  // The bid can be placed as is: every bid you're winning plus this one
  // gets a different drop.
  ok: boolean;
  // This bid itself needs another player on its list.
  thisBidShort: boolean;
  // Your winning bids this bid would leave without a drop - the reconcile
  // step's list ("Add a player" on each).
  shortBids: Array<{ cycleId: Id<"faAuctionCycles">; fpid: number; playerName: string }>;
  // Different drops needed for your winning bids plus this one, and the
  // different usable players their lists hold.
  needed: number | null;
  have: number | null;
  // For each player on this bid's list, your other open bids that list that player.
  shared: Array<{ fpid: number; alsoOnBids: Array<{ fpid: number; playerName: string }> }>;
}

export interface DraftDrops {
  // The bid being placed and its list - absent keeps the list an existing
  // bid already has (none for a new bid).
  fpid: number;
  maxBid: number;
  dropFpids?: number[] | undefined;
  // Players being added to the team's other bids in the same call.
  addDrops?: Array<{ fpid: number; fpids: number[] }> | undefined;
}

export interface DraftCheck {
  check: ReturnType<typeof checkDrops<string>>;
  thisKey: string;
  // The list the bid being placed ends up with.
  thisList: number[];
  // The team's open bids, keyed by player bid on, with their lists after
  // the additions.
  lists: Map<number, number[]>;
  openBids: OpenTeamBid[];
  leading: OpenTeamBid[];
  context: DropContext;
}

const THIS_BID = "this";

// The check behind placeBid and the preview: the team's winning bids (this
// auction left out) plus the bid being placed, each with its list after
// `draft`'s additions, in priority order.
export async function checkDraftDrops(
  ctx: QueryCtx,
  season: Doc<"seasons">,
  teamId: Id<"seasonTeams">,
  cycle: Doc<"faAuctionCycles">,
  draft: DraftDrops,
  now: number,
): Promise<DraftCheck> {
  const openBids = await listOpenTeamBids(ctx, season._id, teamId);
  const [context, leadingAll, state] = await Promise.all([
    loadDropContext(
      ctx,
      season,
      teamId,
      now,
      openBids.map((row) => row.bid),
    ),
    listLeadingTeamBids(ctx, season._id, teamId, openBids),
    ctx.db
      .query("faAuctionState")
      .withIndex("by_cycle_fpid", (q) => q.eq("cycleId", cycle._id).eq("fpid", draft.fpid))
      .unique(),
  ]);
  if (draft.dropFpids !== undefined) assertValidDropList(draft.dropFpids, context);

  const lists = new Map<number, number[]>();
  for (const { bid } of openBids) lists.set(bid.fpid, bidDropList(bid, context));
  for (const addition of draft.addDrops ?? []) {
    const current = lists.get(addition.fpid);
    if (current === undefined || addition.fpid === draft.fpid) {
      throw new Error("You can only add players to your other open bids.");
    }
    assertValidDropList(addition.fpids, context);
    lists.set(addition.fpid, [...new Set([...current, ...addition.fpids])]);
  }
  const thisList = draft.dropFpids ?? lists.get(draft.fpid) ?? [];
  lists.set(draft.fpid, thisList);

  const leading = leadingAll.filter(
    ({ bid }) => !(bid.cycleId === cycle._id && bid.fpid === draft.fpid),
  );
  const bids: CheckBid<string>[] = [
    ...leading.map((row) => ({
      key: row.bid._id as string,
      priority: leadingPriority(row),
      list: lists.get(row.bid.fpid)!,
    })),
    {
      key: THIS_BID,
      priority: newBidPriority(cycle, draft.fpid, draft.maxBid, state, teamId),
      list: thisList,
    },
  ];
  return {
    check: checkDrops(bids, context),
    thisKey: THIS_BID,
    thisList,
    lists,
    openBids,
    leading,
    context,
  };
}

// The bid sheet's live check for a bid you're about to place (nothing is
// saved): whether it can go in, the callout for each player you listed,
// and - for the reconcile step - your winning bids it would leave without a
// drop. dropFpids absent keeps an existing bid's list, as placeBid does.
// The commissioner may preview for a team they bid as, with the reduced
// answer BidDropPreview describes.
export const previewBidDrops = query({
  args: {
    seasonId: v.id("seasons"),
    teamId: v.id("seasonTeams"),
    fpid: v.number(),
    maxBid: v.number(),
    dropFpids: v.optional(v.array(v.number())),
    addDrops: v.optional(v.array(v.object({ fpid: v.number(), fpids: v.array(v.number()) }))),
  },
  handler: async (ctx, args): Promise<BidDropPreview | null> => {
    const { season, ownTeam } = await requireTeamAccess(ctx, args.seasonId, args.teamId);
    if (!ownTeam && (args.addDrops?.length ?? 0) > 0) {
      throw new Error("Only this team's managers can change its other bids' drop lists.");
    }
    const now = Date.now();
    const cycle = await resolveOpenCycleForFpid(ctx, season, args.fpid);
    if (!cycle || cycle.closesAt <= now) return null;
    const draft = await checkDraftDrops(ctx, season, args.teamId, cycle, args, now);
    const shortIds = new Set(draft.check.short);
    if (!ownTeam) {
      return {
        ownTeam,
        ok: draft.check.short.length === 0,
        thisBidShort: shortIds.has(draft.thisKey),
        shortBids: [],
        needed: null,
        have: null,
        shared: [],
      };
    }
    const shortBids = draft.leading.filter(({ bid }) => shortIds.has(bid._id));
    const others = draft.openBids
      .filter(({ bid }) => bid.fpid !== args.fpid)
      .map(({ bid }) => ({ fpid: bid.fpid, list: draft.lists.get(bid.fpid)! }));
    const shared = sharedWith(draft.thisList, others);
    const names = await playerNames(ctx, [
      ...shortBids.map(({ bid }) => bid.fpid),
      ...shared.flatMap((row) => row.alsoOnBids),
    ]);
    return {
      ownTeam,
      ok: draft.check.short.length === 0,
      thisBidShort: shortIds.has(draft.thisKey),
      shortBids: shortBids.map(({ bid, cycle: bidCycle }) => ({
        cycleId: bidCycle._id,
        fpid: bid.fpid,
        playerName: names.get(bid.fpid)!,
      })),
      needed: draft.check.needed,
      have: draft.check.have,
      shared: shared.map((row) => ({
        fpid: row.fpid,
        alsoOnBids: row.alsoOnBids.map((fpid) => ({ fpid, playerName: names.get(fpid)! })),
      })),
    };
  },
});

// Saves one open bid's drop list (fpids first choice first) - adding,
// removing or reordering, any time while its run is open. Removing players
// is refused only when it would leave a bid you're winning without a drop,
// and the error names that bid; being outbid frees a player for your other
// bids. Adding a drop clears short-a-drop flags right away.
export const setBidDropList = mutation({
  args: {
    seasonId: v.id("seasons"),
    teamId: v.id("seasonTeams"),
    fpid: v.number(),
    fpids: v.array(v.number()),
  },
  handler: async (ctx, args): Promise<number[]> => {
    const season = await requireOwnTeam(ctx, args.seasonId, args.teamId);
    const now = Date.now();
    const openBids = await listOpenTeamBids(ctx, args.seasonId, args.teamId);
    const found = openBids.find(
      ({ bid, cycle }) => bid.fpid === args.fpid && cycle.closesAt > now,
    );
    if (!found) {
      throw new Error("You don't have an open bid on this player.");
    }
    const [context, leading] = await Promise.all([
      loadDropContext(
        ctx,
        season,
        args.teamId,
        now,
        openBids.map((row) => row.bid),
      ),
      listLeadingTeamBids(ctx, args.seasonId, args.teamId, openBids),
    ]);
    assertValidDropList(args.fpids, context);

    const winning = (list: (row: (typeof leading)[number]) => number[]) =>
      leading.map((row) => ({
        key: row.bid._id,
        priority: leadingPriority(row),
        list: list(row),
      }));
    const before = checkDrops(
      winning((row) => bidDropList(row.bid, context)),
      context,
    );
    const after = checkDrops(
      winning((row) => (row.bid._id === found.bid._id ? args.fpids : bidDropList(row.bid, context))),
      context,
    );
    const wasShort = new Set(before.short);
    const newlyShort = after.short.filter((id) => !wasShort.has(id));
    if (newlyShort.length > 0) {
      const fpids = newlyShort.map((id) => leading.find((row) => row.bid._id === id)!.bid.fpid);
      const names = await playerNames(ctx, fpids);
      const list = fpids.map((fpid) => names.get(fpid)!).join(" and ");
      throw new Error(
        `That would leave your winning bid on ${list} without a drop. Add another player before removing this one.`,
      );
    }

    await ctx.db.patch(found.bid._id, { dropFpids: args.fpids });
    await revalidateTeamDrops(ctx, season, args.teamId, now);
    return usableDrops(args.fpids, context);
  },
});

// One-off migration for story 301: every open bid from before then gets
// its current effective order of the old team list as its own list. Run
// once via `npx convex run infinileague/auction/dropList:backfillBidDropLists`
// after deploying; until it runs, those bids read the old list
// (lib/dropList.ts's bidDropList), so nothing breaks in between. Safe to
// re-run - a no-op once every open bid has a list.
export const backfillBidDropLists = internalMutation({
  args: {},
  handler: async (ctx): Promise<{ patched: number }> => {
    const openCycles = (await ctx.db.query("faAuctionCycles").collect()).filter(
      (cycle) => cycle.status === "open",
    );
    let patched = 0;
    for (const cycle of openCycles) {
      const season = await ctx.db.get(cycle.seasonId);
      if (!season) continue;
      const bids = await ctx.db
        .query("faAuctionBids")
        .withIndex("by_cycle_team", (q) => q.eq("cycleId", cycle._id))
        .collect();
      const contexts = new Map<Id<"seasonTeams">, DropContext>();
      for (const bid of bids) {
        if (bid.dropFpids !== undefined) continue;
        let context = contexts.get(bid.teamId);
        if (!context) {
          context = await loadDropContext(ctx, season, bid.teamId, Date.now(), [bid]);
          contexts.set(bid.teamId, context);
        }
        // The order it resolved in before: its saved order, then the rest
        // of the list, active players only.
        await ctx.db.patch(bid._id, {
          dropFpids: usableDrops(bidDropList(bid, context), context),
        });
        patched++;
      }
    }
    return { patched };
  },
});
