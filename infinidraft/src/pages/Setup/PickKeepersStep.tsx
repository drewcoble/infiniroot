import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import {
  Badge,
  Button,
  Group,
  NumberInput,
  Select,
  Stack,
  Text,
  UnstyledButton,
} from "@mantine/core";
import { Check } from "lucide-react";
import { api } from "@infinidata/api";
import type { Id } from "@infinidata/dataModel";
import { getErrorMessage } from "@shared/errors";
import { positionColorOrDefault } from "@shared/positionColors";
import { scoringConfigFromSeason } from "@shared/relevantPlayers";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import { WEEK } from "../../constants/general";
import { DEFAULT_KEEPER_RULES } from "../../constants/leagueSettings";
import { useDraftRoomPlayers } from "../../hooks/useDraftRoomPlayers";
import { useKeeperRoundConflict } from "../../components/KeeperRoundConflict";
import { expandRosterSlots } from "../../lib/rosterSlots";
import {
  computeKeeperCostRound,
  roundFormulaForFpid,
  roundKeeperValue,
  suggestKeeperCost,
} from "../../lib/keeperCost";
import { isRecommended, orderKeeperCandidates } from "./keeperCandidates";
import { sortValuesDescending } from "../../lib/valueRank";
import type { Position } from "../../types";
import { SetupFooter, StepError } from "./SetupChrome";
import { type StepProps } from "./stepSave";

// How many of a team's best keeper options show before "+N more" (Drew,
// Dec 22): order lists show every team, but this list starts short.
const TOP_COUNT = 5;

interface CandidateRow {
  fpid: number;
  name: string;
  position: Position;
  // Dollars for an auction, a round for snake/linear. A kept player's is
  // what was saved (editable here); otherwise it's the rules' suggestion,
  // or the fallback when the rules give nothing (see fallbackCost).
  cost: number;
  pickId: Id<"draftPicks"> | null;
  sequence: number | null;
  // What's shown as this season's value: dollars over cost (auction) or
  // rounds saved (snake/linear). Story 551: in snake/linear, only a real
  // saving or a real overpay shows; null otherwise.
  gain: number | null;
  // What ranks the row (story 551): dollars saved, for both draft types -
  // over the cost (auction) or over what the keeper's round typically gets
  // (snake/linear, roundKeeperValue). Null without a value to judge by.
  surplus: number | null;
  // Whether it's a real saving (see keeperCandidates.ts).
  saves: boolean;
  // This season's value, to order the players with no saving.
  value: number | null;
  isKept: boolean;
}

// A kept player's price (auction) or round (snake/linear), typed in and
// saved when the box loses focus or Enter is pressed, so a half-typed
// number never saves. Whole numbers only, within min/max.
function KeeperCostInput({
  value,
  isAuction,
  max,
  label,
  onSave,
}: {
  value: number;
  isAuction: boolean;
  max?: number | undefined;
  label: string;
  // Resolves to the value that was saved (a different round when they
  // picked one), or null when it wasn't, so the box shows what's saved.
  onSave: (value: number) => Promise<number | null>;
}) {
  const [draft, setDraft] = useState<string | number>(value);
  useEffect(() => setDraft(value), [value]);
  const min = isAuction ? 0 : 1;
  const commit = () => {
    const n = typeof draft === "number" ? draft : Number(draft);
    if (!Number.isFinite(n) || draft === "") {
      setDraft(value);
      return;
    }
    const clean = Math.min(Math.max(Math.round(n), min), max ?? Number.MAX_SAFE_INTEGER);
    setDraft(clean);
    if (clean !== value) {
      void onSave(clean).then((saved) => setDraft(saved ?? value));
    }
  };
  return (
    <NumberInput
      value={draft}
      onChange={setDraft}
      onBlur={commit}
      onKeyDown={(event) => {
        // Saves through onBlur, so a question that takes focus can't save
        // twice.
        if (event.key === "Enter") event.currentTarget.blur();
      }}
      min={min}
      {...(max !== undefined ? { max } : {})}
      allowDecimal={false}
      allowNegative={false}
      prefix={isAuction ? "$" : "Rd "}
      hideControls
      size="xs"
      w={72}
      aria-label={label}
    />
  );
}

