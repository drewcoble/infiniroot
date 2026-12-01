import { useMemo, useState } from "react";
import { useMutation } from "convex/react";
import type { GenericId as Id } from "convex/values";
import { ActionIcon, Button, Group, Stack, Text } from "@mantine/core";
import { ChevronDown, ChevronUp } from "lucide-react";
import { api } from "@infinidata/api";
import { evaluate } from "@playoffRules/evaluate";
import type { PlayoffFormat } from "@playoffRules/format";
import { getErrorMessage } from "@shared/errors";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import { rankPillStyle } from "@shared/glass/pills";
import { currentInput } from "../lib/engineInput";
import type { PlayoffRules, SeasonData } from "../lib/seasonData";

// The commissioner's seeds: the standings' order, or set by hand - a
// play-in winner moved into its spot, a tiebreak the platform saw
// differently. Hand-set seeds are final at once; Back to the standings
// undoes them.
export function SeedsCard({
  seasonId,
  data,
  rules,
  format,
}: {
  seasonId: Id<"seasons">;
  data: SeasonData;
  rules: PlayoffRules;
  format: PlayoffFormat;
}) {
  const setSeedOrder = useMutation(api.infiniyoffs.rules.setSeedOrder);
  const [editing, setEditing] = useState<string[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const standings = useMemo(
    () => evaluate(format, currentInput(data, format, rules)).standings,
    [data, format, rules],
  );
  const handSet = rules.seedOrder !== null;
  const rowOf = new Map(standings.map((row) => [row.teamId, row]));
  const nameOf = new Map(data.teams.map((team) => [team.teamId as string, team.name]));
  const order = editing ?? standings.map((row) => row.teamId);

  const save = async (next: string[] | null) => {
    setSaving(true);
    setError(null);
    try {
      await setSeedOrder({ seasonId, order: next && (next as Id<"seasonTeams">[]) });
      setEditing(null);
    } catch (err) {
      setError(getErrorMessage(err, "Failed to save the seeds."));
    } finally {
      setSaving(false);
    }
  };
  const move = (from: number, to: number) => {
    if (!editing || to < 0 || to >= editing.length) return;
    const next = [...editing];
    const [teamId] = next.splice(from, 1);
    next.splice(to, 0, teamId!);
    setEditing(next);
  };

  return (
    <div className={glass.card}>
      <Stack gap="sm" p={4}>
        <Group justify="space-between" wrap="nowrap">
          <span className={glass.sectionLabel}>Seeds</span>
          <Text size="xs" c="dimmed">
            {editing ? "Editing" : handSet ? "Set by the commissioner" : "From the standings"}
          </Text>
        </Group>
        <Stack gap={4}>
          {order.map((teamId, i) => {
            const row = rowOf.get(teamId);
            const record = row
              ? `${row.wins}-${row.losses}${row.ties ? `-${row.ties}` : ""}`
              : "";
            return (
              <Group key={teamId} gap="xs" wrap="nowrap">
                <span className={glass.pill} style={rankPillStyle(false)}>
                  {i + 1}
                </span>
                <Text size="sm" fw={500} truncate style={{ flex: 1, minWidth: 0 }}>
                  {nameOf.get(teamId) ?? "Team"}
                </Text>
                <Text size="xs" c="dimmed" className="num">
                  {record} · {Math.round(row?.pointsFor ?? 0)}
                </Text>
                {editing && (
                  <Group gap={2} wrap="nowrap">
                    <ActionIcon
                      variant="subtle"
                      color="gray"
                      aria-label={`Move ${nameOf.get(teamId)} up`}
                      disabled={i === 0}
                      onClick={() => move(i, i - 1)}
                    >
                      <ChevronUp size={16} />
                    </ActionIcon>
                    <ActionIcon
                      variant="subtle"
                      color="gray"
                      aria-label={`Move ${nameOf.get(teamId)} down`}
                      disabled={i === order.length - 1}
                      onClick={() => move(i, i + 1)}
                    >
                      <ChevronDown size={16} />
                    </ActionIcon>
                  </Group>
                )}
              </Group>
            );
          })}
        </Stack>
        {editing && (
          <Text size="xs" c="dimmed">
            Seeds set by hand are final right away.
          </Text>
        )}
        {error && (
          <Text size="sm" c="red">
            {error}
          </Text>
        )}
        {editing ? (
          <Group justify="flex-end" gap="xs">
            <Button variant="default" onClick={() => setEditing(null)}>
              Cancel
            </Button>
            <Button loading={saving} onClick={() => void save(editing)}>
              Save seeds
            </Button>
          </Group>
        ) : (
          <Group justify="flex-end" gap="xs">
            {handSet && (
              <Button variant="subtle" loading={saving} onClick={() => void save(null)}>
                Back to the standings
              </Button>
            )}
            <Button onClick={() => setEditing(order)}>
              {handSet ? "Edit seeds" : "Set by hand"}
            </Button>
          </Group>
        )}
      </Stack>
    </div>
  );
}
