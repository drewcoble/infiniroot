import { v } from "convex/values";
import {
  internalMutation,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";
import { requireDraftOwner } from "../../lib/access";
import { resolveDraftType } from "../../draftType";
import { expandRosterSlots } from "../../lib/rosterSlots";
import { RELEVANT_ADP_CEILING } from "./tiers";
import { recordSnakePick } from "./snakePick";
import { loadCarriedFpids } from "./carried";
import { refreshAutopickTurn } from "./pickClock";
import {
  filledPositions,
  findNextOpenSlot,
  forfeitedPositions,
  loadSlotOverrides,
  slotKey,
  slotOwner,
} from "./pickSlots";
import {
  chooseAutopick,
  isSuperflexLeague,
  type AutopickInput,
  type AutopickRosterPick,
  type Position,
} from "./autopickMath";

// Autopick for snake/linear drafts (story 459). When a team's pick clock
// runs out (pickClock.ts's onPickClockExpired), the team goes on autopick
// and autopick drafts for it through the same write path as a pick the
// host enters (snakePick.ts's recordSnakePick). It stays on autopick -
// each later turn runs a short clock and autopicks when it ends - until
// the host turns it off or enters a pick for it (Drew: keep a team that
// missed on autopick until its manager is back). The choice itself is
// autopickMath.ts's chooseAutopick.
//
// Only drafts that run our pick clock: drafts mirrored live from Sleeper
// or Yahoo use the platform's own clock and autopick, so nothing here runs
// for them.

// Same pre-season week the draft room reads (src/constants/general.ts's
// WEEK) - no shared module across the convex/ bundler boundary.
const DRAFT_WEEK = "0";

// Designations autopick skips because the player can't play: Out and IR,
// plus PUP and suspended (Drew, Dec 22), by Sleeper's status or its short
// badge code (sleeper/client.ts's INJURY_STATUS_SHORT).
const OUT_STATUSES = new Set(["Out", "O", "IR", "PUP", "Suspended", "SUS"]);

async function autopickRow(
  ctx: QueryCtx,
  draftId: Id<"drafts">,
  teamId: Id<"seasonTeams">,
) {
  return await ctx.db
    .query("draftAutopickTeams")
    .withIndex("by_draft_team", (q) =>
      q.eq("draftId", draftId).eq("teamId", teamId),
    )
    .unique();
}

export async function isTeamOnAutopick(
  ctx: QueryCtx,
  draftId: Id<"drafts">,
  teamId: Id<"seasonTeams">,
): Promise<boolean> {
  return (await autopickRow(ctx, draftId, teamId)) !== null;
}

// Takes a team off autopick - its manager is back. True if it was on.
export async function clearTeamAutopick(
  ctx: MutationCtx,
  draftId: Id<"drafts">,
  teamId: Id<"seasonTeams">,
): Promise<boolean> {
  const row = await autopickRow(ctx, draftId, teamId);
  if (!row) return false;
  await ctx.db.delete(row._id);
  return true;
}

// Every team off autopick - the draft reopened to pre-draft, or is being
// deleted.
export async function clearDraftAutopick(
  ctx: MutationCtx,
  draftId: Id<"drafts">,
): Promise<void> {
  const rows = await ctx.db
    .query("draftAutopickTeams")
    .withIndex("by_draft_team", (q) => q.eq("draftId", draftId))
    .collect();
  for (const row of rows) await ctx.db.delete(row._id);
}

export async function putTeamOnAutopick(
  ctx: MutationCtx,
  draftId: Id<"drafts">,
  teamId: Id<"seasonTeams">,
  reason: "missed" | "host",
): Promise<void> {
  if (await autopickRow(ctx, draftId, teamId)) return;
  await ctx.db.insert("draftAutopickTeams", {
    draftId,
    teamId,
    reason,
    since: Date.now(),
  });
}

function adpFor(
  row: { adpStd: number; adpHalf: number; adpPpr: number },
  scoring: Doc<"seasons">["scoring"],
): number | undefined {
  const adp =
    scoring === "STD" ? row.adpStd : scoring === "HALF" ? row.adpHalf : row.adpPpr;
  // At or past the ceiling is the feed's "no real ADP" value.
  return adp < RELEVANT_ADP_CEILING ? adp : undefined;
}

async function espnRanks(
  ctx: QueryCtx,
  season: Doc<"seasons">,
  format: "standard" | "ppr" | "superflex",
): Promise<Map<number, number>> {
  const rows = await ctx.db
    .query("standardValues")
    .withIndex("by_platform_format_season_fpid", (q) =>
      q.eq("platform", "espn").eq("format", format).eq("season", season.year),
    )
    .collect();
  return new Map(rows.map((row) => [row.fpid, row.rank]));
}

// The consensus ranking autopick drafts from, best first: Sleeper ADP in
// the league's scoring, or ESPN's superflex ranks in a superflex or 2-QB
// league (Sleeper ADP has no superflex flavor, so QBs would sit far too
// low). Whichever source isn't primary breaks ties and orders players the
// primary doesn't rank; anyone neither ranks goes last. Never InfiniValue,
// projections or Jev. Players with no NFL team are left out.
async function consensusRanking(
  ctx: QueryCtx,
  season: Doc<"seasons">,
  superflex: boolean,
): Promise<Array<{ fpid: number; position: Position; team: string }>> {
  // The stored set only: rebuilding it here would read every projection
  // inside the autopick. The refresh keeps it current; without it there's
  // nothing to rank, and autopick says so and leaves the pick to the host.
  const set = await ctx.db
    .query("draftRoomPlayerSets")
    .withIndex("by_week", (q) => q.eq("week", DRAFT_WEEK))
    .first();
  if (!set) return [];
  const adpByFpid = new Map<number, number>();
  for (const row of set.adp) {
    const adp = adpFor(row, season.scoring);
    if (adp !== undefined) adpByFpid.set(row.fpid, adp);
  }
  const espn = await espnRanks(
    ctx,
    season,
    superflex ? "superflex" : season.scoring === "STD" ? "standard" : "ppr",
  );
  const primary = superflex ? espn : adpByFpid;
  const secondary = superflex ? adpByFpid : espn;
  const key = (fpid: number) => [
    primary.get(fpid) ?? Infinity,
    secondary.get(fpid) ?? Infinity,
    fpid,
  ];
  return set.players
    .flatMap((p) =>
      p.fpid > 0 && p.team !== null
        ? [{ fpid: p.fpid, position: p.position, team: p.team, sortKey: key(p.fpid) }]
        : [],
    )
    .sort((a, b) => {
      for (let i = 0; i < a.sortKey.length; i++) {
        const diff = a.sortKey[i]! - b.sortKey[i]!;
        if (diff !== 0 && !Number.isNaN(diff)) return diff;
      }
      return 0;
    })
    .map(({ fpid, position, team }) => ({ fpid, position, team }));
}

// NFL depth-chart starting QBs, from the QBs' own teams.
async function depthChartQbStarters(
  ctx: QueryCtx,
  nflTeams: Iterable<string>,
): Promise<Set<number> | null> {
  const starters = new Set<number>();
  for (const team of nflTeams) {
    const rows = await ctx.db
      .query("depthCharts")
      .withIndex("by_team_position", (q) => q.eq("team", team).eq("position", "QB"))
      .collect();
    const first = rows.find((row) => row.depthPosition === "QB1");
    if (first) starters.add(first.fpid);
  }
  return starters.size > 0 ? starters : null;
}

interface AutopickTurn {
  season: Doc<"seasons">;
  draft: Doc<"drafts">;
  mode: "linear" | "snake";
  teamId: Id<"seasonTeams">;
  input: AutopickInput;
}

// Everything chooseAutopick needs for the slot on the clock, or null when
// that slot isn't `turnKey` any more (a pick or undo got there first) or
// the draft isn't one autopick runs for.
async function loadAutopickTurn(
  ctx: QueryCtx,
  draftId: Id<"drafts">,
  turnKey: string,
): Promise<AutopickTurn | null> {
  const draft = await ctx.db.get(draftId);
  if (!draft || draft.status !== "in_progress" || draft.startedAt === undefined) {
    return null;
  }
  if (draft.sleeperSyncEnabled || draft.yahooSyncEnabled) return null;
  const draftOrder = draft.draftOrder;
  if (!draftOrder || draftOrder.length === 0) return null;
  const season = await ctx.db.get(draft.seasonId);
  if (!season) return null;
  const mode = resolveDraftType(season, draft);
  if (mode === "auction") return null;
  const reversalRounds = draft.reversalRounds ?? [];
  const teamCount = draftOrder.length;
  const totalRounds = expandRosterSlots(season.rosterSlots).length;

  const picks = await ctx.db
    .query("draftPicks")
    .withIndex("by_draft_sequence", (q) => q.eq("draftId", draftId))
    .collect();
  const filled = filledPositions(picks);
  const forfeited = await forfeitedPositions(
    ctx,
    draftId,
    draftOrder,
    mode,
    reversalRounds,
  );
  const next = findNextOpenSlot(teamCount, filled, forfeited);
  if (next.round > totalRounds) return null;
  if (slotKey(next.round, next.pickInRound) !== turnKey) return null;
  const overrides = await loadSlotOverrides(ctx, draftId);
  const owner = (round: number, position: number) =>
    slotOwner(draftOrder, mode, reversalRounds, overrides, round, position);
  const teamId = owner(next.round, next.pickInRound);
  if (!teamId) return null;

  const picksByTeam = new Map<Id<"seasonTeams">, AutopickRosterPick[]>();
  for (const pick of picks) {
    const list = picksByTeam.get(pick.teamId) ?? [];
    list.push({
      position: pick.position,
      ...(pick.planSlotKey !== undefined ? { planSlotKey: pick.planSlotKey } : {}),
    });
    picksByTeam.set(pick.teamId, list);
  }

  // The open slots after this one: who picks before this team's next
  // turn, and how many picks this team has left (this one included) -
  // traded picks make that differ from its open roster spots.
  let picksBeforeNextTurn = 0;
  let picksLeft = 1;
  let reachedNextTurn = false;
  const teamsAhead = new Set<Id<"seasonTeams">>();
  for (let round = next.round; round <= totalRounds; round++) {
    for (let position = 1; position <= teamCount; position++) {
      if (round === next.round && position <= next.pickInRound) continue;
      const key = slotKey(round, position);
      if (filled.has(key) || forfeited.has(key)) continue;
      const slotTeam = owner(round, position);
      if (!slotTeam) continue;
      if (slotTeam === teamId) {
        picksLeft++;
        reachedNextTurn = true;
      } else if (!reachedNextTurn) {
        picksBeforeNextTurn++;
        teamsAhead.add(slotTeam);
      }
    }
  }

  // The team's queue: the host's ordered target list, for the host's own
  // team. Draft-room tags are one list per draft (the host's prep), not
  // one per team, so other teams have no queue until leaguemates get their
  // own seats (story 460); their avoid tags don't apply either.
  const team = await ctx.db.get(teamId);
  const queue: number[] = [];
  const avoid = new Set<number>();
  if (team?.isSelf) {
    const tags = await ctx.db
      .query("draftPlayerTags")
      .withIndex("by_draft_fpid", (q) => q.eq("draftId", draftId))
      .collect();
    for (const tag of tags.filter((t) => t.tag === "target").sort(
      (a, b) => (a.order ?? Infinity) - (b.order ?? Infinity),
    )) {
      queue.push(tag.fpid);
    }
    for (const tag of tags) if (tag.tag === "avoid") avoid.add(tag.fpid);
  }

  const superflex = isSuperflexLeague(season);
  const ranked = await consensusRanking(ctx, season, superflex);
  const positionByFpid = new Map<number, Position>();
  for (const player of ranked) positionByFpid.set(player.fpid, player.position);
  for (const pick of picks) positionByFpid.set(pick.fpid, pick.position);
  for (const fpid of queue) {
    if (positionByFpid.has(fpid)) continue;
    const player = await ctx.db
      .query("players")
      .withIndex("by_fpid", (q) => q.eq("fpid", fpid))
      .first();
    if (player) positionByFpid.set(fpid, player.position);
  }

  // A dynasty team's carried-over players (story 477) can't be drafted.
  const unavailable = await loadCarriedFpids(ctx, season);
  const injured = await ctx.db.query("injuryStatuses").collect();
  for (const row of injured) {
    if (OUT_STATUSES.has(row.status) || OUT_STATUSES.has(row.statusShort)) {
      unavailable.add(row.fpid);
    }
  }

  const qbTeams = new Set(
    ranked.filter((p) => p.position === "QB").map((p) => p.team),
  );
  const qbStarters = await depthChartQbStarters(ctx, qbTeams);

  return {
    season,
    draft,
    mode,
    teamId,
    input: {
      league: {
        rosterSlots: season.rosterSlots,
        flexPositions: season.flexPositions,
        superflexPositions: season.superflexPositions,
        teamCount,
      },
      ranked,
      drafted: new Set(picks.map((pick) => pick.fpid)),
      unavailable,
      avoid,
      picksLeft,
      teamPicks: picksByTeam.get(teamId) ?? [],
      queue,
      positionByFpid,
      picksBeforeNextTurn,
      teamsBeforeNextTurn: [...teamsAhead]
        .filter((id) => id !== teamId)
        .map((id) => picksByTeam.get(id) ?? []),
      qbStarters,
      // Every other team in the draft, picks or not (story 561).
      otherTeams: [...new Set(draftOrder)]
        .filter((id) => id !== teamId)
        .map((id) => picksByTeam.get(id) ?? []),
    },
  };
}

// Autopicks for the team on the clock in `turnKey`. Returns the new pick,
// or null when there's nothing to do - the slot already moved on, or no
// player is left to rank (no stored player set).
export async function runAutopick(
  ctx: MutationCtx,
  draftId: Id<"drafts">,
  turnKey: string,
): Promise<Id<"draftPicks"> | null> {
  const turn = await loadAutopickTurn(ctx, draftId, turnKey);
  if (!turn) return null;
  // A ranked player missing from the players table (it shouldn't happen -
  // the room's player set comes from the same sync) would make the pick
  // write throw, so check first and skip.
  let input = turn.input;
  for (let attempt = 0; attempt < 10; attempt++) {
    const choice = chooseAutopick(input);
    if (!choice) break;
    const player = await ctx.db
      .query("players")
      .withIndex("by_fpid", (q) => q.eq("fpid", choice.fpid))
      .first();
    if (!player) {
      input = {
        ...input,
        queue: input.queue.filter((fpid) => fpid !== choice.fpid),
        ranked: input.ranked.filter((p) => p.fpid !== choice.fpid),
      };
      continue;
    }
    return await recordSnakePick(ctx, {
      season: turn.season,
      draft: turn.draft,
      draftType: turn.mode,
      teamId: turn.teamId,
      fpid: choice.fpid,
      isAutopick: true,
    });
  }
  console.warn(`Autopick found no player: draft ${draftId}, slot ${turnKey}`);
  return null;
}

// Scheduled by pickClock.ts when a turn's time is up, in a transaction of
// its own so a failure here never undoes the expiry. Does nothing unless
// that turn is still the one on the clock and still expired (the host may
// have picked in between).
export const autopickExpiredTurn = internalMutation({
  args: { draftId: v.id("drafts"), turnKey: v.string() },
  handler: async (ctx, args) => {
    const clock = await ctx.db
      .query("draftClocks")
      .withIndex("by_draft", (q) => q.eq("draftId", args.draftId))
      .unique();
    if (!clock || clock.turnKey !== args.turnKey) return null;
    if (clock.state.status !== "expired") return null;
    await runAutopick(ctx, args.draftId, args.turnKey);
    return null;
  },
});

// The teams on autopick, for the draft room.
export const listAutopickTeams = query({
  args: { seasonId: v.id("seasons") },
  handler: async (ctx, args) => {
    const { draft } = await requireDraftOwner(ctx, args.seasonId);
    const rows = await ctx.db
      .query("draftAutopickTeams")
      .withIndex("by_draft_team", (q) => q.eq("draftId", draft._id))
      .collect();
    return rows.map((row) => ({ teamId: row.teamId, reason: row.reason }));
  },
});

// The host turns a team's autopick on (a manager left) or off (the
// manager is back). If that team is on the clock, its turn restarts: a
// short autopick clock when turning on, a full clock when turning off.
export const setTeamAutopick = mutation({
  args: {
    seasonId: v.id("seasons"),
    teamId: v.id("seasonTeams"),
    enabled: v.boolean(),
  },
  handler: async (ctx, args) => {
    const { draft } = await requireDraftOwner(ctx, args.seasonId);
    const team = await ctx.db.get(args.teamId);
    if (!team || team.seasonId !== args.seasonId) {
      throw new Error("Team not found in this draft.");
    }
    if (args.enabled) {
      await putTeamOnAutopick(ctx, draft._id, args.teamId, "host");
    } else {
      await clearTeamAutopick(ctx, draft._id, args.teamId);
    }
    await refreshAutopickTurn(ctx, draft._id);
    return null;
  },
});
