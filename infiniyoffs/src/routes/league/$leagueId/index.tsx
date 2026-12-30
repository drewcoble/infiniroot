import { Fragment, useMemo, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { Alert, Center, Loader, Stack, Text } from "@mantine/core";
import { evaluate, type Standing } from "@playoffRules/evaluate";
import type { PlayoffFormat } from "@playoffRules/format";
import { GlassSectionDivider } from "@shared/glass/GlassSectionDivider";
import { GlassSegmented } from "@shared/glass/GlassSegmented";
import classes from "@shared/glass/GlassMatchupCard.module.css";
import { pillStyle } from "@shared/glass/pills";
import { TeamRow } from "../../../components/TeamRow";
import { TierPill } from "../../../components/TierPill";
import { currentInput } from "../../../lib/engineInput";
import type { TeamOdds } from "../../../lib/odds";
import { useSeasonData, type SeasonData } from "../../../lib/seasonData";
import { playoffStatuses, type PlayoffStatus } from "../../../lib/playoffStatus";
import { useOdds } from "../../../lib/useOdds";
import { CARD_GAP } from "@shared/glass/GlassSlot";

export const Route = createFileRoute("/league/$leagueId/")({
  component: PicturePage,
});

type View = "now" | "projected";

function percent(p: number | undefined): string {
  if (p === undefined) return "—";
  if (p > 0 && p < 0.005) return "<1%";
  if (p < 1 && p >= 0.995) return ">99%";
  return `${Math.round(p * 100)}%`;
}

// Where the playoff line falls in plain standings: the last seed the
// championship stage takes straight from the regular season.
function playoffLine(format: PlayoffFormat): number | null {
  const stage = format.stages.find((s) => s.id === format.championshipStageId);
  const seeds = stage?.entrants.find((source) => source.from === "seeds");
  return seeds?.from === "seeds" ? seeds.lastSeed : null;
}

function tierForSeed(format: PlayoffFormat, seed: number): string | null {
  return format.tiers.find((t) => seed >= t.firstSeed && seed <= t.lastSeed)?.name ?? null;
}

// The playoff picture: standings now (or projected to the end of the
// regular season), split by tier or the playoff line, with each team's
// odds from simulating the rest of the season through the league's format.
function PicturePage() {
  const { data, error, rules, format } = useSeasonData();
  const [view, setView] = useState<View>("now");

  const state = useMemo(
    () => (data && format ? evaluate(format, currentInput(data, format, rules)) : undefined),
    [data, format, rules],
  );
  const oddsRequest = useMemo(
    () =>
      data && format
        ? { format, input: currentInput(data, format, rules), projected: data.projected }
        : null,
    [data, format, rules],
  );
  const odds = useOdds(oddsRequest)?.teams;

  if (error) return <Alert color="red">{error}</Alert>;
  if (!data || format === undefined || !state) {
    return (
      <Center py="xl">
        <Loader />
      </Center>
    );
  }
  if (format === null) {
    return <Text c="dimmed">This league doesn't have playoffs.</Text>;
  }

  const oddsByTeam = new Map(odds?.map((o) => [o.teamId, o]));
  // Seeds final (the regular season over, or set by hand): who's still
  // alive and their title odds, instead of playoff odds.
  const statuses = playoffStatuses(format, state);
  if (statuses) {
    return (
      <Stack gap="md">
        <span className={classes.sectionLabel}>
          {state.championId ? "Playoffs final" : `Playoffs · Week ${data.currentWeek}`}
        </span>
        <PlayoffList
          data={data}
          format={format}
          standings={state.standings}
          statuses={statuses}
          oddsByTeam={oddsByTeam}
          championshipSet={Boolean(state.stages[format.championshipStageId]?.entrants)}
        />
      </Stack>
    );
  }
  const regularSeasonLeft = format.regularSeasonEndWeek - data.finalThroughWeek;
  const showProjected = regularSeasonLeft > 0 && view === "projected";

  return (
    <Stack gap="md">
      {regularSeasonLeft > 0 && (
        <GlassSegmented
          label="Standings"
          value={view}
          onChange={setView}
          options={[
            { value: "now", label: "Now" },
            { value: "projected", label: "Projected" },
          ]}
        />
      )}
      <span className={classes.sectionLabel}>
        {regularSeasonLeft > 0
          ? `Week ${data.currentWeek} · ${regularSeasonLeft} regular-season ` +
            (regularSeasonLeft === 1 ? "week left" : "weeks left")
          : "Regular season final"}
      </span>
      {showProjected ? (
        <ProjectedList data={data} format={format} odds={odds} standings={state.standings} />
      ) : (
        <NowList data={data} format={format} oddsByTeam={oddsByTeam} standings={state.standings} />
      )}
    </Stack>
  );
}

interface ListRow {
  teamId: string;
  rank: number;
  primary: string;
  secondaryLeft: string;
  odds: TeamOdds | undefined;
  stats: { label: string; items: { label: string; value: string }[] }[];
}

function Rows({
  rows,
  data,
  format,
}: {
  rows: ListRow[];
  data: SeasonData;
  format: PlayoffFormat;
}) {
  const teamById = new Map<string, SeasonData["teams"][number]>(
    data.teams.map((team) => [team.teamId, team]),
  );
  const line = format.tiers.length === 0 ? playoffLine(format) : null;
  return (
    <Stack gap={CARD_GAP}>
      {rows.map((row) => {
        const team = teamById.get(row.teamId);
        const tier = tierForSeed(format, row.rank);
        const tierIndex = format.tiers.findIndex((t) => t.name === tier);
        const startsTier = format.tiers[tierIndex]?.firstSeed === row.rank;
        const odds = row.odds;
        const oddsLine = odds ? `${percent(odds.playoffs)} playoffs` : "";
        return (
          <Fragment key={row.teamId}>
            {startsTier && <GlassSectionDivider label={`${tier} tier`} />}
            {line !== null && row.rank === line + 1 && (
              <GlassSectionDivider label="Outside the playoffs" />
            )}
            <TeamRow
              data={{
                teamId: row.teamId,
                name: team?.name ?? "Unknown team",
                rank: row.rank,
                isMine: team?.isMine ?? false,
                ...(tier ? { nameBadges: <TierPill format={format} tier={tier} /> } : {}),
                primary: row.primary,
                secondaryLeft: <span className="num">{row.secondaryLeft}</span>,
                secondaryRight: <span className="num">{oddsLine}</span>,
                summary: [row.secondaryLeft, oddsLine].filter(Boolean).join(", "),
                stats: [
                  ...row.stats,
                  ...(odds
                    ? [
                        {
                          label: "Odds",
                          items: [
                            ...format.tiers.map((t) => ({
                              label: `${t.name} tier`,
                              value: percent(odds.tiers[t.name] ?? 0),
                            })),
                            { label: "Playoffs", value: percent(odds.playoffs) },
                            { label: "Title", value: percent(odds.title) },
                          ],
                        },
                      ]
                    : []),
                ],
              }}
            />
          </Fragment>
        );
      })}
    </Stack>
  );
}

function record(row: Pick<Standing, "wins" | "losses" | "ties">): string {
  return row.ties > 0 ? `${row.wins}-${row.losses}-${row.ties}` : `${row.wins}-${row.losses}`;
}

function NowList({
  data,
  format,
  standings,
  oddsByTeam,
}: {
  data: SeasonData;
  format: PlayoffFormat;
  standings: Standing[];
  oddsByTeam: Map<string, TeamOdds>;
}) {
  const rows: ListRow[] = standings.map((row) => ({
    teamId: row.teamId,
    rank: row.seed,
    primary: record(row),
    secondaryLeft: `${row.pointsFor.toFixed(1)} PF`,
    odds: oddsByTeam.get(row.teamId),
    stats: [
      {
        label: "Season",
        items: [
          { label: "Record", value: record(row) },
          { label: "For", value: row.pointsFor.toFixed(1) },
          { label: "Against", value: row.pointsAgainst.toFixed(1) },
        ],
      },
    ],
  }));
  return <Rows rows={rows} data={data} format={format} />;
}

// Teams in order of their average simulated seed, with the average final
// record - wins rounded, losses whatever's left of the schedule.
function ProjectedList({
  data,
  format,
  odds,
  standings,
}: {
  data: SeasonData;
  format: PlayoffFormat;
  odds: TeamOdds[] | undefined;
  standings: Standing[];
}) {
  if (!odds) {
    return (
      <Center py="xl">
        <Loader />
      </Center>
    );
  }
  const nowByTeam = new Map(standings.map((row) => [row.teamId, row]));
  const rows: ListRow[] = [...odds]
    .sort((a, b) => a.seed - b.seed)
    .map((o, index) => {
      const games = Math.round(o.wins + o.losses);
      const wins = Math.round(o.wins);
      const now = nowByTeam.get(o.teamId);
      const nowLine = now ? `Now ${record(now)}, #${now.seed}` : "";
      return {
        teamId: o.teamId,
        rank: index + 1,
        primary: `${wins}-${games - wins}`,
        secondaryLeft: nowLine,
        odds: o,
        stats: [
          {
            label: "Projected",
            items: [
              { label: "Record", value: `${wins}-${games - wins}` },
              { label: "Avg seed", value: o.seed.toFixed(1) },
              { label: "Points", value: o.pointsFor.toFixed(0) },
            ],
          },
        ],
      };
    });
  return <Rows rows={rows} data={data} format={format} />;
}

// The playoffs under way: every team still alive by status, then seed,
// then everyone who's out, by seed. Each row says where the
// team is (or went out); the alive show their title odds, and their odds
// of reaching the championship stage until its field is set.
function PlayoffList({
  data,
  format,
  standings,
  statuses,
  oddsByTeam,
  championshipSet,
}: {
  data: SeasonData;
  format: PlayoffFormat;
  standings: Standing[];
  statuses: Map<string, PlayoffStatus>;
  oddsByTeam: Map<string, TeamOdds>;
  championshipSet: boolean;
}) {
  const teamById = new Map<string, SeasonData["teams"][number]>(
    data.teams.map((team) => [team.teamId, team]),
  );
  const championship = format.stages.find((s) => s.id === format.championshipStageId);
  const byStatus = (alive: boolean) =>
    standings.filter((row) => (statuses.get(row.teamId)?.alive ?? false) === alive);
  // By status - the champion, the final, a double elimination's winners
  // then losers, anyone else alive - then by seed.
  const statusRank = (teamId: string) => {
    const status = statuses.get(teamId);
    if (status?.champion) return 0;
    if (status?.label === "Final") return 1;
    if (status?.side === "winners") return 2;
    if (status?.side === "losers") return 3;
    return 4;
  };
  const alive = byStatus(true).sort(
    (a, b) => statusRank(a.teamId) - statusRank(b.teamId) || a.seed - b.seed,
  );
  const out = byStatus(false);

  const row = (standing: Standing) => {
    const team = teamById.get(standing.teamId);
    const status = statuses.get(standing.teamId);
    const tier = tierForSeed(format, standing.seed);
    const seasonLine = `${record(standing)} · ${standing.pointsFor.toFixed(1)} PF`;
    const odds = status?.alive && !status.champion ? oddsByTeam.get(standing.teamId) : undefined;
    const reachLabel = !championshipSet && championship ? championship.name : null;
    const oddsItems = odds
      ? [
          ...(reachLabel ? [{ label: reachLabel, value: percent(odds.playoffs) }] : []),
          { label: "Title", value: percent(odds.title) },
        ]
      : [];
    const titleLine = oddsItems
      .map((item) => `${item.value} ${item.label.toLowerCase()}`)
      .join(" · ");
    return (
      <TeamRow
        key={standing.teamId}
        data={{
          teamId: standing.teamId,
          name: team?.name ?? "Unknown team",
          rank: standing.seed,
          isMine: team?.isMine ?? false,
          ...(tier ? { nameBadges: <TierPill format={format} tier={tier} /> } : {}),
          ...(status
            ? { primary: status.label, primaryBadge: <StatusPill status={status} /> }
            : {}),
          secondaryLeft: <span className="num">{seasonLine}</span>,
          secondaryRight: <span className="num">{titleLine}</span>,
          summary: [status?.label, seasonLine, titleLine].filter(Boolean).join(", "),
          stats: [
            {
              label: "Season",
              items: [
                { label: "Seed", value: String(standing.seed) },
                { label: "Record", value: record(standing) },
                { label: "For", value: standing.pointsFor.toFixed(1) },
              ],
            },
            ...(oddsItems.length > 0 ? [{ label: "Odds", items: oddsItems }] : []),
          ],
        }}
      />
    );
  };

  return (
    <Stack gap={CARD_GAP}>
      {alive.length > 0 && !onlyChampion(alive, statuses) && (
        <GlassSectionDivider label="Still alive" />
      )}
      {alive.map(row)}
      {out.length > 0 && <GlassSectionDivider label="Out" />}
      {out.map(row)}
    </Stack>
  );
}

// Just the champion left - no "Still alive" heading over them.
function onlyChampion(alive: Standing[], statuses: Map<string, PlayoffStatus>): boolean {
  return alive.length === 1 && statuses.get(alive[0]!.teamId)?.champion === true;
}

// A playoff status as a glass badge: gold for the champion, the preview's
// blue and red for a double elimination's winners and losers, green for
// anyone else alive, gray once out.
function StatusPill({ status }: { status: PlayoffStatus }) {
  const color = status.champion
    ? "yellow"
    : status.side === "winners"
      ? "blue"
      : status.side === "losers"
        ? "red"
        : status.alive
          ? "green"
          : "gray";
  return (
    <span className={classes.pill} style={pillStyle(color)}>
      {status.label}
    </span>
  );
}
