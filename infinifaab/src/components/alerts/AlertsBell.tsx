import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import {
  ActionIcon,
  Button,
  Center,
  Group,
  Indicator,
  Loader,
  Popover,
  ScrollArea,
  Stack,
  Switch,
  Text,
  UnstyledButton,
} from "@mantine/core";
import { ArrowLeft, Bell, Settings } from "lucide-react";
import { getErrorMessage } from "@shared/errors";
import { glassClasses } from "@shared/glassClasses";
import {
  COMMISSIONER_ALERT_KINDS,
  TEAM_ALERT_KINDS,
  useAlertList,
  useAlertPrefs,
  useAlertSummary,
  useMarkAlertRead,
  useMarkAllAlertsRead,
  useSetAlertPref,
  type AlertKind,
  type AlertListItem,
} from "@shared-core/useAlerts";
import { openAlertLink, timeAgo } from "./alertLink";

const KIND_LABEL: Record<AlertKind, { label: string; description: string }> = {
  outbid: { label: "Outbid", description: "Another team took the lead on a player you bid on." },
  invalidBid: {
    label: "Invalid bid",
    description: "Your bid has no drop for it. Sent right away and again before the close.",
  },
  closingSoon: { label: "Closing soon", description: "A run you have bids in closes in an hour." },
  results: { label: "Results", description: "What you won, lost, or what failed, when a run closes." },
  runReport: { label: "Run report", description: "A run closed and its report is ready." },
  movesNotDone: { label: "Moves not done", description: "A win's move still isn't done on Yahoo." },
  waiverExtension: {
    label: "Waiver dates",
    description: "Failed wins whose Yahoo waiver date needs extending.",
  },
};

// The header bell (story 106): an unread count on every screen, the
// alert list, and per-kind on/off switches. Reads only the unread summary
// until it's opened.
export function AlertsBell() {
  const summary = useAlertSummary();
  const [opened, setOpened] = useState(false);
  const [view, setView] = useState<"list" | "settings">("list");

  if (!summary) return null;
  const count = summary.more ? `${summary.unreadCount}+` : summary.unreadCount;

  return (
    <Popover
      opened={opened}
      onChange={(next) => {
        setOpened(next);
        if (!next) setView("list");
      }}
      position="bottom-end"
      offset={8}
      width={360}
      classNames={{ dropdown: glassClasses.menu }}
    >
      <Popover.Target>
        <Indicator
          label={count}
          size={18}
          color="red"
          offset={4}
          disabled={summary.unreadCount === 0}
        >
          <button
            type="button"
            className={glassClasses.iconButton}
            aria-label={
              summary.unreadCount > 0 ? `Alerts, ${count} unread` : "Alerts"
            }
            onClick={() => setOpened((o) => !o)}
          >
            <Bell size={18} strokeWidth={2.5} />
          </button>
        </Indicator>
      </Popover.Target>
      <Popover.Dropdown maw="calc(100vw - 24px)" p="sm">
        {view === "list" ? (
          <AlertList
            hasUnread={summary.unreadCount > 0}
            onSettings={() => setView("settings")}
            onOpened={() => setOpened(false)}
          />
        ) : (
          <AlertSettings onBack={() => setView("list")} />
        )}
      </Popover.Dropdown>
    </Popover>
  );
}

