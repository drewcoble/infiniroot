import { SimpleGrid, Stack, Text } from "@mantine/core";
import { ChevronDown, Trash2 } from "lucide-react";
import { TeamLogo } from "@shared/glass/TeamLogo";
import { pillStyle, rankPillStyle } from "@shared/glass/pills";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import { useMutation, useQuery } from "convex/react";
import { useMemo, useState } from "react";
import { api } from "@infinidata/api";
import type { Doc, Id } from "@infinidata/dataModel";
import { PlayerDetailModal } from "../../components/PlayerDetailModal";
import { useDraftRoomPlayers } from "../../hooks/useDraftRoomPlayers";
import {
  pointsForScoringConfig,
  scoringConfigFromSeason,
} from "@shared/relevantPlayers";
import { WEEK } from "../../constants/general";
import {
  POSITION_ORDER,
  positionColorOrDefault,
} from "@shared/positionColors";
import { expandRosterSlots } from "../../lib/rosterSlots";
import { getErrorMessage } from "@shared/errors";
import { optimalAssignPicksToSlots } from "../../lib/slotAssignment";
import {
  computeMaxPerStarter,
  computeTeamBudgetStats,
  resolveTeamSalaryCap,
} from "../../lib/teamBudget";
import { GlassSkeletonList } from "../../components/cards/GlassSkeletonList";
import { CarriedRoster } from "../../components/CarriedRoster";
import { useCarriedPlayers } from "../../hooks/useCarriedPlayers";

interface LeagueTabProps {
  seasonId: Id<"seasons">;
  teams: Doc<"seasonTeams">[];
  selfTeamId: Id<"seasonTeams">;
}

// QB and SFLEX share one needs-badge column instead of each getting their
// own - a superflex slot is almost always spent on a QB in practice, so
// the two read as one combined "quarterback-ish" need at a glance rather
// than two separate ones.
const QB_SFLEX_COMBO: Record<string, string> = { QB: "SFLEX" };

