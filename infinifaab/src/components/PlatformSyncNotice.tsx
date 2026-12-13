import { useState } from "react";
import type { GenericId as Id } from "convex/values";
import { Alert, Button, Stack, Text } from "@mantine/core";
import { getErrorMessage } from "@shared/errors";
import { formatSyncTime } from "../lib/formatSyncTime";
import {
  usePlatformSyncStatus,
  useStartYahooReconnect,
} from "@shared-core/usePlatformSyncStatus";

// The commissioner's Dashboard notice while InfiniFaab can't sync rosters
// from the league's platform (convex/infinileague/auction/platformSync.ts):
// closes still run, but their results are marked rosters not confirmed.
// When Yahoo's connection is the problem, Reconnect Yahoo fixes it - Yahoo
// sends the commissioner back here, and the sync runs right away.
export function PlatformSyncNotice({ seasonId }: { seasonId: Id<"seasons"> }) {
  const status = usePlatformSyncStatus(seasonId);
  const startReconnect = useStartYahooReconnect();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!status?.provider || (!status.failing && !status.needsYahooReconnect)) return null;

  const handleReconnect = async () => {
    setBusy(true);
    setError(null);
    try {
      window.location.href = await startReconnect(seasonId);
    } catch (err) {
      setError(getErrorMessage(err, "Couldn't start the Yahoo connection."));
      setBusy(false);
    }
  };

  return (
    <Alert color="red" variant="light" title={`Rosters aren't syncing from ${status.provider}`}>
      <Stack gap="xs">
        <Text size="sm">
          {status.failingSince !== null
            ? `InfiniFaab hasn't been able to read rosters since ${formatSyncTime(status.failingSince)}. `
            : `InfiniFaab can't read rosters from ${status.provider} right now. `}
          Auctions still close on time, but their results are marked rosters not confirmed until a
          sync works.
        </Text>
        {status.needsYahooReconnect ? (
          <div>
            <Button size="xs" color="red" loading={busy} onClick={handleReconnect}>
              Reconnect Yahoo
            </Button>
          </div>
        ) : (
          <Text size="sm" c="dimmed">
            InfiniFaab tries again every 30 minutes and right before each close.
          </Text>
        )}
        {error && (
          <Text size="sm" c="red">
            {error}
          </Text>
        )}
      </Stack>
    </Alert>
  );
}
