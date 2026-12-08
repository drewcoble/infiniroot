import { inBracketOrder, seedSlotOrder } from "@playoffRules/evaluate";
import { grandFinalWeekCounts, rumbleWeekCounts } from "@playoffRules/doubleElim";
import { serpentineSchedule } from "@playoffRules/serpentine";
import { stageWeeks, type PlayoffFormat, type Stage, type TeamSource } from "@playoffRules/format";

// A format as a seeds-only sketch for the settings preview: each stage's
// weeks as columns of games ("1 vs 8", "2 · bye"), no teams or scores.

export interface PreviewGame {
  // A seed label, or null for a side not known yet (a game's winner).
  sides: [string | null, string | null];
  // The first side sits out this round.
  bye?: boolean;
  // The game that crowns the league champion.
  championship?: boolean;
  // Shown inside a game whose sides aren't known, e.g. "Final".
  label?: string;
}

export interface PreviewColumn {
  weeks: number[];
  games: PreviewGame[];
  // A seeded group stage in one column: its groups' seeds instead of games,
  // each of `weeks` its own round.
  groups?: { name: string; seeds: string[] }[];
  note?: string;
}

export interface PreviewStage {
  id: string;
  name: string;
  columns: PreviewColumn[];
  // One line under the stage, e.g. what "G1" means.
  caption?: string;
  // A single-elimination tree: each column half the last, so each game
  // sits level between the two it comes from.
  tree?: boolean;
  // A double elimination, drawn as winners and losers rows instead of
  // `columns` (which then only carry its weeks).
  doubleElim?: DoubleElimPreview;
}

export interface DoubleElimPreview {
  weeks: number[];
  // Per bracket week, each side's games.
  winners: PreviewGame[][];
  losers: PreviewGame[][];
  // The InfiniRumble - null when it ends in a grand final.
  // `unbeaten` of its `teams` come from the winners' side.
  rumble: { week: number; teams: number; unbeaten: number } | null;
  finalWeek: number;
  final: PreviewGame;
  // Under the final, e.g. "*if needed".
  finalNote?: string;
}

// How many teams a source brings, and their labels in stage-seed order.
function sourceLabels(
  source: TeamSource,
  format: PlayoffFormat,
  teamCount: number,
  sizes: Map<string, number>,
): { labels: string[]; legend?: string } {
  const numbered = (prefix: string, count: number) =>
    Array.from({ length: count }, (_, i) => (count === 1 ? prefix : `${prefix}${i + 1}`));
  switch (source.from) {
    case "seeds":
      return {
        labels: Array.from(
          { length: source.lastSeed - source.firstSeed + 1 },
          (_, i) => `${source.firstSeed + i}`,
        ),
      };
    case "pointsLeaders":
    case "wildcards":
      return { labels: numbered("WC", source.count), legend: "WC = points wildcard" };
    case "advancers": {
      const from = format.stages.find((s) => s.id === source.stageId);
      if (from?.kind === "groups" && source.place !== undefined) {
        const prefix = source.place === 1 ? "W" : "R";
        const noun = source.place === 1 ? "group winner" : "runner-up";
        return {
          labels: numbered(prefix, from.groupCount),
          legend: `${prefix} = ${noun}, by seed`,
        };
      }
      const count =
        from?.kind === "groups"
          ? from.groupCount * from.advancePerGroup
          : from?.kind === "points"
            ? from.advance
            : 1;
      return { labels: numbered("G", count), legend: "G = group winner, by seed" };
    }
    case "eliminated":
      return { labels: numbered("E", Math.max(0, (sizes.get(source.stageId) ?? 1) - 1)) };
    case "nonEntrants": {
      const inStage = sizes.get(source.stageId) ?? 0;
      return {
        labels: Array.from({ length: teamCount - inStage }, (_, i) => `${inStage + i + 1}`),
      };
    }
  }
}

