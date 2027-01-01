import { useMemo, useState, type ReactNode } from "react";
import { useQuery } from "convex/react";
import { Center, Loader, Stack, Text } from "@mantine/core";
import { api } from "@infinidata/api";
import type { Doc, Id } from "@infinidata/dataModel";
import { useRookieFpids } from "@shared-core/useRookieFpids";
import { POSITION_COLORS, type Position } from "./positionColors";
import { injuryColor } from "./injuryColor";
import {
  filterRelevantPlayers,
  pointsForScoringConfig,
  scoringConfigFromSeason,
  type ScoringConfig,
} from "./relevantPlayers";
import { GlassPositionFilter } from "./glass/GlassPositionFilter";
import { pillStyle } from "./glass/pills";
import glass from "./glass/GlassMatchupCard.module.css";
import { PlayerHeadshot } from "./league/components/cards/PlayerHeadshot";
import { CARD_GAP } from "@shared/glass/GlassSlot";
import { nflSeasonYear } from "@shared/nflSeason";

const POSITIONS: readonly Position[] = ["QB", "RB", "WR", "TE", "DST", "K"];

export interface InjuryReportPlayerDetailProps {
  fpid: number | null;
  onClose: () => void;
  scoringConfig: ScoringConfig;
  season: string;
}

interface InjuryReportProps {
  week: string;
  seasonId: Id<"seasons"> | undefined;
  // Mobile fixed offset for PositionFilterBar - what's docked under the
  // header differs per mount (infinidraft's Draft Room adds its
  // MobileStatsRow, infinileague has nothing extra), so each route passes
  // its own correct value rather than this component guessing.
  // Each app's own player detail modal (infinidraft's PlayerDetailModal is
  // draft-specific - targets/avoids, draft values - so it can't live in
  // shared). Omitted = player names render as plain text, not links.
  renderPlayerDetail?: (props: InjuryReportPlayerDetailProps) => ReactNode;
  // Extra app-specific content appended to a row's expanded detail (e.g.
  // infinileague's injury outlook). Only mounted while the row is expanded.
  renderExpandedExtra?: (row: {
    injury: Doc<"injuries">;
    player: Doc<"projections">;
  }) => ReactNode;
}

