import { useState } from "react";
import { useMutation } from "convex/react";
import { api } from "@infinidata/api";
import { Badge, Group, Stack, Text } from "@mantine/core";
import { CountStepper } from "@shared/NumberStepper";
import { positionColorOrDefault } from "@shared/positionColors";
import type { RosterSlotCounts } from "../../lib/rosterSlots";
import { SetupFooter, StepError } from "./SetupChrome";
import { useStepSave, type StepProps } from "./stepSave";
import { useSaveSeasonFields } from "./useSetupLeague";

// Drew's order (Dec 22): SFLEX right below QB, FLEX above TE, bench last.
const ROWS: Array<{ key: keyof RosterSlotCounts; label: string; name: string }> = [
  { key: "QB", label: "QB", name: "Quarterback" },
  { key: "SUPERFLEX", label: "SFLEX", name: "Superflex" },
  { key: "RB", label: "RB", name: "Running back" },
  { key: "WR", label: "WR", name: "Wide receiver" },
  { key: "FLEX", label: "FLEX", name: "Flex" },
  { key: "TE", label: "TE", name: "Tight end" },
  { key: "K", label: "K", name: "Kicker" },
  { key: "DST", label: "DST", name: "Defense" },
  { key: "BENCH", label: "BN", name: "Bench" },
];

export function RosterStep({ league, header, onBack, onNext }: StepProps) {
  const [slots, setSlots] = useState<RosterSlotCounts>(league.season.rosterSlots);
  const save = useSaveSeasonFields();
  const { saving, error, run } = useStepSave(onNext);
  const perTeam = Object.values(slots).reduce((sum, n) => sum + n, 0);
  const total = perTeam * league.season.teamCount;
  const isAuction = (league.season.draftType ?? "auction") === "auction";
  const changed = ROWS.some(({ key }) => slots[key] !== league.season.rosterSlots[key]);
  // Dynasty only (story 477): taxi spots hold extra young players and
  // aren't drafted into, so they stay out of the drafted count below.
  const isDynasty = league.season.leagueType === "dynasty";
  const [taxi, setTaxi] = useState(league.season.taxiSlots ?? 0);
  const setTaxiSlots = useMutation(api.infinidraft.draft.setup.setTaxiSlots);
  const taxiChanged = isDynasty && taxi !== (league.season.taxiSlots ?? 0);

  return (
    <Stack gap="lg">
      {header("Roster spots", "Starters first, then the bench.")}
      <Stack gap="xs">
        {ROWS.map(({ key, label, name }) => (
          <Group key={key} justify="space-between" wrap="nowrap">
            <Group gap="sm" wrap="nowrap">
              {/* The app's own position colors (SFLEX is its brown). */}
              <Badge
                color={positionColorOrDefault(label)}
                variant="filled"
                w={56}
                radius="sm"
              >
                {label}
              </Badge>
              <Text size="sm">{name}</Text>
            </Group>
            <CountStepper
              value={slots[key]}
              onChange={(value) =>
                setSlots((prev) => ({ ...prev, [key]: value ?? 0 }))
              }
              min={key === "BENCH" ? 0 : 0}
              max={key === "BENCH" ? 20 : 6}
              label={name}
            />
          </Group>
        ))}
        {isDynasty && (
          <Group justify="space-between" wrap="nowrap">
            <Group gap="sm" wrap="nowrap">
              <Badge color={positionColorOrDefault("TAXI")} variant="filled" w={56} radius="sm">
                TAXI
              </Badge>
              <Text size="sm">Taxi squad</Text>
            </Group>
            <CountStepper
              value={taxi}
              onChange={(value) => setTaxi(value ?? 0)}
              min={0}
              max={10}
              label="Taxi squad"
            />
          </Group>
        )}
      </Stack>
      <Text size="sm" c="dimmed">
        {isAuction
          ? `${perTeam} spots per team, so ${total} players drafted.`
          : `${perTeam} spots per team, so ${perTeam} rounds and ${total} players drafted.`}
      </Text>
      <StepError error={error} />
      <SetupFooter
        onBack={onBack}
        loading={saving}
        disabled={perTeam === 0}
        onPrimary={() =>
          void run(async () => {
            if (changed) await save(league.season, { rosterSlots: slots });
            if (taxiChanged) {
              await setTaxiSlots({ seasonId: league.season._id, taxiSlots: taxi });
            }
          })
        }
      />
    </Stack>
  );
}