function bracketColumns(
  stage: Extract<Stage, { kind: "bracket" }>,
  labels: string[],
): PreviewColumn[] {
  const roundCount = stage.roundWeeks.length;
  // A slot is a seed, a game's winner still to come (label null), or a bye.
  type Slot = { bye: true } | { bye: false; label: string | null };
  let slots: Slot[] = seedSlotOrder(2 ** roundCount).map((seed) => {
    const label = labels[seed - 1];
    return label === undefined ? { bye: true } : { bye: false, label };
  });
  const columns: PreviewColumn[] = [];
  for (let round = 1; round <= roundCount; round++) {
    const reseeded = stage.reseed && round > 1;
    const games: PreviewGame[] = [];
    const next: Slot[] = [];
    for (let i = 0; i < slots.length; i += 2) {
      const a = slots[i] ?? { bye: true };
      const b = slots[i + 1] ?? { bye: true };
      if (a.bye || b.bye) {
        const team = a.bye ? b : a;
        if (!team.bye && round === 1) games.push({ sides: [team.label, null], bye: true });
        next.push(team);
        continue;
      }
      games.push({ sides: reseeded ? [null, null] : [a.label, b.label] });
      next.push({ bye: false, label: null });
    }
    columns.push({
      weeks: stage.roundWeeks[round - 1] ?? [],
      games,
      ...(reseeded && round === 2 ? { note: "Reseeded" } : {}),
    });
    slots = next;
  }
  return columns;
}

// The grand-final version: a seeded winners bracket (round 1's seeds, then
// blanks), the losers bracket's games week by week, then the final.
function grandFinalPreview(
  stage: Extract<Stage, { kind: "doubleElim" }>,
  labels: string[],
): DoubleElimPreview {
  const size = labels.length;
  const blank = (count: number): PreviewGame[] =>
    Array.from({ length: count }, (): PreviewGame => ({ sides: [null, null] }));
  const order = seedSlotOrder(size);
  const counts = grandFinalWeekCounts(size);
  const winners = stage.weeks.map((_, i): PreviewGame[] => {
    if (i > 0) return blank(counts[i]?.winners ?? 0);
    return Array.from({ length: size / 2 }, (_, g) => ({
      sides: [labels[order[2 * g]! - 1] ?? null, labels[order[2 * g + 1]! - 1] ?? null],
    }));
  });
  return {
    weeks: stage.weeks,
    winners,
    losers: stage.weeks.map((_, i) => blank(counts[i]?.losers ?? 0)),
    rumble: null,
    finalWeek: stage.finalWeek,
    final: { sides: [null, null], championship: true, label: "Final" },
  };
}

// The InfiniRumble: the unbeaten side's seeded bracket (or, reseeded,
// best seed vs worst each week) and the once-beaten side pairing off
// best vs worst, the best sitting out an odd field; only week 1's seeds
// are known.
function doubleElimPreview(
  stage: Extract<Stage, { kind: "doubleElim" }>,
  labels: string[],
): DoubleElimPreview {
  if (stage.ending === "grandFinal") return grandFinalPreview(stage, labels);
  const reseed = stage.reseed ?? false;
  const counts = rumbleWeekCounts(labels.length, stage.weeks.length, reseed);
  const blanks = (games: number, byes: number): PreviewGame[] => [
    ...Array.from({ length: byes }, (): PreviewGame => ({ sides: [null, null], bye: true })),
    ...Array.from({ length: games }, (): PreviewGame => ({ sides: [null, null] })),
  ];
  const winners: PreviewGame[][] = [];
  const losers: PreviewGame[][] = [];
  let unbeaten = labels.length;
  let onceBeaten = 0;
  counts.weeks.forEach((count, i) => {
    if (i > 0) {
      winners.push(blanks(count.winners, unbeaten - 2 * count.winners));
    } else if (reseed) {
      const field = [...labels];
      const bye: PreviewGame[] =
        field.length % 2 === 1 ? [{ sides: [field.shift()!, null], bye: true }] : [];
      const pairs: PreviewGame[] = [];
      while (field.length >= 2) pairs.push({ sides: [field.shift()!, field.pop()!] });
      // In a bracket's order, as the engine lists them.
      winners.push([...bye, ...inBracketOrder(pairs)]);
    } else {
      // The seeded bracket's slots, byes in place.
      const order = seedSlotOrder(2 ** Math.ceil(Math.log2(labels.length)));
      winners.push(
        Array.from({ length: order.length / 2 }, (_, g): PreviewGame => {
          const a = labels[order[2 * g]! - 1] ?? null;
          const b = labels[order[2 * g + 1]! - 1] ?? null;
          return a !== null && b !== null ? { sides: [a, b] } : { sides: [a ?? b, null], bye: true };
        }),
      );
    }
    losers.push(blanks(count.losers, onceBeaten - 2 * count.losers));
    unbeaten -= count.winners;
    onceBeaten += count.winners - count.losers;
  });
  return {
    weeks: stage.weeks,
    winners,
    losers,
    rumble: { week: stage.rumbleWeek, teams: counts.unbeaten + counts.onceBeaten, unbeaten: counts.unbeaten },
    finalWeek: stage.finalWeek,
    final: { sides: [null, null], championship: true },
    finalNote: "*if needed",
  };
}

