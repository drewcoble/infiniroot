import { useEffect, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import type { GenericId as Id } from "convex/values";
import {
  Alert,
  Anchor,
  Badge,
  Button,
  Card,
  Center,
  Divider,
  Group,
  Loader,
  SegmentedControl,
  Select,
  Stack,
  Switch,
  Text,
  Title,
} from "@mantine/core";
import { Check, Copy, Share2 } from "lucide-react";
import { EditableNumberStepper } from "@shared/NumberStepper";
import { getErrorMessage } from "@shared/errors";
import { FaabTradesSettingCard } from "../../../components/FaabTradesSettingCard";
import { HowTiesWork } from "../../../components/HowTiesWork";
import { formatSyncTime } from "../../../lib/formatSyncTime";
import { SeasonCalendarCard } from "../../../components/SeasonCalendarCard";
import { WaiverOrderCard } from "../../../components/WaiverOrderCard";
import { WaiverSettingsNotice } from "../../../components/WaiverSettingsNotice";
import { copyToClipboard } from "../../../lib/clipboard";
import { useAuctionSettings, type AuctionSettings } from "@shared-core/useAuctionSettings";
import { useCreateTeamInvite } from "@shared-core/useCreateTeamInvite";
import { useMyParticipation } from "@shared-core/useMyParticipation";
import { usePlatformSyncStatus } from "@shared-core/usePlatformSyncStatus";
import { useRemoveTeamMember } from "@shared-core/useRemoveTeamMember";
import { useRevokeTeamInvite } from "@shared-core/useRevokeTeamInvite";
import { useScheduleTiming, type ScheduleTimingArgs } from "@shared-core/useScheduleTiming";
import { useTeamInvites, type TeamInviteRow } from "@shared-core/useTeamInvites";
import { useUpdateAuctionSettings } from "@shared-core/useUpdateAuctionSettings";

export const Route = createFileRoute("/league/$leagueId/settings")({
  component: SettingsTab,
});

// When InfiniFaab last read rosters from the league's platform - it syncs
// every 30 minutes and right before each close
// (convex/infinileague/auction/platformSync.ts).
function RosterSyncCard({ seasonId }: { seasonId: Id<"seasons"> }) {
  const status = usePlatformSyncStatus(seasonId);
  if (!status?.provider) return null;
  return (
    <Card padding="md" radius="md">
      <Stack gap={4}>
        <Title order={5}>Roster sync</Title>
        <Text size="sm">
          {status.lastSyncedAt !== null
            ? `Rosters last synced from ${status.provider}: ${formatSyncTime(status.lastSyncedAt)}`
            : `Rosters haven't synced from ${status.provider} yet.`}
        </Text>
        <Text size="xs" c="dimmed">
          InfiniFaab syncs every 30 minutes and right before each auction closes.
        </Text>
      </Stack>
    </Card>
  );
}

// "4 hr 59 min", "2 hr", "2 days 4 hr" - rounded down to the minute.
function formatDuration(ms: number): string {
  const totalMinutes = Math.max(0, Math.floor(ms / 60000));
  const days = Math.floor(totalMinutes / (24 * 60));
  const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
  const minutes = totalMinutes % 60;
  const parts: string[] = [];
  if (days > 0) parts.push(`${days} ${days === 1 ? "day" : "days"}`);
  if (hours > 0) parts.push(`${hours} hr`);
  if (minutes > 0 && days === 0) parts.push(`${minutes} min`);
  return parts.length > 0 ? parts.join(" ") : "0 min";
}

// "Wednesday 2:59 AM ET" - the auction's own time zone, like the close.
function formatEastern(at: number): string {
  const label = new Date(at).toLocaleString("en-US", {
    timeZone: "America/New_York",
    weekday: "long",
    hour: "numeric",
    minute: "2-digit",
  });
  return `${label} ET`;
}

// Story 89: whether the schedule leaves the commissioner time to add
// winners on the platform before the players clear waivers there - from
// the form's unsaved values, so it follows edits before Save. Yahoo only
// for now (convex/lib/platformTiming.ts); renders nothing elsewhere.
function ScheduleTimingNote({
  seasonId,
  schedule,
}: {
  seasonId: Id<"seasons">;
  schedule: ScheduleTimingArgs;
}) {
  const timing = useScheduleTiming(seasonId, schedule, true);
  if (!timing) return null;
  const { weekly, daily } = timing;
  const min = formatDuration(timing.minWindowMs);
  return (
    <Stack gap={6}>
      <Text size="sm" fw={500}>
        Time to add winners on Yahoo
      </Text>
      {weekly.status === "afterPlatformRun" ? (
        <Alert color="yellow" variant="light">
          This close comes after Yahoo&apos;s weekly waiver run ({formatEastern(weekly.platformRunAt)}),
          so the week&apos;s waiver players become free agents on Yahoo before InfiniFaab&apos;s
          results are in. Pick a close before Yahoo&apos;s run, like Tuesday night.
        </Alert>
      ) : (
        <Text size="sm">
          Weekly run: {formatDuration(weekly.windowMs)} from your close to Yahoo&apos;s waiver run (
          {formatEastern(weekly.platformRunAt)}).
        </Text>
      )}
      {weekly.status === "tooShort" && (
        <Alert color="yellow" variant="light">
          That&apos;s under {min}. Players still on Yahoo waivers become free agents at
          Yahoo&apos;s waiver run, so there may not be time to add every winner. An earlier
          close gives you more time.
        </Alert>
      )}
      {daily.status === "clearsBeforeClose" ? (
        <Alert color="yellow" variant="light">
          Some dropped players clear Yahoo waivers before their InfiniFaab run closes, and any
          manager can add them first. Set the days until a dropped player is up for bid to 1, or
          close earlier in the day.
        </Alert>
      ) : (
        <Text size="sm">
          Dropped players: a player dropped just after midnight clears Yahoo waivers{" "}
          {formatDuration(daily.windowMs)} after their run closes.
        </Text>
      )}
      {daily.status === "tooShort" && (
        <Alert color="yellow" variant="light">
          That&apos;s under {min} to add a dropped player&apos;s winner before the player becomes
          a free agent on Yahoo. An earlier close gives you more time.
        </Alert>
      )}
      <Text size="xs" c="dimmed">
        Based on InfiniFaab&apos;s recommended Yahoo settings: Game Time - Tuesday waivers, with
        players on waivers for {daily.platformWaiverDays} days.
      </Text>
    </Stack>
  );
}

const WEEKDAY_OPTIONS = [
  { value: "0", label: "Sunday" },
  { value: "1", label: "Monday" },
  { value: "2", label: "Tuesday" },
  { value: "3", label: "Wednesday" },
  { value: "4", label: "Thursday" },
  { value: "5", label: "Friday" },
  { value: "6", label: "Saturday" },
];

function SettingsTab() {
  const { leagueId } = Route.useParams();
  const seasonId = leagueId as Id<"seasons">;

  const participation = useMyParticipation(seasonId);
  const settings = useAuctionSettings(seasonId);
  const isCommissioner = participation?.isCommissioner ?? false;
  const invites = useTeamInvites(seasonId, isCommissioner);

  const updateSettings = useUpdateAuctionSettings();
  const createInvite = useCreateTeamInvite();
  const revokeInvite = useRevokeTeamInvite();
  const removeMember = useRemoveTeamMember();

  const [form, setForm] = useState<AuctionSettings | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [howTiesOpen, setHowTiesOpen] = useState(false);

  useEffect(() => {
    if (settings && !form) setForm(settings);
  }, [settings, form]);

  if (participation === undefined || settings === undefined || !form) {
    return (
      <Center py="xl">
        <Loader />
      </Center>
    );
  }

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      // No timeZone field - the auction schedule always runs on Eastern
      // Time now, not a per-league setting (see convex/infinileague/
      // auction/settings.ts's AUCTION_TIME_ZONE) - spreading the whole
      // `form` object here would fail Convex's arg validation, since that
      // field no longer exists on updateAuctionSettings at all.
      await updateSettings({
        seasonId,
        enabled: form.enabled,
        closeWeekday: form.closeWeekday,
        closeHour: form.closeHour,
        closeMinute: form.closeMinute,
        minIncrement: form.minIncrement,
        startingBid: form.startingBid,
        antiSnipeMinutes: form.antiSnipeMinutes,
        dropDelayDays: form.dropDelayDays,
      });
      setSaved(true);
    } catch (err) {
      setError(getErrorMessage(err, "Failed to save settings."));
    } finally {
      setSaving(false);
    }
  };

  // closeHour is stored/interpreted as 24h Eastern time throughout the
  // backend (convex/lib/timezone.ts's nextWeeklyOccurrence) - this form
  // only converts to/from a 12h + AM/PM display, same convention any real
  // clock picker uses. 0 and 12 (24h) both display as "12" (12 AM/12 PM).
  const hour12 = form.closeHour % 12 === 0 ? 12 : form.closeHour % 12;
  const isPM = form.closeHour >= 12;

  const handleHour12Change = (value: number | undefined) => {
    if (value === undefined) return;
    const clamped = Math.min(12, Math.max(1, value));
    setForm({ ...form, closeHour: (clamped % 12) + (isPM ? 12 : 0) });
  };

  const handleAmPmChange = (value: string) => {
    const pm = value === "PM";
    setForm({ ...form, closeHour: (hour12 % 12) + (pm ? 12 : 0) });
  };

  return (
    <Stack gap="lg">
      <WaiverSettingsNotice seasonId={seasonId} isCommissioner={isCommissioner} />
      <Card padding="md" radius="md">
        <Stack gap="sm">
          <Title order={5}>Auction schedule</Title>
          <Switch
            label="Auction enabled"
            checked={form.enabled}
            disabled={!isCommissioner}
            onChange={(e) => setForm({ ...form, enabled: e.currentTarget.checked })}
          />
          <Select
            label="Closes on"
            data={WEEKDAY_OPTIONS}
            value={String(form.closeWeekday)}
            disabled={!isCommissioner}
            onChange={(value) =>
              value && setForm({ ...form, closeWeekday: Number(value) })
            }
          />
          <Group align="flex-end">
            <Stack gap={4}>
              <Text size="sm" fw={500}>
                Hour
              </Text>
              <EditableNumberStepper
                value={hour12}
                onChange={handleHour12Change}
                min={1}
                max={12}
                step={1}
                width={80}
                label="hour"
                disabled={!isCommissioner}
              />
            </Stack>
            <Stack gap={4}>
              <Text size="sm" fw={500}>
                Minute
              </Text>
              <EditableNumberStepper
                value={form.closeMinute}
                onChange={(value) =>
                  value !== undefined && setForm({ ...form, closeMinute: value })
                }
                min={0}
                max={55}
                step={5}
                width={80}
                label="minute"
                disabled={!isCommissioner}
              />
            </Stack>
            <SegmentedControl
              data={["AM", "PM"]}
              value={isPM ? "PM" : "AM"}
              onChange={handleAmPmChange}
              disabled={!isCommissioner}
            />
          </Group>
          <Text size="sm" c="dimmed">
            Times are in Eastern Time (ET).
          </Text>
          <Group align="flex-end">
            <Stack gap={4}>
              <Text size="sm" fw={500}>
                Starting bid ($)
              </Text>
              <EditableNumberStepper
                value={form.startingBid}
                onChange={(value) =>
                  value !== undefined && setForm({ ...form, startingBid: value })
                }
                min={0}
                width={90}
                label="starting bid"
                disabled={!isCommissioner}
              />
            </Stack>
            <Stack gap={4}>
              <Text size="sm" fw={500}>
                Minimum increment ($)
              </Text>
              <EditableNumberStepper
                value={form.minIncrement}
                onChange={(value) =>
                  value !== undefined && setForm({ ...form, minIncrement: value })
                }
                min={1}
                width={90}
                label="minimum increment"
                disabled={!isCommissioner}
              />
            </Stack>
            <Stack gap={4}>
              <Text size="sm" fw={500}>
                Anti-snipe extension (min)
              </Text>
              <EditableNumberStepper
                value={form.antiSnipeMinutes}
                onChange={(value) =>
                  value !== undefined && setForm({ ...form, antiSnipeMinutes: value })
                }
                min={0}
                width={90}
                label="anti-snipe extension"
                disabled={!isCommissioner}
              />
            </Stack>
          </Group>
          <Group gap={6}>
            <Text size="sm">Ties: first bid wins, with a waiver option.</Text>
            <Anchor component="button" type="button" size="sm" onClick={() => setHowTiesOpen(true)}>
              How ties work
            </Anchor>
          </Group>
          <Stack gap={4}>
            <Text size="sm" fw={500}>
              Days until a dropped player is up for bid
            </Text>
            <Text size="xs" c="dimmed">
              Dropped players run in that day's auction at your close time.
            </Text>
            <EditableNumberStepper
              value={form.dropDelayDays}
              onChange={(value) =>
                value !== undefined && setForm({ ...form, dropDelayDays: value })
              }
              min={1}
              max={7}
              width={90}
              label="days until a dropped player is up for bid"
              disabled={!isCommissioner}
            />
          </Stack>
          {isCommissioner && (
            <ScheduleTimingNote
              seasonId={seasonId}
              schedule={{
                closeWeekday: form.closeWeekday,
                closeHour: form.closeHour,
                closeMinute: form.closeMinute,
                dropDelayDays: form.dropDelayDays,
              }}
            />
          )}
          {!isCommissioner && (
            <Text size="sm" c="dimmed">
              Only the commissioner can change these settings.
            </Text>
          )}
          {isCommissioner && (
            <Group>
              <Button onClick={() => void handleSave()} loading={saving}>
                Save
              </Button>
              {saved && (
                <Text size="sm" c="green">
                  Saved.
                </Text>
              )}
            </Group>
          )}
          {error && (
            <Alert color="red" variant="light">
              {error}
            </Alert>
          )}
        </Stack>
      </Card>

      <SeasonCalendarCard seasonId={seasonId} isCommissioner={isCommissioner} settings={settings} />
      <WaiverOrderCard seasonId={seasonId} isCommissioner={isCommissioner} />
      <FaabTradesSettingCard
        seasonId={seasonId}
        isCommissioner={isCommissioner}
        allowed={settings.faabTradesAllowed}
        faabMode={settings.faabMode}
      />
      <RosterSyncCard seasonId={seasonId} />
      <HowTiesWork opened={howTiesOpen} onClose={() => setHowTiesOpen(false)} />

      {isCommissioner && (
        <Card padding="md" radius="md">
          <Stack gap="sm">
            <Title order={5}>Invite team owners</Title>
            <Text size="sm" c="dimmed">
              Send each team's real owner their own link - anyone who redeems it
              can bid for that team.
            </Text>
            {invites !== undefined && invites.length > 0 && (
              <Text size="sm">
                {invites.filter((row) => row.members.length > 0).length} of {invites.length}{" "}
                teams joined
              </Text>
            )}
            {invites === undefined ? (
              <Center py="md">
                <Loader size="sm" />
              </Center>
            ) : (
              <Stack gap={8}>
                {invites.map((row) => (
                  <InviteRow
                    key={row.teamId}
                    row={row}
                    seasonId={seasonId}
                    onGenerate={() => void createInvite({ seasonId, teamId: row.teamId as Id<"seasonTeams"> })}
                    onRevoke={() => void revokeInvite({ seasonId, teamId: row.teamId as Id<"seasonTeams"> })}
                    onRemoveMember={(userId) =>
                      void removeMember({
                        seasonId,
                        teamId: row.teamId as Id<"seasonTeams">,
                        userId: userId as Id<"users">,
                      })
                    }
                  />
                ))}
              </Stack>
            )}
          </Stack>
        </Card>
      )}
    </Stack>
  );
}