function AlertList({
  hasUnread,
  onSettings,
  onOpened,
}: {
  hasUnread: boolean;
  onSettings: () => void;
  onOpened: () => void;
}) {
  const alerts = useAlertList(true);
  const markRead = useMarkAlertRead();
  const markAll = useMarkAllAlertsRead();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const [now] = useState(() => Date.now());

  const open = (alert: AlertListItem) => {
    if (!alert.read) {
      markRead({ alertId: alert._id }).catch((e: unknown) => setError(getErrorMessage(e, "Couldn't mark that alert read.")));
    }
    onOpened();
    openAlertLink(navigate, alert);
  };

  const readAll = async () => {
    try {
      let more = true;
      while (more) ({ more } = await markAll());
    } catch (e) {
      setError(getErrorMessage(e, "Couldn't mark your alerts read."));
    }
  };

  return (
    <Stack gap="xs">
      <Group justify="space-between" wrap="nowrap">
        <Text fw={700}>Alerts</Text>
        <Group gap={4} wrap="nowrap">
          {hasUnread && (
            <Button variant="subtle" size="compact-sm" onClick={() => void readAll()}>
              Mark all read
            </Button>
          )}
          <ActionIcon variant="subtle" aria-label="Alert settings" onClick={onSettings}>
            <Settings size={16} />
          </ActionIcon>
        </Group>
      </Group>
      {error && (
        <Text size="sm" c="red">
          {error}
        </Text>
      )}
      {alerts === undefined ? (
        <Center py="md">
          <Loader size="sm" />
        </Center>
      ) : alerts.length === 0 ? (
        <Text size="sm" c="dimmed" py="md" ta="center">
          No alerts yet. You'll see outbids, closing runs and results here.
        </Text>
      ) : (
        <ScrollArea.Autosize mah={420} type="auto">
          <Stack gap={4}>
            {alerts.map((alert) => (
              <UnstyledButton
                key={alert._id}
                onClick={() => open(alert)}
                p="xs"
                style={{
                  borderRadius: 8,
                  background: alert.read ? undefined : "var(--mantine-color-default-hover)",
                }}
              >
                <Group justify="space-between" wrap="nowrap" align="flex-start" gap="xs">
                  <Text size="sm" fw={alert.read ? 500 : 700}>
                    {alert.title}
                  </Text>
                  <Text size="xs" c="dimmed" style={{ whiteSpace: "nowrap" }}>
                    {timeAgo(alert.createdAt, now)}
                  </Text>
                </Group>
                <Text size="xs" c="dimmed" lineClamp={4} style={{ whiteSpace: "pre-line" }}>
                  {alert.body}
                </Text>
                {alert.leagueName && (
                  <Text size="xs" c="dimmed" mt={2}>
                    {alert.leagueName}
                  </Text>
                )}
              </UnstyledButton>
            ))}
          </Stack>
        </ScrollArea.Autosize>
      )}
    </Stack>
  );
}

function AlertSettings({ onBack }: { onBack: () => void }) {
  const prefs = useAlertPrefs(true);
  const setPref = useSetAlertPref();
  const [error, setError] = useState<string | null>(null);

  const kinds: AlertKind[] = [
    ...TEAM_ALERT_KINDS,
    ...(prefs?.isCommissioner ? COMMISSIONER_ALERT_KINDS : []),
  ];

  return (
    <Stack gap="sm">
      <Group gap="xs" wrap="nowrap">
        <ActionIcon variant="subtle" aria-label="Back to alerts" onClick={onBack}>
          <ArrowLeft size={16} />
        </ActionIcon>
        <Text fw={700}>Alert settings</Text>
      </Group>
      {error && (
        <Text size="sm" c="red">
          {error}
        </Text>
      )}
      {!prefs ? (
        <Center py="md">
          <Loader size="sm" />
        </Center>
      ) : (
        <Stack gap="sm">
          {prefs.isCommissioner && (
            <Text size="xs" c="dimmed" tt="uppercase" fw={600}>
              Your teams
            </Text>
          )}
          {kinds.map((kind, i) => (
            <Stack key={kind} gap={4}>
              {prefs.isCommissioner && i === TEAM_ALERT_KINDS.length && (
                <Text size="xs" c="dimmed" tt="uppercase" fw={600} mt="xs">
                  Commissioner
                </Text>
              )}
              <Switch
                label={KIND_LABEL[kind].label}
                description={KIND_LABEL[kind].description}
                checked={!prefs.off.includes(kind)}
                onChange={(e) => {
                  setError(null);
                  setPref({ kind, on: e.currentTarget.checked }).catch((err: unknown) =>
                    setError(getErrorMessage(err, "Couldn't save that setting.")),
                  );
                }}
              />
            </Stack>
          ))}
        </Stack>
      )}
    </Stack>
  );
}
