import { evaluate, type SeasonInput } from "@playoffRules/evaluate";
import type { PlayoffFormat } from "@playoffRules/format";
import { lastFormatWeek } from "./engineInput";

// Monte Carlo playoff odds: every unplayed week is drawn around each team's
// projection, the whole format is played out, and the outcomes tallied.
// Undecided matchup-draft picks go to the drafter's weakest option.

// A team's weekly score spread as a share of its projection - the same
// figure infinileague's projected standings use.
const SCORE_SD_SHARE = 0.2;

export interface TeamOdds {
  teamId: string;
  // Averages over every run - the projected final regular season.
  wins: number;
  losses: number;
  pointsFor: number;
  seed: number;
  // Chance of finishing in each tier.
  tiers: Record<string, number>;
  // Chance of playing in the championship stage, and of winning it.
  playoffs: number;
  title: number;
}

// Each group's key game: the unplayed one whose winner swings some team in
// the group's playoff chance (reaching the championship stage - for an
// InfiniCup, the knockout, wildcards included) the most - if by at least
// this much. Relative, not a fixed bar: a league whose wildcard runs on
// season points can be mostly settled with every group game still open.
const KEY_GAME_SWING = 0.15;
// ...among games each side wins in at least this share of runs: a real
// contest, not a good team that only goes out on an upset by a bad one.
const KEY_GAME_MIN_SHARE = 0.3;

export interface OddsResult {
  teams: TeamOdds[];
  // Unplayed group games whose winner looks decisive, by keyGameId.
  keyGames: string[];
}

// A group game by its weeks and teams - the same across runs, unlike the
// engine's game ids, which follow the order its groups were drafted in.
export function keyGameId(weeks: number[], teamIds: (string | null)[]): string {
  return `${weeks.join(",")}:${[...teamIds].sort().join(",")}`;
}

export interface OddsRequest {
  format: PlayoffFormat;
  input: SeasonInput;
  // teamId -> week -> projected points, this week on.
  projected: Record<string, Record<number, number>>;
  runs: number;
}

// FNV-1a over the request, so the same data always seeds the same runs:
// the odds hold still between visits and move only when the data does.
function hashSeed(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

// mulberry32: a small seeded uniform generator in [0, 1).
function seededRandom(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function normal(random: () => number): number {
  let u = 0;
  while (u === 0) u = random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * random());
}

export function simulateOdds({ format, input, projected, runs }: OddsRequest): OddsResult {
  const random = seededRandom(hashSeed(JSON.stringify([format, input, projected, runs])));
  const lastWeek = lastFormatWeek(format);
  const firstOpen = input.finalThroughWeek + 1;

  // Each team's mean for every open week: its projection (never below the
  // points it already has live), else its average so far.
  const means = new Map<string, Record<number, number>>();
  const strength: Record<string, number> = {};
  for (const teamId of input.teamIds) {
    const played = Object.entries(input.points[teamId] ?? {})
      .filter(([week]) => Number(week) < firstOpen)
      .map(([, points]) => points);
    const average = played.length ? played.reduce((a, b) => a + b, 0) / played.length : 100;
    const byWeek: Record<number, number> = {};
    for (let week = firstOpen; week <= lastWeek; week++) {
      const projection = projected[teamId]?.[week] ?? average;
      byWeek[week] = Math.max(projection, input.points[teamId]?.[week] ?? 0);
    }
    means.set(teamId, byWeek);
    strength[teamId] = Object.values(byWeek).reduce((a, b) => a + b, 0) || average;
  }

  // Every group game not final yet with both teams known, and its group's
  // teams - per side won, how often each of them made the playoffs.
  const now = evaluate(format, input);
  type Tracked = {
    teamIds: string[];
    wins: [number, number];
    advanced: [Map<string, number>, Map<string, number>];
  };
  const open = new Map<string, Tracked>();
  for (const stage of format.stages) {
    if (stage.kind !== "groups") continue;
    for (const group of now.stages[stage.id]?.groups ?? []) {
      for (const game of group.games) {
        if (game.final || game.teamIds.includes(null)) continue;
        open.set(keyGameId(game.weeks, game.teamIds), {
          teamIds: group.teamIds,
          wins: [0, 0],
          advanced: [new Map(), new Map()],
        });
      }
    }
  }

  const championship = format.stages.find((s) => s.id === format.championshipStageId);
  const tally = new Map(
    input.teamIds.map((teamId) => [
      teamId,
      {
        wins: 0,
        losses: 0,
        pointsFor: 0,
        seed: 0,
        tiers: {} as Record<string, number>,
        playoffs: 0,
        title: 0,
      },
    ]),
  );

  for (let run = 0; run < runs; run++) {
    const points: Record<string, Record<number, number>> = {};
    for (const teamId of input.teamIds) {
      const sampled = { ...input.points[teamId] };
      for (const [week, mean] of Object.entries(means.get(teamId)!)) {
        sampled[Number(week)] = Math.max(0, mean + normal(random) * SCORE_SD_SHARE * mean);
      }
      points[teamId] = sampled;
    }
    const state = evaluate(format, {
      ...input,
      points,
      finalThroughWeek: lastWeek,
      autoPick: { strength },
    });
    for (const row of state.standings) {
      const t = tally.get(row.teamId)!;
      t.wins += row.wins;
      t.losses += row.losses;
      t.pointsFor += row.pointsFor;
      t.seed += row.seed;
      if (row.tier) t.tiers[row.tier] = (t.tiers[row.tier] ?? 0) + 1;
    }
    for (const teamId of (championship && state.stages[championship.id]?.entrants) ?? []) {
      tally.get(teamId)!.playoffs++;
    }
    if (state.championId) tally.get(state.championId)!.title++;
    const made = (championship && state.stages[championship.id]?.entrants) ?? [];
    for (const stage of format.stages) {
      if (stage.kind !== "groups") continue;
      for (const group of state.stages[stage.id]?.groups ?? []) {
        for (const game of group.games) {
          const tracked = open.get(keyGameId(game.weeks, game.teamIds));
          if (!tracked || game.winnerId === null) continue;
          // Sides in sorted order, as in the id.
          const side = [...game.teamIds].sort().indexOf(game.winnerId) as 0 | 1;
          tracked.wins[side]++;
          for (const teamId of made) {
            tracked.advanced[side].set(teamId, (tracked.advanced[side].get(teamId) ?? 0) + 1);
          }
        }
      }
    }
  }

  // The biggest swing per group (by its teams), then each group's top game.
  const best = new Map<string, { id: string; swing: number }>();
  for (const [id, { teamIds, wins, advanced }] of open) {
    if (Math.min(...wins) < KEY_GAME_MIN_SHARE * runs) continue;
    const swing = Math.max(
      ...teamIds.map((teamId) =>
        Math.abs(
          (advanced[0].get(teamId) ?? 0) / wins[0] - (advanced[1].get(teamId) ?? 0) / wins[1],
        ),
      ),
    );
    const group = teamIds.join(",");
    if (swing >= KEY_GAME_SWING && swing > (best.get(group)?.swing ?? 0)) {
      best.set(group, { id, swing });
    }
  }
  const keyGames = [...best.values()].map((game) => game.id);

  const teams = [...tally].map(([teamId, t]) => ({
    teamId,
    wins: t.wins / runs,
    losses: t.losses / runs,
    pointsFor: t.pointsFor / runs,
    seed: t.seed / runs,
    tiers: Object.fromEntries(Object.entries(t.tiers).map(([tier, n]) => [tier, n / runs])),
    playoffs: t.playoffs / runs,
    title: t.title / runs,
  }));
  return { teams, keyGames };
}