export function LeagueTab({ seasonId, teams, selfTeamId }: LeagueTabProps) {
  const settingsList = useQuery(api.leagues.listSeasons, {});
  const settings = settingsList?.find((s) => s._id === seasonId);
  // AUCTION.md/SNAKE.md's standard frontend pattern - gates the "can match
  // your $X"/"max bid"/"max $/starter" $ stats and the $-based fill bar
  // below, none of which have a snake/linear equivalent (SNAKE_DRAFT.md
  // §3.4). Previously unguarded (SNAKE.md's documented "budget-stat
  // leakage" gap, alongside MyTeamTab.tsx - see that fix) - a snake/linear
  // league's League tab showed a "max bid: $200"-style figure computed off
  // spent=$0 for every team (always meaningless, since price is never set),
  // and a per-team progress bar driven by $ remaining/spent instead of
  // actual roster fill (user report, 2026-08-30).
  const isAuction = (settings?.draftType ?? "auction") === "auction";
  const picks = useQuery(api.infinidraft.draft.picks.listDraftPicks, { seasonId });
  // Picks are passed so every drafted player has a name and points, even
  // one outside the draft-relevant set (a deep pick or keeper).
  const {
    players: allProjections,
    playerByFpid: nameByFpid,
    rookieFpids,
  } = useDraftRoomPlayers(WEEK, picks);
  const [expandedTeamIds, setExpandedTeamIds] = useState<Set<string>>(
    new Set(),
  );
  const [selectedFpid, setSelectedFpid] = useState<number | null>(null);
  // A dynasty league's carried-over players (story 477).
  const carriedByTeam = useCarriedPlayers(seasonId, settings?.leagueType === "dynasty");
  const removePick = useMutation(api.infinidraft.draft.picks.removePick);
  const [removeError, setRemoveError] = useState<string | null>(null);

  const handleRemove = async (pickId: Id<"draftPicks">) => {
    setRemoveError(null);
    try {
      await removePick({ pickId });
    } catch (err) {
      setRemoveError(getErrorMessage(err, "Failed to remove pick."));
    }
  };

  // Sourced from raw projections (every player, keeper or not), NOT the $
  // value engine's `values` - that pool deliberately excludes keepers
  // (they're off the auction board before it even starts), which silently
  // fell back to 0 points for every keeper here and pushed them all to the
  // bottom of the bench regardless of their real projection (user report,
  // 2026-08-30). Numerically identical to the $ engine's own points for
  // anyone who IS in that pool - same pointsForScoringConfig computation
  // over the same projections rows, just not gated on "was this player
  // ever auctionable."
  const pointsByFpid = useMemo(() => {
    const map = new Map<number, number>();
    if (!settings) return map;
    const scoringConfig = scoringConfigFromSeason(settings);
    for (const row of allProjections ?? []) {
      map.set(row.fpid, pointsForScoringConfig(row, scoringConfig));
    }
    return map;
  }, [allProjections, settings]);

  const teamSummaries = useMemo(() => {
    if (!settings || !picks) return [];
    return teams.map((team) => {
      const teamPicks = picks
        .filter((pick) => pick.teamId === team._id)
        .sort((a, b) => a.sequence - b.sequence);
      // Budget stats are auction-only (SNAKE_DRAFT.md §3.4).
      const spent = teamPicks.reduce((sum, pick) => sum + (pick.price ?? 0), 0);
      const stats = computeTeamBudgetStats(
        resolveTeamSalaryCap(team, settings.salaryCap),
        settings.rosterSlots,
        teamPicks.length,
        spent,
      );
      const slots = expandRosterSlots(settings.rosterSlots);
      // Always the current points-optimal placement (see MyTeamTab's
      // pickBySlotKey comment) - applies to every team, not just self, so
      // the host sees each opponent's true best lineup too.
      const bySlot = optimalAssignPicksToSlots(
        teamPicks,
        settings.rosterSlots,
        settings.flexPositions,
        settings.superflexPositions,
        pointsByFpid,
      );
      const openSlots = slots.filter((slot) => !bySlot.has(slot.key));
      // How many still-open slots this team has in each group - same
      // label-stripping as allNeedGroups/groupSlotCounts below (see their
      // comments) so a group here matches the fixed set of badge slots
      // every team's card reserves. Counts (not just presence) drive the
      // stacked-badges-per-slot needs row - see the render below.
      const openCountByGroup = new Map<string, number>();
      for (const slot of openSlots) {
        const group = slot.label.replace(/\d+$/, "");
        openCountByGroup.set(group, (openCountByGroup.get(group) ?? 0) + 1);
      }
      // Auction: % of budget remaining (a "financial health" bar, not a
      // literal roster-fill one - a team that's spent little still reads as
      // "full" here). Snake/linear has no $ concept at all, so this instead
      // falls back to actual roster fill (picks made / total slots), which
      // is also what the caption directly below the bar already says.
      const fillPct = isAuction
        ? (stats.remaining / (stats.remaining + stats.spent)) * 100
        : (teamPicks.length / stats.totalSlots) * 100;
      const maxPerStarter = computeMaxPerStarter(stats.remaining, openSlots);
      return {
        team,
        teamPicks,
        stats,
        slots,
        bySlot,
        openCountByGroup,
        fillPct,
        maxPerStarter,
      };
    });
  }, [teams, settings, picks, pointsByFpid, isAuction]);

  // The full, fixed set of position groups a "needs" row could ever show for
  // this league (same roster shape for every team), and how many slots each
  // one has league-wide (e.g. 2 for a 2-RB league) - every team's card
  // always reserves that many badge slots per group (openCountByGroup
  // above decides how many render visible vs. hidden placeholders), so a
  // group's badges sit in the same horizontal spot whether or not this
  // team still needs all of them, making it easy to scan across teams at a
  // glance. Same label-stripping/sort as the old inline computation below,
  // just against every roster slot instead of only the still-open ones.
  const { allNeedGroups, groupSlotCounts } = useMemo((): {
    allNeedGroups: string[];
    groupSlotCounts: Map<string, number>;
  } => {
    if (!settings) return { allNeedGroups: [], groupSlotCounts: new Map() };
    const slots = expandRosterSlots(settings.rosterSlots);
    const counts = new Map<string, number>();
    for (const slot of slots) {
      const group = slot.label.replace(/\d+$/, "");
      counts.set(group, (counts.get(group) ?? 0) + 1);
    }
    const groups = Array.from(counts.keys())
      .filter((group) => POSITION_ORDER.includes(group))
      .sort((a, b) => POSITION_ORDER.indexOf(a) - POSITION_ORDER.indexOf(b));
    return { allNeedGroups: groups, groupSlotCounts: counts };
  }, [settings]);

  // Groups the columns above into needs-badge columns, combining QB/SFLEX
  // per QB_SFLEX_COMBO - every other group still gets its own column.
  const needColumns = useMemo(() => {
    const columns: { key: string; groups: string[] }[] = [];
    const consumed = new Set<string>();
    for (const group of allNeedGroups) {
      if (consumed.has(group)) continue;
      const partner = QB_SFLEX_COMBO[group];
      if (partner && allNeedGroups.includes(partner)) {
        columns.push({ key: `${group}-${partner}`, groups: [group, partner] });
        consumed.add(partner);
      } else {
        columns.push({ key: group, groups: [group] });
      }
    }
    return columns;
  }, [allNeedGroups]);

  const sortedSummaries = useMemo(() => {
    const self = teamSummaries.filter((ts) => ts.team.isSelf);
    const others = teamSummaries
      .filter((ts) => !ts.team.isSelf)
      .sort((a, b) => b.stats.remaining - a.stats.remaining);
    return [...self, ...others];
  }, [teamSummaries]);

  const selfSummary = teamSummaries.find((s) => s.team._id === selfTeamId);
  const teamsCanMatch = selfSummary
    ? teamSummaries.filter(
        (s) =>
          s.team._id !== selfTeamId &&
          s.stats.maxBid >= selfSummary.stats.maxBid,
      ).length
    : 0;

  const toggleExpanded = (teamId: string) => {
    setExpandedTeamIds((current) => {
      const next = new Set(current);
      if (next.has(teamId)) next.delete(teamId);
      else next.add(teamId);
      return next;
    });
  };

  if (!settings || !picks) return <GlassSkeletonList />;

  const thisSeason = settings.year;

  return (
    <Stack gap="md" py="sm">
      {isAuction && selfSummary && (
        <Text size="sm" c="dimmed" px={2}>
          {teamsCanMatch} team{teamsCanMatch === 1 ? "" : "s"} can match your $
          {Math.max(selfSummary.stats.maxBid, 0)}
        </Text>
      )}
      {removeError && (
        <Text c="red" size="sm">
          {removeError}
        </Text>
      )}
      <SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }} spacing="sm">
        {sortedSummaries.map(
          ({ team, stats, openCountByGroup, fillPct, teamPicks, slots, bySlot, maxPerStarter }) => {
            const expanded = expandedTeamIds.has(team._id);
            const filled = `${teamPicks.length}/${stats.totalSlots} filled`;
            return (
              <div
                key={team._id}
                role="button"
                tabIndex={0}
                aria-expanded={expanded}
                aria-label={`${team.name}${team.isSelf ? ", your team" : ""}, ${filled}${
                  isAuction ? `, max bid $${Math.max(stats.maxBid, 0)}` : ""
                }`}
                onClick={() => toggleExpanded(team._id)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    toggleExpanded(team._id);
                  }
                }}
                className={`${glass.card} ${glass.wide} ${glass.teamCard}`}
                style={{
                  alignSelf: "start",
                  gridTemplateAreas: `"logo name points chevron" "logo detail proj chevron" "meter meter meter meter" "needs needs needs needs"${
                    expanded ? ` "roster roster roster roster"` : ""
                  }`,
                }}
              >
                <TeamLogo
                  name={team.name}
                  logoUrl={undefined}
                  size={40}
                  className={glass.teamCardLogo}
                />
                <div className={`${glass.wideName} ${glass.teamCardName}`}>
                  <span className={glass.name}>{team.name}</span>
                  {team.isSelf && (
                    <span
                      className={`${glass.pill} ${glass.nameBadge}`}
                      style={rankPillStyle(true)}
                    >
                      You
                    </span>
                  )}
                </div>
                <div className={`${glass.widePoints} ${glass.points}`}>
                  {isAuction ? `$${Math.max(stats.maxBid, 0)}` : filled.replace(" filled", "")}
                </div>
                <div className={`${glass.wideDetail} ${glass.teamCardSecondary}`}>
                  {isAuction
                    ? `$${stats.remaining} left · ${filled}`
                    : `${stats.openSlots} open`}
                </div>
                <div className={glass.wideProj}>
                  {isAuction
                    ? maxPerStarter !== null
                      ? `$${Math.max(Math.round(maxPerStarter), 0)}/starter`
                      : "Max bid"
                    : "Filled"}
                </div>
                <ChevronDown
                  className={glass.teamCardChevron}
                  size={18}
                  strokeWidth={2.5}
                  aria-hidden
                  style={{ transform: expanded ? "rotate(180deg)" : undefined }}
                />
                {/* Budget left (auction) or roster filled (snake). */}
                <div className={glass.meter} style={{ gridArea: "meter" }} aria-hidden>
                  <div
                    className={glass.meterFill}
                    style={{ width: `${Math.max(0, Math.min(fillPct, 100))}%`, background: "#4ade80" }}
                  />
                </div>
                {/* One pill per open slot, in league-wide column order - a
                    column keeps its place (hidden pills hold it) as picks
                    come in. */}
                <div
                  style={{ gridArea: "needs", display: "flex", flexWrap: "wrap", gap: 6 }}
                  aria-label="Open slots"
                >
                  {needColumns.map(({ key, groups }) => (
                    <div key={key} style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                      {groups.map((group) => {
                        const openCount = openCountByGroup.get(group) ?? 0;
                        const slotCount = groupSlotCounts.get(group) ?? 0;
                        return Array.from({ length: slotCount }, (_, i) => (
                          <span
                            key={`${group}-${i}`}
                            className={`${glass.pill} ${glass.nameBadge}`}
                            style={{
                              ...pillStyle(positionColorOrDefault(group)),
                              ...(i < openCount ? {} : { visibility: "hidden" }),
                            }}
                          >
                            {group}
                          </span>
                        ));
                      })}
                    </div>
                  ))}
                </div>
                {expanded && (
                  <div
                    style={{ gridArea: "roster", display: "flex", flexDirection: "column", gap: 6, marginTop: 6 }}
                  >
                    {slots.map((slot) => {
                      const pick = bySlot.get(slot.key);
                      const player = pick ? nameByFpid.get(pick.fpid) : undefined;
                      return (
                        <div
                          key={slot.key}
                          style={{ display: "flex", alignItems: "center", gap: 8, minHeight: 32 }}
                        >
                          <span
                            className={glass.pill}
                            style={{ ...pillStyle(positionColorOrDefault(slot.label)), width: 48, justifyContent: "center" }}
                          >
                            {slot.label}
                          </span>
                          <span className={glass.gameLine} style={{ flex: 1, minWidth: 0 }}>
                            <span className={glass.gameLineText}>
                              {pick ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      setSelectedFpid(pick.fpid);
                                    }}
                                    style={{ all: "unset", cursor: "pointer", color: "var(--glass-fg)", fontWeight: 650 }}
                                  >
                                    {player?.name ?? `#${pick.fpid}`}
                                  </button>
                                  {rookieFpids.has(pick.fpid) ? " · R" : ""}
                                  {pick.price !== undefined ? ` · $${pick.price}` : ""}
                                  {pick.isKeeper
                                    ? settings.keeperRules?.maxConsecutiveYears !== undefined
                                      ? ` · Keeper Yr ${pick.keeperStreak ?? 1}`
                                      : " · Keeper"
                                    : ""}
                                </>
                              ) : (
                                "—"
                              )}
                            </span>
                          </span>
                          {pick && (
                            <button
                              type="button"
                              className={glass.closeButton}
                              style={{ margin: 0 }}
                              aria-label={`Remove ${player?.name ?? "pick"}`}
                              onClick={(event) => {
                                event.stopPropagation();
                                void handleRemove(pick._id);
                              }}
                            >
                              <Trash2 size={14} strokeWidth={2.5} />
                            </button>
                          )}
                        </div>
                      );
                    })}
                    <CarriedRoster
                      players={carriedByTeam?.get(team._id) ?? []}
                      onSelect={setSelectedFpid}
                    />
                  </div>
                )}
              </div>
            );
          },
        )}
      </SimpleGrid>

      <PlayerDetailModal
        fpid={selectedFpid}
        onClose={() => setSelectedFpid(null)}
        week={WEEK}
        scoringConfig={scoringConfigFromSeason(settings)}
        season={thisSeason}
        seasonId={seasonId}
      />
    </Stack>
  );
}
