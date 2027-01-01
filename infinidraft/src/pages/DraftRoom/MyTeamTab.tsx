import { useMemo, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { Stack, Text } from "@mantine/core";
import { api } from "@infinidata/api";
import type { Doc, Id } from "@infinidata/dataModel";
import { expandRosterSlots } from "../../lib/rosterSlots";
import { optimalAssignPicksToSlots } from "../../lib/slotAssignment";
import { useTeamBudget } from "../../hooks/useTeamBudget";
import { GlassSlotChip } from "@shared/league/components/cards/GlassMatchupCard";
import { StatGroups } from "@shared/glass/StatGroups";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import { Trash2 } from "lucide-react";
import { GlassDraftPlayerRow } from "../../components/cards/GlassDraftPlayerRow";
import { useDraftRoomPlayers } from "../../hooks/useDraftRoomPlayers";
import { useDraftInjuries } from "../../hooks/useDraftInjuries";
import { WEEK } from "../../constants/general";
import { PlayerDetailModal } from "../../components/PlayerDetailModal";
import {
  pointsForScoringConfig,
  scoringConfigFromSeason,
} from "@shared/relevantPlayers";
import { getErrorMessage } from "@shared/errors";
import { CarriedRoster } from "../../components/CarriedRoster";
import { useCarriedPlayers } from "../../hooks/useCarriedPlayers";
import { CARD_GAP } from "@shared/glass/GlassSlot";
import { nflSeasonYear } from "@shared/nflSeason";

interface MyTeamTabProps {
  seasonId: Id<"seasons">;
  teams: Doc<"seasonTeams">[];
  selfTeamId: Id<"seasonTeams">;
}

export function MyTeamTab({ seasonId, selfTeamId }: MyTeamTabProps) {
  const settingsList = useQuery(api.leagues.listSeasons, {});
  const picks = useQuery(api.infinidraft.draft.picks.listDraftPicks, { seasonId });
  const plan = useQuery(api.infinidraft.draft.plan.getLiveBudgetPlan, { seasonId });
  // Picks are passed so every drafted player has a name and points, even
  // one outside the draft-relevant set (a deep pick or keeper).
  const {
    players: allProjections,
    playerByFpid: nameByFpid,
    rookieFpids,
  } = useDraftRoomPlayers(WEEK, picks);
  const settings = settingsList?.find((s) => s._id === seasonId);
  // AUCTION.md/SNAKE.md's standard frontend pattern - gates the $-budget
  // stat, SlotTable's Budget column, and the "Where the money went" card
  // below, none of which have a snake/linear equivalent (SNAKE_DRAFT.md
  // §3.4). Previously unguarded (SNAKE.md's documented "budget-stat
  // leakage" gap) - a snake/linear team's page showed "$0 of $200 spent"
  // and a wall of "plan $0" rows for every slot (user report, 2026-08-30).
  const isAuction = (settings?.draftType ?? "auction") === "auction";
  const stats = useTeamBudget(seasonId, selfTeamId);
  const removePick = useMutation(api.infinidraft.draft.picks.removePick);
  const injuriesByFpid = useDraftInjuries();
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [selectedFpid, setSelectedFpid] = useState<number | null>(null);
  // A dynasty league's carried-over players (story 477), shown under the
  // draft's own roster since they take no slot in this draft.
  const carriedByTeam = useCarriedPlayers(seasonId, settings?.leagueType === "dynasty");

  const handleRemove = async (pickId: Id<"draftPicks">) => {
    setRemoveError(null);
    try {
      await removePick({ pickId });
    } catch (err) {
      setRemoveError(getErrorMessage(err, "Failed to remove pick."));
    }
  };

  const myPicks = useMemo(
    () => (picks ?? []).filter((pick) => pick.teamId === selfTeamId),
    [picks, selfTeamId],
  );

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

  const slots = useMemo(
    () => (settings ? expandRosterSlots(settings.rosterSlots) : []),
    [settings],
  );

  // Always the current points-optimal placement, not a stored/manual one -
  // see optimalAssignPicksToSlots's comment. Recomputes from scratch on
  // every pick add/remove so the highest scorers at each position are
  // always the ones starting, with leftovers pooled into FLEX/SUPERFLEX by
  // points.
  const pickBySlotKey = useMemo(
    () =>
      settings
        ? optimalAssignPicksToSlots(
            myPicks,
            settings.rosterSlots,
            settings.flexPositions,
            settings.superflexPositions,
            pointsByFpid,
          )
        : new Map<string, (typeof myPicks)[number]>(),
    [myPicks, settings, pointsByFpid],
  );

  // Group plan vs actual by position (FLEX/SFLEX/BN slots - which have no
  // single fixed position - get their own bucket using the slot label).
  const spendByGroup = useMemo(() => {
    const groups = new Map<string, { plan: number; actual: number }>();
    for (const slot of slots) {
      const key = slot.position ?? slot.label.replace(/\d+$/, "");
      const entry = groups.get(key) ?? { plan: 0, actual: 0 };
      entry.plan += plan?.amounts[slot.key] ?? 0;
      const pick = pickBySlotKey.get(slot.key);
      // Budget planning is auction-only (SNAKE_DRAFT.md §3.4).
      if (pick) entry.actual += pick.price ?? 0;
      groups.set(key, entry);
    }
    return Array.from(groups.entries());
  }, [slots, plan, pickBySlotKey]);

  const benchSlots = slots.filter((slot) => slot.label.startsWith("BN"));
  const benchFilled = benchSlots.filter((slot) =>
    pickBySlotKey.has(slot.key),
  ).length;

  const thisSeason = settings?.year ?? nflSeasonYear(Date.now());

  const trackConsecutiveYears = settings?.keeperRules?.maxConsecutiveYears !== undefined;
  const planFor = (slotKey: string) => plan?.amounts[slotKey] ?? 0;

  return (
    <Stack gap="md" py="sm">
      {stats && (
        <StatGroups
          groups={[
            {
              label: "My team",
              items: [
                ...(isAuction
                  ? [
                      { label: "Spent", value: `$${stats.spent}` },
                      { label: "Left", value: `$${stats.remaining}` },
                    ]
                  : []),
                {
                  label: "Filled",
                  value: `${stats.totalSlots - stats.openSlots}/${stats.totalSlots}`,
                },
                { label: "Bench", value: `${benchFilled}/${benchSlots.length}` },
              ],
            },
          ]}
        />
      )}

      {removeError && (
        <Text c="red" size="sm">
          {removeError}
        </Text>
      )}

      <Stack gap={CARD_GAP}>
        <span className={glass.sectionLabel}>Roster</span>
        {slots.map((slot) => {
          const pick = pickBySlotKey.get(slot.key);
          const planned = planFor(slot.key);
          if (!pick) {
            return (
              <div
                key={slot.key}
                className={glass.rosterRow}
                role="group"
                aria-label={`${slot.label}, empty slot`}
              >
                <GlassSlotChip label={slot.label} />
                {/* Player-card height - the shared empty card is sized for
                    infinileague's taller roster cards (they carry a meter). */}
                <div
                  className={`${glass.card} ${glass.wide} ${glass.wideEmpty}`}
                  style={{ minHeight: "calc(58px + 2 * var(--slot-gap))" }}
                  aria-hidden
                >
                  {isAuction && planned > 0 && (
                    <div className={glass.wideInfo}>
                      <span className={glass.wideEmptyText}>Plan ${planned}</span>
                    </div>
                  )}
                </div>
              </div>
            );
          }
          const player = nameByFpid.get(pick.fpid);
          const points = pointsByFpid.get(pick.fpid);
          const keeper = pick.isKeeper
            ? trackConsecutiveYears
              ? `Keeper · Yr ${pick.keeperStreak ?? 1}`
              : "Keeper"
            : undefined;
          const pickNumber =
            pick.round !== undefined && pick.pickInRound !== undefined
              ? `${pick.round}.${String(pick.pickInRound).padStart(2, "0")}`
              : `#${pick.sequence}`;
          return (
            <GlassDraftPlayerRow
              key={slot.key}
              data={{
                fpid: pick.fpid,
                rank: undefined,
                slot: slot.label,
                name: player?.name ?? `#${pick.fpid}`,
                position: player?.position ?? "QB",
                positionRank: undefined,
                team: player?.team ?? null,
                tierLabel: undefined,
                detailText: [player?.team, points !== undefined ? `${Math.round(points)} pts` : null]
                  .filter(Boolean)
                  .join(" · "),
                isRookie: rookieFpids.has(pick.fpid),
                injury: injuriesByFpid.get(pick.fpid),
                tag: undefined,
                valueGap: undefined,
                consistency: undefined,
                keeperLabel: keeper,
                // Auction: what you paid, against the plan for this slot.
                value: isAuction ? `$${pick.price ?? 0}` : pickNumber,
                versus:
                  isAuction && planned > 0
                    ? { label: `Plan $${planned}`, diff: planned - (pick.price ?? 0) }
                    : undefined,
              }}
              stats={() => [
                {
                  label: "Pick",
                  items: [
                    { label: isAuction ? "Paid" : "Pick", value: isAuction ? `$${pick.price ?? 0}` : pickNumber },
                    ...(isAuction ? [{ label: "Plan", value: `$${planned}` }] : []),
                    { label: "Proj pts", value: points !== undefined ? String(Math.round(points)) : "—" },
                  ],
                },
              ]}
              actions={[
                {
                  key: "remove",
                  label: "Remove pick",
                  icon: Trash2,
                  color: "red",
                  onClick: () => void handleRemove(pick._id),
                },
              ]}
              onSelect={setSelectedFpid}
            />
          );
        })}
      </Stack>

      <CarriedRoster
        players={carriedByTeam?.get(selfTeamId) ?? []}
        onSelect={setSelectedFpid}
      />

      {isAuction && (
        <StatGroups
          groups={[
            {
              label: "Where the money went",
              columns: ["Spent", "Plan"],
              rows: spendByGroup.map(([group, { plan: planTotal, actual }]) => ({
                label: group,
                values: [`$${actual}`, `$${planTotal}`],
              })),
            },
          ]}
        />
      )}

      <PlayerDetailModal
        fpid={selectedFpid}
        onClose={() => setSelectedFpid(null)}
        week={WEEK}
        scoringConfig={
          settings
            ? scoringConfigFromSeason(settings)
            : { scoring: "PPR", teScoring: "NONE", sixPointPassTds: false }
        }
        season={thisSeason}
        seasonId={seasonId}
      />
    </Stack>
  );
}