// Keeper leagues only (design S11). The commissioner picks each team's
// keepers here from that team's roster last season, best value first (the
// commissioner picks for every team until manager seats exist, story 460).
// A keeper's cost comes from the league's keeper rules; its number on the
// team (for "each extra keeper costs more") is the order it's added.
export function PickKeepersStep({ league, header, onBack, onNext }: StepProps) {
  const seasonId = league.season._id;
  const isAuction = (league.season.draftType ?? "auction") === "auction";
  const rules = league.season.keeperRules ?? DEFAULT_KEEPER_RULES;
  const maxKeepers = rules.maxKeepersPerTeam;

  const candidates = useQuery(api.infinidraft.draft.setup.getKeeperCandidates, {
    seasonId,
  });
  const picks = useQuery(api.infinidraft.draft.picks.listDraftPicks, { seasonId });
  const valuesResult = useQuery(api.draftValues.getDraftValues, {
    seasonId,
    week: WEEK,
    scoringConfig: scoringConfigFromSeason(league.season),
  });
  const neededPlayers = useMemo(
    () =>
      (candidates?.teams ?? []).flatMap((team) =>
        team.candidates.map((c) => ({ fpid: c.fpid, position: c.position as Position })),
      ),
    [candidates],
  );
  const { playerByFpid } = useDraftRoomPlayers(WEEK, neededPlayers);
  const addKeeper = useMutation(api.infinidraft.draft.picks.addKeeper);
  const removeKeeper = useMutation(api.infinidraft.draft.picks.removeKeeper);
  const setKeeperPrice = useMutation(api.infinidraft.draft.picks.setKeeperPrice);
  const setKeeperRound = useMutation(api.infinidraft.draft.picks.setKeeperRound);
  // Drew (Dec 23): a player with no price last season costs the rule's "if
  // undrafted" amount (computeKeeperCost/computeKeeperCostRound already use
  // it). With no such rule: $1 in an auction, the last round otherwise.
  // Every keeper's cost can be changed here either way.
  const lastRound = expandRosterSlots(league.season.rosterSlots).length;
  // A round the team already has asks: a round earlier, later, or cancel.
  const { withRoundChoice, modal: roundConflictModal } = useKeeperRoundConflict(
    rules.roundConflictResolution ?? "earlier",
  );
  const fallbackCost = isAuction ? 1 : Math.max(lastRound, 1);

  const selfTeam = league.teams.find((team) => team.isSelf) ?? league.teams[0];
  const [teamId, setTeamId] = useState<Id<"seasonTeams"> | undefined>(selfTeam?._id);
  const teamName = league.teams.find((team) => team._id === teamId)?.name;
  const [showAll, setShowAll] = useState(false);
  const [busyFpid, setBusyFpid] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const keepers = useMemo(() => (picks ?? []).filter((pick) => pick.isKeeper), [picks]);
  const keepersByTeam = useMemo(() => {
    const map = new Map<string, typeof keepers>();
    for (const pick of keepers) {
      map.set(pick.teamId, [...(map.get(pick.teamId) ?? []), pick]);
    }
    return map;
  }, [keepers]);

  const valueByFpid = useMemo(() => {
    const map = new Map<number, number>();
    for (const row of valuesResult?.values ?? []) map.set(row.fpid, row.dollarValue);
    for (const row of valuesResult?.keeperValues ?? []) map.set(row.fpid, row.dollarValue);
    return map;
  }, [valuesResult]);
  const sortedValues = useMemo(
    () => sortValuesDescending(valuesResult?.values ?? []),
    [valuesResult],
  );

  const teamKeepers = teamId ? (keepersByTeam.get(teamId) ?? []) : [];
  const keptFpids = new Set(teamKeepers.map((pick) => pick.fpid));
  const nextKeeperNumber = teamKeepers.length + 1;
  const atLimit = maxKeepers !== undefined && teamKeepers.length >= maxKeepers;

  const rows: CandidateRow[] = useMemo(() => {
    const team = candidates?.teams.find((t) => t.teamId === teamId);
    if (!team) return [];
    const mapped = team.candidates
      .map((c) => {
        const player = playerByFpid.get(c.fpid);
        const position = (player?.position ?? c.position) as Position;
        const value = valueByFpid.get(c.fpid);
        const kept = keptFpids.has(c.fpid);
        const keptPick = teamKeepers.find((pick) => pick.fpid === c.fpid);
        if (isAuction) {
          const cost = kept
            ? (keptPick?.price ?? fallbackCost)
            : (suggestKeeperCost(rules, c.fpid, position, c.priorPrice, nextKeeperNumber) ??
              fallbackCost);
          const gain = value !== undefined ? Math.round(value - cost) : null;
          return {
            pickId: keptPick?._id ?? null,
            sequence: keptPick?.sequence ?? null,
            fpid: c.fpid,
            name: player?.name ?? `Player ${c.fpid}`,
            position,
            cost,
            gain,
            surplus: gain,
            saves: gain !== null && gain > 0,
            value: value ?? null,
            isKept: kept,
          };
        }
        const formula = roundFormulaForFpid(rules, c.fpid, position);
        const cost = kept
          ? (keptPick?.round ?? fallbackCost)
          : Math.min(
              (formula ? computeKeeperCostRound(formula, c.priorRound) : null) ?? fallbackCost,
              lastRound,
            );
        const judged =
          value !== undefined
            ? roundKeeperValue(value, cost, sortedValues, league.season.teamCount)
            : null;
        // A real overpay (worth less than the round's typical pick, and a
        // later round than it costs) shows as "−N rd"; anything else
        // without a real saving shows nothing.
        const overpaid =
          judged !== null &&
          judged.surplus !== null &&
          judged.surplus < 0 &&
          judged.fairRound > cost
            ? cost - judged.fairRound
            : null;
        return {
          pickId: keptPick?._id ?? null,
          sequence: keptPick?.sequence ?? null,
          fpid: c.fpid,
          name: player?.name ?? `Player ${c.fpid}`,
          position,
          cost,
          gain: judged?.savingsRounds ?? overpaid,
          surplus: judged?.surplus ?? null,
          saves: judged?.savingsRounds != null,
          value: value ?? null,
          isKept: kept,
        };
      });
    return orderKeeperCandidates(mapped, isAuction ? "surplus" : "value");
    // keptFpids/teamKeepers derive from keepersByTeam + teamId.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candidates, teamId, playerByFpid, valueByFpid, sortedValues, keepersByTeam, isAuction, rules, nextKeeperNumber, league.season.teamCount, fallbackCost]);

  // Story 551: the top of the list is the team's keepers so far, then up
  // to TOP_COUNT real bargains. Everyone else - no saving, no value, or a
  // kicker or defense - waits behind "+N more".
  const visibleRows = showAll
    ? rows
    : [
        ...rows.filter((row) => row.isKept),
        ...rows.filter((row) => !row.isKept && isRecommended(row)).slice(0, TOP_COUNT),
      ];
  const hiddenCount = rows.length - visibleRows.length;

  const teamsDone = league.teams.filter(
    (team) =>
      (keepersByTeam.get(team._id)?.length ?? 0) > 0 &&
      (maxKeepers === undefined ||
        (keepersByTeam.get(team._id)?.length ?? 0) >= maxKeepers),
  ).length;

  // With "each extra keeper costs more", removing a keeper moves the ones
  // added after it up a number, so their suggested prices follow. A price
  // someone changed by hand (not the old suggestion) stays as it is.
  const repriceAfterRemoval = async (removedId: Id<"draftPicks">) => {
    if (!isAuction || !rules.keeperOrderMultipliers?.length) return;
    const team = candidates?.teams.find((t) => t.teamId === teamId);
    const ordered = [...teamKeepers].sort((a, b) => a.sequence - b.sequence);
    const removedIndex = ordered.findIndex((p) => p._id === removedId);
    for (let i = removedIndex + 1; i < ordered.length; i++) {
      const pick = ordered[i]!;
      const priorPrice = team?.candidates.find((c) => c.fpid === pick.fpid)?.priorPrice;
      const position = pick.position as Position;
      const oldCost = suggestKeeperCost(rules, pick.fpid, position, priorPrice, i + 1);
      const newCost = suggestKeeperCost(rules, pick.fpid, position, priorPrice, i);
      if (oldCost !== null && newCost !== null && pick.price === oldCost && newCost !== oldCost) {
        await setKeeperPrice({ pickId: pick._id, price: newCost });
      }
    }
  };

  const toggle = async (row: CandidateRow) => {
    if (!teamId) return;
    setBusyFpid(row.fpid);
    setError(null);
    try {
      if (row.isKept) {
        const pick = teamKeepers.find((p) => p.fpid === row.fpid);
        if (pick) {
          await removeKeeper({ pickId: pick._id });
          await repriceAfterRemoval(pick._id);
        }
      } else if (isAuction) {
        await addKeeper({ seasonId, teamId, fpid: row.fpid, price: row.cost });
      } else {
        await withRoundChoice(
          (round) =>
            addKeeper({ seasonId, teamId, fpid: row.fpid, round, askOnRoundConflict: true }),
          row.cost,
          { playerName: row.name, teamName, action: "add" },
        );
      }
    } catch (err) {
      setError(getErrorMessage(err, "Couldn't change that keeper."));
    } finally {
      setBusyFpid(null);
    }
  };

  const formatCost = (cost: number) => (isAuction ? `$${cost}` : `Round ${cost}`);

  const changeCost = async (row: CandidateRow, value: number): Promise<number | null> => {
    if (!row.pickId || value === row.cost) return value;
    setError(null);
    try {
      if (isAuction) {
        await setKeeperPrice({ pickId: row.pickId, price: value });
        return value;
      }
      const pickId = row.pickId;
      return await withRoundChoice((round) => setKeeperRound({ pickId, round }), value, {
        playerName: row.name,
        teamName,
        action: "change",
      });
    } catch (err) {
      setError(getErrorMessage(err, "Couldn't change that keeper's cost."));
      return null;
    }
  };
  const formatGain = (gain: number | null) => {
    if (gain === null) return "";
    if (isAuction) return gain >= 0 ? `+$${gain}` : `−$${Math.abs(gain)}`;
    return gain >= 0 ? `+${gain} rd` : `−${Math.abs(gain)} rd`;
  };

  const loading = candidates === undefined || picks === undefined;
  const subtitle = loading
    ? undefined
    : candidates.teams.every((t) => t.candidates.length === 0)
      ? "There's no roster from last season to pick from. You can add keepers by name in Options."
      : `We filled these from last season's rosters${candidates.previousYear ? ` (${candidates.previousYear})` : ""}.`;

  return (
    <Stack gap="lg">
      {header("Pick keepers", subtitle)}
      <Select
        label="Team"
        value={teamId ?? null}
        onChange={(value) => {
          setTeamId((value ?? undefined) as Id<"seasonTeams"> | undefined);
          setShowAll(false);
        }}
        data={league.teams.map((team) => ({
          value: team._id,
          label: `${team.name}${team.isSelf ? " (you)" : ""}`,
        }))}
        allowDeselect={false}
      />
      <Group justify="space-between">
        <Text size="sm" c="dimmed">
          {teamsDone} of {league.teams.length} teams done
        </Text>
        <Text size="sm" fw={600}>
          {teamKeepers.length}
          {maxKeepers !== undefined ? ` of ${maxKeepers}` : ""} picked
        </Text>
      </Group>
      {rows.length > 0 && (
        <div className={glass.card} style={{ padding: 12, gap: 8 }}>
          <span className={glass.sectionLabel}>Top recommendations</span>
          {!showAll && visibleRows.length === 0 && (
            <Text size="sm" c="dimmed">
              No clear bargains on this roster this year.
            </Text>
          )}
          {visibleRows.map((row) => (
            <Group key={row.fpid} justify="space-between" wrap="nowrap" gap="sm" py={6}>
              <UnstyledButton
                onClick={() => void toggle(row)}
                disabled={busyFpid !== null || (!row.isKept && atLimit)}
                aria-pressed={row.isKept}
                aria-label={`Keep ${row.name}`}
                style={{ flex: 1, minWidth: 0, opacity: !row.isKept && atLimit ? 0.5 : 1 }}
              >
                <Group gap="sm" wrap="nowrap" style={{ minWidth: 0 }}>
                  {row.isKept ? (
                    <Check size={18} aria-hidden="true" />
                  ) : (
                    <span style={{ width: 18, flexShrink: 0 }} />
                  )}
                  <Badge color={positionColorOrDefault(row.position)} w={44} radius="sm">
                    {row.position}
                  </Badge>
                  <Text size="sm" fw={row.isKept ? 700 : 500} truncate>
                    {row.name}
                  </Text>
                </Group>
              </UnstyledButton>
              <Group gap="sm" wrap="nowrap">
                {row.isKept && row.pickId ? (
                  <KeeperCostInput
                    value={row.cost}
                    isAuction={isAuction}
                    max={isAuction ? undefined : lastRound}
                    label={`${row.name} keeper ${isAuction ? "price" : "round"}`}
                    onSave={(value) => changeCost(row, value)}
                  />
                ) : (
                  <Text size="sm">{formatCost(row.cost)}</Text>
                )}
                <Text
                  size="sm"
                  w={56}
                  ta="right"
                  c={row.gain !== null && row.gain < 0 ? "red" : "teal"}
                >
                  {formatGain(row.gain)}
                </Text>
              </Group>
            </Group>
          ))}
          {hiddenCount > 0 && (
            <Button variant="subtle" size="xs" onClick={() => setShowAll(true)}>
              + {hiddenCount} more from last season
            </Button>
          )}
          <Group justify="flex-end" gap="lg">
            <Text size="xs" c="dimmed">
              keeper cost
            </Text>
            <Text size="xs" c="dimmed">
              value this year
            </Text>
          </Group>
        </div>
      )}
      <StepError error={error} />
      {roundConflictModal}
      <SetupFooter onBack={onBack} onPrimary={onNext} disabled={busyFpid !== null} />
    </Stack>
  );
}
