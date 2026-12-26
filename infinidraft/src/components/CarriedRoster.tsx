import { Stack } from "@mantine/core";
import { positionColorOrDefault } from "@shared/positionColors";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import { pillStyle } from "@shared/glass/pills";
import type { CarriedPlayer } from "../hooks/useCarriedPlayers";

// One team's carried roster: a line per player, with its position pill and
// a Taxi or IR note. Carried players aren't picks in this draft, so they
// have no slot, price or remove button.
export function CarriedRoster({
  players,
  onSelect,
  label = "Already on the roster",
}: {
  players: CarriedPlayer[];
  onSelect: (fpid: number) => void;
  label?: string;
}) {
  if (players.length === 0) return null;
  return (
    <Stack gap={6}>
      <span className={glass.sectionLabel}>
        {label} ({players.length})
      </span>
      {players.map((player) => (
        <div
          key={player.fpid}
          style={{ display: "flex", alignItems: "center", gap: 8, minHeight: 32 }}
        >
          <span
            className={glass.pill}
            style={{
              ...pillStyle(positionColorOrDefault(player.position)),
              width: 48,
              justifyContent: "center",
            }}
          >
            {player.position}
          </span>
          <span className={glass.gameLine} style={{ flex: 1, minWidth: 0 }}>
            <span className={glass.gameLineText}>
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  onSelect(player.fpid);
                }}
                style={{ all: "unset", cursor: "pointer", color: "var(--glass-fg)", fontWeight: 650 }}
              >
                {player.name}
              </button>
              {player.team ? ` · ${player.team}` : ""}
              {player.taxi ? " · Taxi" : player.reserve ? " · IR" : ""}
            </span>
          </span>
        </div>
      ))}
    </Stack>
  );
}
