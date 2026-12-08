import type { PlayoffFormat, Stage, TeamSource, Tiebreaker } from "@playoffRules/format";
import { roundRobinWeeks } from "@playoffRules/serpentine";
import { stageWeeks } from "./bracketView";

// A format in plain lines for the Rules page - one per part: regular
// season, tiers, then each stage.

function weekRange(weeks: number[]): string {
  const sorted = [...weeks].sort((a, b) => a - b);
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  if (first === undefined || last === undefined) return "";
  return first === last ? `week ${first}` : `weeks ${first}-${last}`;
}

function seedRange(first: number, last: number): string {
  return first === last ? `seed ${first}` : `seeds ${first}-${last}`;
}

function tiebreakerText(rule: Tiebreaker): string {
  switch (rule.kind) {
    case "winPct":
      return "record";
    case "pointsFor":
      return `points (weeks ${rule.fromWeek}-${rule.toWeek})`;
    case "pointsAgainst":
      return "fewest points against";
    case "headToHead":
      return "head-to-head";
    case "seed":
      return "seed";
  }
}

function sourceText(source: TeamSource, names: Map<string, string>): string {
  const stage = (id: string) => names.get(id) ?? id;
  switch (source.from) {
    case "seeds":
      return seedRange(source.firstSeed, source.lastSeed);
    case "advancers":
      return source.place === undefined
        ? `${stage(source.stageId)} winners`
        : `${stage(source.stageId)} ${source.place === 1 ? "winners" : "runners-up"}`;
    case "eliminated":
      return `everyone out of the ${stage(source.stageId)}`;
    case "nonEntrants":
      return `everyone outside the ${stage(source.stageId)}`;
    case "pointsLeaders":
    case "wildcards": {
      const noun = source.count === 1 ? "wildcard" : "wildcards";
      return `${source.count} points ${noun} (weeks ${source.fromWeek}-${source.toWeek})`;
    }
  }
}

// Teams a stage takes straight from the seeds - enough to size its groups.
function stageEntrantCount(stage: Stage): number {
  return stage.entrants.reduce(
    (count, source) =>
      count + (source.from === "seeds" ? source.lastSeed - source.firstSeed + 1 : 0),
    0,
  );
}

function stageText(stage: Stage, format: PlayoffFormat, names: Map<string, string>): string {
  const when = weekRange(stageWeeks(stage));
  const from = stage.entrants.map((source) => sourceText(source, names)).join(" + ");
  const tierBonus = Object.entries(stage.bonus?.byTier ?? {});
  const bonus = tierBonus.length
    ? ` Weekly bonus ${format.tiers
        .map((tier) => `${tier.name} +${stage.bonus?.byTier?.[tier.name] ?? 0}`)
        .join(" · ")}.`
    : "";
  switch (stage.kind) {
    case "groups": {
      const formation = stage.formation;
      // Seeded: a round robin, best seed vs worst first; weeks past it
      // replay it from the top (a group of four's seeded rematch).
      const size = Math.ceil(stageEntrantCount(stage) / stage.groupCount);
      const fullRound = roundRobinWeeks(size);
      const rematch = stage.weeks.slice(fullRound);
      let formed = "seeded by regular-season finish, round robin";
      if (rematch.length) formed += `, then a ${weekRange(rematch)} rematch`;
      if (formation.kind === "matchupDraft") {
        formed = `${formation.drafterTier} teams draft their groups`;
        formed += ` (${weekRange(formation.draftWeeks)})`;
        if (formation.rematchWeeks.length) {
          formed += `, then pick a ${weekRange(formation.rematchWeeks)} rematch`;
        }
      }
      const advance =
        stage.advancePerGroup === 1
          ? "Group winners advance"
          : `Top ${stage.advancePerGroup} advance`;
      return (
        `${stage.name} (${when}): ${from} in ${stage.groupCount} groups; ${formed}.` +
        `${bonus} ${advance}.`
      );
    }
    case "bracket": {
      const seeded = stage.reseed ? " Reseeded each round." : "";
      const multiWeek = stage.roundWeeks.some((weeks) => weeks.length > 1)
        ? " Rounds are two weeks."
        : "";
      const bowl = stage.loserAdvances ? " Losers advance." : "";
      const seedBonus = Object.entries(stage.bonus?.bySeedRound ?? {})
        .map(([seed, perRound]) => `#${seed} ${perRound.map((b) => `+${b}`).join("/")}`)
        .join(", ");
      const bonusText = seedBonus ? ` Seed bonus by round: ${seedBonus}.` : "";
      return `${stage.name} (${when}): ${from}.${seeded}${multiWeek}${bowl}${bonusText}${bonus}`;
    }
    case "points":
      return `${stage.name} (${when}): ${from}; top ${stage.advance} in points advance.${bonus}`;
    case "doubleElim": {
      const reseedText = stage.reseed ? " The winners bracket reseeds each round." : "";
      if (stage.ending === "grandFinal") {
        const bonusText = stage.finalBonus
          ? `, the winners bracket champion +${stage.finalBonus}`
          : "";
        return (
          `${stage.name} (${weekRange(stage.weeks)}): ${from}. Two losses and you're out; ` +
          `winners and losers brackets, then the two champions meet in week ` +
          `${stage.finalWeek}${bonusText}.${reseedText}${bonus}`
        );
      }
      return (
        `${stage.name} (${weekRange(stage.weeks)}): ${from}. Two losses and you're out; ` +
        (stage.reseed
          ? "each week, best seed plays worst. "
          : "the unbeaten play a seeded bracket; the once-beaten pair off best seed vs " +
            "worst. ") +
        `InfiniRumble week ${stage.rumbleWeek}: everyone left plays, top score wins - ` +
        "the last unbeaten team is champion if it's them, otherwise the Rumble winner " +
        `plays them in week ${stage.finalWeek}.${bonus}`
      );
    }
  }
}

export function describeFormat(format: PlayoffFormat): string[] {
  const names = new Map(format.stages.map((stage) => [stage.id, stage.name]));
  const lines = [
    `Regular season: weeks 1-${format.regularSeasonEndWeek}, seeded by ` +
      `${format.seeding.map(tiebreakerText).join(", then ")}.`,
  ];
  if (format.tiers.length) {
    lines.push(
      "Tiers: " +
        format.tiers.map((t) => `${t.name} ${seedRange(t.firstSeed, t.lastSeed)}`).join(" · ") +
        ".",
    );
  }
  for (const stage of format.stages) lines.push(stageText(stage, format, names));
  return lines;
}
