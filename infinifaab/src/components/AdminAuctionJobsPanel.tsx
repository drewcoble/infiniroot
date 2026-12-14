import { useQuery } from "convex/react";
import { Badge, Card, Center, Group, Loader, Stack, Text, Title } from "@mantine/core";
import { api } from "@infinidata/api";
import { useCurrentUser } from "@shared-core/useCurrentUser";
import { formatSyncTime } from "../lib/formatSyncTime";

// Super-admin only: every InfiniFaab scheduled job failing in any league
// (story 112, convex/infinileague/auction/jobHealth.ts), longest failing
// first, with the raw error commissioners never see. Renders nothing for
// anyone else - the /admin route's own panel already says so.
const JOB_NAMES = {
  rosterSync: "Roster sync",
  close: "Run close",
  dropDetection: "Drop detection",
  waiverRefresh: "Waiver refresh",
  cycleBackstop: "Cycle backstop",
} as const;

export function AdminAuctionJobsPanel() {
  const currentUser = useCurrentUser();
  const isSuperAdmin = currentUser?.role === "super-admin";
  const rows = useQuery(
    api.infinileague.auction.jobHealth.listFailingAuctionJobs,
    isSuperAdmin ? {} : "skip",
  );
  if (!isSuperAdmin) return null;

  return (
    <Stack gap="sm" maw={720} mx="auto" w="100%">
      <Title order={2}>Admin: Failing jobs</Title>
      {rows === undefined ? (
        <Center py="md">
          <Loader size="sm" />
        </Center>
      ) : rows.length === 0 ? (
        <Card padding="lg">
          <Text size="sm" c="dimmed">
            Every scheduled job is working in every league.
          </Text>
        </Card>
      ) : (
        rows.map((row) => (
          <Card padding="md" key={row.id}>
            <Stack gap={4}>
              <Group justify="space-between" wrap="nowrap">
                <Text fw={600}>
                  {row.leagueName}
                  {row.year ? ` (${row.year})` : ""}
                </Text>
                <Badge color="red">{JOB_NAMES[row.job]}</Badge>
              </Group>
              <Text size="sm">
                Failing since {formatSyncTime(row.failingSince)}, {row.consecutiveFailures}{" "}
                {row.consecutiveFailures === 1 ? "failure" : "failures"} in a row.
                {row.lastSuccessAt !== null
                  ? ` Last worked ${formatSyncTime(row.lastSuccessAt)}.`
                  : " Hasn't worked yet."}
              </Text>
              {row.lastError && (
                <Text size="sm" c="dimmed" style={{ wordBreak: "break-word" }}>
                  {row.lastErrorAt !== null ? `${formatSyncTime(row.lastErrorAt)}: ` : ""}
                  {row.lastError}
                </Text>
              )}
            </Stack>
          </Card>
        ))
      )}
    </Stack>
  );
}
