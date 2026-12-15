import { Menu, ScrollArea } from "@mantine/core";
import { Check, ChevronDown } from "lucide-react";
import glass from "@shared/glass/GlassMatchupCard.module.css";

// The Players tab's leading-team filter (story 102): a glass chip that
// opens a menu of the fantasy teams currently leading a player on the
// board (public, like the board itself). null shows every team.
export function TeamFilterChip({
  teams,
  value,
  onChange,
}: {
  teams: string[];
  value: string | null;
  onChange: (team: string | null) => void;
}) {
  return (
    <Menu position="bottom-end" withinPortal>
      <Menu.Target>
        <button
          type="button"
          className={`${glass.filterChip} ${value ? glass.filterChipSelected : ""}`}
          aria-label={value ? `Leading team: ${value}` : "Leading team: all teams"}
          style={{ height: 36, display: "inline-flex", alignItems: "center", gap: 4 }}
        >
          {value ?? "All teams"}
          <ChevronDown size={14} aria-hidden />
        </button>
      </Menu.Target>
      <Menu.Dropdown>
        <ScrollArea.Autosize mah={320} type="auto">
          <Menu.Item
            onClick={() => onChange(null)}
            rightSection={value === null ? <Check size={14} /> : null}
          >
            All teams
          </Menu.Item>
          {teams.map((team) => (
            <Menu.Item
              key={team}
              onClick={() => onChange(team)}
              rightSection={value === team ? <Check size={14} /> : null}
            >
              {team}
            </Menu.Item>
          ))}
        </ScrollArea.Autosize>
      </Menu.Dropdown>
    </Menu>
  );
}