export function InjuryReport({
  week,
  seasonId,
  renderPlayerDetail,
  renderExpandedExtra,
}: InjuryReportProps) {
  const [selectedPositions, setSelectedPositions] = useState<Position[]>([
    ...POSITIONS,
  ]);
  const [selectedFpid, setSelectedFpid] = useState<number | null>(null);
  // Which rows' Type/Prob. of Playing/Comment detail is showing - dropped
  // from the main row (see the table below) to fit mobile widths,
  // click-to-expand instead of a fixed column each.
  const [expandedIds, setExpandedIds] = useState<Set<Id<"injuries">>>(
    new Set(),
  );
  const toggleExpanded = (id: Id<"injuries">) => {
    setExpandedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const injuries = useQuery(api.injuries.getInjuries, {});
  const rookieFpids = useRookieFpids();
  const allProjections = useQuery(api.projections.getAllProjections, {
    week,
  });
  const allRankings = useQuery(api.rankings.getAllRankings, { week });
  const draftSettingsList = useQuery(api.leagues.listSeasons, {});
  const settings = seasonId
    ? draftSettingsList?.find((league) => league._id === seasonId)
    : undefined;
  const scoring = settings?.scoring ?? "PPR";
  const scoringConfig: ScoringConfig = useMemo(
    () =>
      settings
        ? scoringConfigFromSeason(settings)
        : { scoring, teScoring: "NONE", sixPointPassTds: false },
    [settings, scoring],
  );
  const thisSeason = settings?.year ?? nflSeasonYear(Date.now());

  // A position only matters to the selected league if it fills a dedicated
  // roster slot or is FLEX/SUPERFLEX-eligible - same rule PlayersTable.tsx
  // uses. Falls back to every position while settings are still loading (or
  // no league is selected at all) so nothing flashes empty.
  const activePositions = useMemo(() => {
    if (!settings) return [...POSITIONS];
    return POSITIONS.filter(
      (pos) =>
        settings.rosterSlots[pos] > 0 ||
        settings.flexPositions.includes(pos) ||
        settings.superflexPositions.includes(pos),
    );
  }, [settings]);

  const adpByFpid = useMemo(() => {
    const map = new Map<
      number,
      { adpStd: number; adpHalf: number; adpPpr: number }
    >();
    for (const ranking of allRankings ?? []) {
      map.set(ranking.fpid, ranking);
    }
    return map;
  }, [allRankings]);

  // Same ADP-based relevance trim PlayersTable.tsx/PlayersLeftTab.tsx use,
  // so a deep-bench/practice-squad injury (Sleeper tracks thousands) doesn't
  // show up here just because it's technically "injured" - and restricted
  // to the league's active positions, so e.g. a 0-K league shows no kickers.
  const relevantProjections = useMemo(() => {
    if (!allProjections) return [];
    return filterRelevantPlayers(
      allProjections,
      activePositions,
      scoring,
      adpByFpid,
      (row) => pointsForScoringConfig(row, scoringConfig),
    );
  }, [allProjections, activePositions, scoring, scoringConfig, adpByFpid]);

  const projByFpid = useMemo(() => {
    const map = new Map<number, Doc<"projections">>();
    for (const row of relevantProjections) map.set(row.fpid, row);
    return map;
  }, [relevantProjections]);

  // Only players we can actually identify as draft-relevant (see
  // relevantProjections above) and that match the position filter - then
  // most-prominent-first (by projected points), since that's what you'd
  // scan for first before a draft.
  const rows = useMemo(() => {
    return (injuries ?? [])
      .map((injury) => ({ injury, player: projByFpid.get(injury.fpid) }))
      .filter(
        (row): row is { injury: Doc<"injuries">; player: Doc<"projections"> } =>
          row.player !== undefined &&
          selectedPositions.includes(row.player.position),
      )
      .sort(
        (a, b) =>
          pointsForScoringConfig(b.player, scoringConfig) -
          pointsForScoringConfig(a.player, scoringConfig),
      );
  }, [injuries, projByFpid, selectedPositions, scoringConfig]);

  const isLoading =
    injuries === undefined ||
    allProjections === undefined ||
    allRankings === undefined;

  return (
    <Stack gap="md" py="sm">
      <GlassPositionFilter
        positions={activePositions}
        selected={selectedPositions}
        onChange={setSelectedPositions}
      />
      {!isLoading && (
        <span className={glass.sectionLabel}>{rows.length} currently injured</span>
      )}

      {isLoading ? (
        <Center py="xl">
          <Loader />
        </Center>
      ) : rows.length === 0 ? (
        <Text c="dimmed" ta="center" py="lg">
          No currently-injured players for these positions.
        </Text>
      ) : (
        <Stack gap={CARD_GAP}>
          {rows.map(({ injury, player }) => {
            const isExpanded = expandedIds.has(injury._id);
            // Only when it's actually in doubt - "0% to play" on everyone
            // who's out is noise.
            const chance =
              injury.probabilityOfPlaying !== null &&
              injury.probabilityOfPlaying > 0 &&
              injury.probabilityOfPlaying < 1
                ? `${Math.round(injury.probabilityOfPlaying * 100)}% to play`
                : "";
            return (
              // Glass player card: who's hurt and how badly up top; tap for
              // the type, comment and (per app) more, inside the card.
              <div
                key={injury._id}
                role="button"
                tabIndex={0}
                aria-expanded={isExpanded}
                aria-label={`${player.name}, ${player.position}, ${player.team ?? "free agent"}, ${injury.status}`}
                onClick={() => toggleExpanded(injury._id)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    toggleExpanded(injury._id);
                  }
                }}
                className={`${glass.card} ${glass.wide} ${glass.playerRow} ${glass.withHeadshot}`}
                style={{
                  cursor: "pointer",
                  ...(isExpanded
                    ? {
                        gridTemplateAreas:
                          '"photo name name points" "photo detail proj proj" "meter meter meter meter"',
                      }
                    : {}),
                }}
              >
                <PlayerHeadshot fpid={player.fpid} position={player.position} team={player.team} />
                <div className={glass.wideName} style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                  <span className={glass.name} style={{ minWidth: 0 }}>
                    {player.name}
                  </span>
                  {rookieFpids.has(player.fpid) && (
                    <span className={`${glass.pill} ${glass.nameBadge}`} style={pillStyle("grape")}>
                      R
                    </span>
                  )}
                </div>
                <div className={glass.widePoints}>
                  {/* Abbreviated status ("Q"/"O"/"IR") keeps this column
                      narrow; injuryColor keys off the full status, which
                      the expanded detail spells out. */}
                  <span className={glass.pill} style={pillStyle(injuryColor(injury.status))}>
                    {injury.statusShort}
                  </span>
                </div>
                <div className={glass.wideDetail}>
                  <span className={glass.pill} style={pillStyle(POSITION_COLORS[player.position])}>
                    {player.position}
                  </span>
                  <span className={`${glass.gameLine} ${glass.wideGameLine}`}>
                    <span className={glass.gameLineText}>
                      {[player.team, injury.injuryType].filter(Boolean).join(" · ")}
                    </span>
                  </span>
                </div>
                <div className={glass.wideProj}>{chance}</div>
                {isExpanded && (
                  <div
                    style={{ gridArea: "meter", display: "flex", flexDirection: "column", gap: 8, marginTop: 6 }}
                    onClick={(event) => event.stopPropagation()}
                  >
                    <span
                      className={glass.gameLineText}
                      style={{ whiteSpace: "normal", fontSize: 13, color: "rgb(var(--glass-fg-rgb) / 0.72)" }}
                    >
                      {injury.status}
                      {injury.comment ? ` - ${injury.comment}` : ""}
                    </span>
                    {renderExpandedExtra?.({ injury, player })}
                    {renderPlayerDetail && (
                      <div className={glass.actionRow}>
                        <button
                          type="button"
                          className={glass.actionButton}
                          onClick={() => setSelectedFpid(injury.fpid)}
                        >
                          Player details
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </Stack>
      )}

      {renderPlayerDetail?.({
        fpid: selectedFpid,
        onClose: () => setSelectedFpid(null),
        scoringConfig,
        season: thisSeason,
      })}
    </Stack>
  );
}