interface InviteRowProps {
  row: TeamInviteRow;
  seasonId: Id<"seasons">;
  onGenerate: () => void;
  onRevoke: () => void;
  onRemoveMember: (userId: string) => void;
}

function InviteRow({ row, onGenerate, onRevoke, onRemoveMember }: InviteRowProps) {
  const joinUrl = row.token ? `${window.location.origin}/join/${row.token}` : null;
  const [copied, setCopied] = useState(false);
  // Phones get the system share sheet, to resend the link by text or any
  // app (story 109); desktop browsers without it keep Copy link.
  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";
  const joined = row.members.length > 0;

  const handleCopy = async () => {
    if (!joinUrl) return;
    const success = await copyToClipboard(joinUrl);
    if (success) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  const handleShare = async () => {
    if (!joinUrl) return;
    try {
      await navigator.share({
        title: "InfiniFaab invite",
        text: `Join ${row.teamName} on InfiniFaab`,
        url: joinUrl,
      });
    } catch {
      // Closed the share sheet - nothing to do.
    }
  };

  return (
    <Card padding="xs" radius="md">
      <Stack gap={6}>
        {/* Wraps on a phone, so the buttons drop under the team name. */}
        <Group justify="space-between" wrap="wrap" gap={6}>
          <Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
            <Text size="sm" fw={500} truncate>
              {row.teamName}
            </Text>
            <Badge
              size="sm"
              variant="light"
              color={joined ? "green" : joinUrl ? "yellow" : "gray"}
            >
              {joined ? "Joined" : joinUrl ? "Not joined" : "No link"}
            </Badge>
          </Group>
          {joinUrl ? (
            <Group gap={6} wrap="nowrap">
              {canShare && (
                <Button
                  size="xs"
                  variant="light"
                  leftSection={<Share2 size={14} />}
                  onClick={() => void handleShare()}
                >
                  Share
                </Button>
              )}
              <Button
                size="xs"
                variant="light"
                leftSection={copied ? <Check size={14} /> : <Copy size={14} />}
                onClick={() => void handleCopy()}
              >
                {copied ? "Copied" : "Copy link"}
              </Button>
              <Button size="xs" variant="subtle" color="red" onClick={onRevoke}>
                Revoke
              </Button>
            </Group>
          ) : (
            <Button size="xs" variant="light" onClick={onGenerate}>
              Generate link
            </Button>
          )}
        </Group>
        {joinUrl && (
          <Text
            size="xs"
            c="dimmed"
            style={{ userSelect: "all", wordBreak: "break-all" }}
          >
            {joinUrl}
          </Text>
        )}
        {row.members.length > 0 && (
          <>
            <Divider />
            {row.members.map((member) => (
              <Group key={member.userId} justify="space-between" wrap="nowrap">
                <Text size="xs" c="dimmed" truncate>
                  {member.name ?? "Unnamed user"} - joined {formatJoinedDate(member.joinedAt)}
                </Text>
                <Button
                  size="compact-xs"
                  variant="subtle"
                  color="red"
                  onClick={() => onRemoveMember(member.userId)}
                >
                  Remove
                </Button>
              </Group>
            ))}
          </>
        )}
      </Stack>
    </Card>
  );
}

// "Dec 14" - when a manager joined from their link.
function formatJoinedDate(at: number): string {
  return new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}