function groupColumns(
  stage: Extract<Stage, { kind: "groups" }>,
  format: PlayoffFormat,
  entrantCount: number,
): { columns: PreviewColumn[]; caption?: string } {
  const formation = stage.formation;
  const letters = Array.from({ length: stage.groupCount }, (_, g) => String.fromCharCode(65 + g));
  if (formation.kind === "serpentine") {
    // The real seeded groups (the engine's own deal, on the seed labels)
    // in one column across the stage's weeks.
    const seeds = Array.from({ length: entrantCount }, (_, i) => `${i + 1}`);
    const groups = serpentineSchedule(stage.groupCount, seeds, stage.weeks);
    return {
      columns: [
        {
          weeks: stage.weeks,
          games: [],
          groups: groups.map((group, g) => ({
            name: letters[g] ?? "",
            seeds: group.teamIds,
          })),
        },
      ],
    };
  }
  const tier = format.tiers.find((t) => t.name === formation.drafterTier);
  const heads = letters.map((_, g) => `${(tier?.firstSeed ?? 1) + g}`);
  const column = (week: number, rival: string): PreviewColumn => ({
    weeks: [week],
    games: heads.map((head) => ({ sides: [head, rival] })),
  });
  return {
    columns: [
      ...formation.draftWeeks.map((week) => column(week, "pick")),
      ...formation.rematchWeeks.map((week) => column(week, "rematch")),
    ],
    caption: `${formation.drafterTier} teams draft their group's opponents and weeks`,
  };
}

// Marks the championship stage's last game - the title game.
function markChampionship(stages: PreviewStage[], championshipStageId: string): PreviewStage[] {
  return stages.map((stage) => {
    const last = stage.columns[stage.columns.length - 1];
    if (stage.id !== championshipStageId || !last || last.games.length !== 1) return stage;
    const columns = stage.columns.slice(0, -1);
    const games = last.games.map((game) => ({ ...game, championship: true }));
    return { ...stage, columns: [...columns, { ...last, games }] };
  });
}

export function previewFormat(format: PlayoffFormat, teamCount: number): PreviewStage[] {
  return markChampionship(stagePreviews(format, teamCount), format.championshipStageId);
}

function stagePreviews(format: PlayoffFormat, teamCount: number): PreviewStage[] {
  const sizes = new Map<string, number>();
  return format.stages.map((stage) => {
    const sources = stage.entrants.map((source) =>
      sourceLabels(source, format, teamCount, sizes),
    );
    const labels = sources.flatMap((source) => source.labels);
    sizes.set(stage.id, labels.length);
    const legends = [...new Set(sources.flatMap((source) => source.legend ?? []))];
    const legend = legends.length ? legends.join(" · ") : undefined;
    switch (stage.kind) {
      case "bracket":
        return {
          id: stage.id,
          name: stage.name,
          columns: bracketColumns(stage, labels),
          tree: true,
          ...(legend ? { caption: legend } : {}),
        };
      case "doubleElim":
        return {
          id: stage.id,
          name: stage.name,
          columns: stageWeeks(stage).map((week) => ({
            weeks: [week],
            games: [],
          })),
          doubleElim: doubleElimPreview(stage, labels),
        };
      case "groups": {
        const { columns, caption } = groupColumns(stage, format, labels.length);
        return { id: stage.id, name: stage.name, columns, ...(caption ? { caption } : {}) };
      }
      case "points":
        return {
          id: stage.id,
          name: stage.name,
          columns: [
            {
              weeks: stage.weeks,
              games: [],
              note: `Top ${stage.advance} of ${labels.length} advance`,
            },
          ],
        };
    }
  });
}
