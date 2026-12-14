import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Box, Button, Group, Notification, Text } from "@mantine/core";
import { useAlertSummary, useMarkAlertRead } from "@shared-core/useAlerts";
import { openAlertLink } from "./alertLink";

// A banner for urgent alerts (outbid, invalid bid) that arrive while the
// app is open (story 106). Only alerts newer than this page load show, one
// at a time; dismissing hides it here and leaves it unread in the bell.
// Reuses the header's summary subscription, so it costs no extra read.
export function AlertsBanner() {
  const summary = useAlertSummary();
  const markRead = useMarkAlertRead();
  const navigate = useNavigate();
  const [since] = useState(() => Date.now());
  // An outbid alert that refreshes gets a new createdAt, so it shows again.
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());

  const alert = summary?.urgent.find(
    (a) => a.createdAt > since && !dismissed.has(`${a._id}:${a.createdAt}`),
  );
  if (!alert) return null;

  const dismiss = () =>
    setDismissed((prev) => new Set(prev).add(`${alert._id}:${alert.createdAt}`));

  return (
    <Box
      pos="fixed"
      top={72}
      left="50%"
      style={{ transform: "translateX(-50%)", zIndex: 300 }}
      w="min(480px, calc(100vw - 24px))"
    >
      <Notification
        color="red"
        title={alert.title}
        onClose={dismiss}
        closeButtonProps={{ "aria-label": "Dismiss alert" }}
        withBorder
      >
        <Text size="sm">{alert.body}</Text>
        <Group justify="flex-end" mt="xs">
          <Button
            size="compact-sm"
            variant="light"
            onClick={() => {
              dismiss();
              void markRead({ alertId: alert._id }).catch(() => undefined);
              openAlertLink(navigate, alert);
            }}
          >
            View
          </Button>
        </Group>
      </Notification>
    </Box>
  );
}
