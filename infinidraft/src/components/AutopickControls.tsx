import { useState } from "react";
import { Text } from "@mantine/core";
import { useMutation, useQuery } from "convex/react";
import { api } from "@infinidata/api";
import type { Id } from "@infinidata/dataModel";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import { getErrorMessage } from "@shared/errors";

interface AutopickControlsProps {
  seasonId: Id<"seasons">;
  teams: ReadonlyArray<{ _id: Id<"seasonTeams">; name: string }>;
  // The team the host is picking as - the one the on/off button acts on.
  pickingTeamId: Id<"seasonTeams"> | null;
}

// Story 459: which teams are on autopick, and the host's switch for the
// team they're picking as. A team whose clock runs out goes on autopick
// and stays on until the host turns it off here or enters a pick for it.
// Shown only while a pick clock runs, since autopick only fires when a
// clock ends.
export function AutopickControls({
  seasonId,
  teams,
  pickingTeamId,
}: AutopickControlsProps) {
  const autopickTeams = useQuery(api.infinidraft.draft.autopick.listAutopickTeams, {
    seasonId,
  });
  const setTeamAutopick = useMutation(api.infinidraft.draft.autopick.setTeamAutopick);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!autopickTeams) return null;

  const onAutopick = new Set(autopickTeams.map((row) => row.teamId));
  const nameOf = (teamId: Id<"seasonTeams">) =>
    teams.find((team) => team._id === teamId)?.name ?? "—";
  const toggle = async (teamId: Id<"seasonTeams">, enabled: boolean) => {
    setError(null);
    setBusy(true);
    try {
      await setTeamAutopick({ seasonId, teamId, enabled });
    } catch (err) {
      setError(getErrorMessage(err, "Couldn't change autopick."));
    } finally {
      setBusy(false);
    }
  };
  const pickingIsOn = pickingTeamId !== null && onAutopick.has(pickingTeamId);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      {autopickTeams.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <span className={glass.sectionLabel}>On autopick</span>
          <Text size="sm">
            {autopickTeams.map((row) => nameOf(row.teamId)).join(" · ")}
          </Text>
        </div>
      )}
      {pickingTeamId && (
        <div className={glass.actionRow}>
          <button
            type="button"
            className={glass.actionButton}
            disabled={busy}
            onClick={() => void toggle(pickingTeamId, !pickingIsOn)}
          >
            {pickingIsOn
              ? `Turn off autopick for ${nameOf(pickingTeamId)}`
              : `Autopick for ${nameOf(pickingTeamId)}`}
          </button>
        </div>
      )}
      {error && (
        <Text c="red" size="sm">
          {error}
        </Text>
      )}
    </div>
  );
}
