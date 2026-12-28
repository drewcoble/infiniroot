import { useEffect, useState } from "react";
import type { GenericId as Id } from "convex/values";
import {
  ActionIcon,
  Alert,
  Button,
  Card,
  Center,
  Group,
  Loader,
  Stack,
  Text,
  Title,
} from "@mantine/core";
import { ChevronDown, ChevronUp } from "lucide-react";
import { getErrorMessage } from "@shared/errors";
import {
  useReseedWaiverOrder,
  useSetWaiverOrder,
  useWaiverOrder,
  type WaiverOrderRow,
} from "@shared-core/useWaiverOrder";

interface WaiverOrderCardProps {
  seasonId: Id<"seasons">;
  isCommissioner: boolean;
}

// InfiniFaab's own waiver order (convex/infinileague/auction/waiverOrder.ts)
// - every team sees it; the commissioner can reorder it or re-seed it from
// the league's platform when the two differ.
export function WaiverOrderCard({ seasonId, isCommissioner }: WaiverOrderCardProps) {
  const order = useWaiverOrder(seasonId);
  const setWaiverOrder = useSetWaiverOrder();
  const reseedWaiverOrder = useReseedWaiverOrder();

  // The commissioner's unsaved reorder; null = showing the saved order.
  const [draft, setDraft] = useState<WaiverOrderRow[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A tie win at close can move the saved order under an open draft -
  // start the draft over rather than saving a stale one.
  useEffect(() => {
    setDraft(null);
  }, [order]);

  if (order === undefined) {
    return (
      <Card padding="md" radius="md">
        <Center py="md">
          <Loader size="sm" />
        </Center>
      </Card>
    );
  }

  const rows = draft ?? order.teams;
  const unpositioned = order.teams.filter((t) => t.position === null);

  const move = (index: number, delta: number) => {
    const next = [...rows];
    const [row] = next.splice(index, 1);
    if (!row) return;
    next.splice(index + delta, 0, row);
    setDraft(next);
  };

  const run = async (action: () => Promise<unknown>, fallback: string) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      setDraft(null);
    } catch (err) {
      setError(getErrorMessage(err, fallback));
    } finally {
      setBusy(false);
    }
  };

  const provider = order.provider ?? "your platform";

  return (
    <Card padding="md" radius="md">
      <Stack gap="sm">
        <Title order={5}>Waiver order</Title>
        <Text size="sm" c="dimmed">
          Your spot to apply in a tie. A win on waiver moves you to the bottom.
        </Text>
        <Stack gap={4}>
          {rows.map((row, index) => (
            <Group key={row.teamId} justify="space-between" wrap="nowrap" gap="xs">
              <Text size="sm" truncate>
                {draft || row.position !== null ? `${index + 1}. ` : "— "}
                {row.name}
              </Text>
              <Group gap={4} wrap="nowrap">
                {order.differsFromProvider && row.providerPosition !== null && (
                  <Text size="xs" c="dimmed">
                    {order.provider} #{row.providerPosition}
                  </Text>
                )}
                {isCommissioner && (
                  <>
                    <ActionIcon
                      variant="subtle"
                      size="sm"
                      aria-label={`Move ${row.name} up`}
                      disabled={index === 0 || busy}
                      onClick={() => move(index, -1)}
                    >
                      <ChevronUp size={16} />
                    </ActionIcon>
                    <ActionIcon
                      variant="subtle"
                      size="sm"
                      aria-label={`Move ${row.name} down`}
                      disabled={index === rows.length - 1 || busy}
                      onClick={() => move(index, 1)}
                    >
                      <ChevronDown size={16} />
                    </ActionIcon>
                  </>
                )}
              </Group>
            </Group>
          ))}
        </Stack>
        {isCommissioner && unpositioned.length > 0 && !draft && (
          <Alert color="yellow" variant="light">
            {unpositioned.map((t) => t.name).join(", ")}{" "}
            {unpositioned.length === 1 ? "has" : "have"} no waiver position. Save an order to
            include every team.
          </Alert>
        )}
        {isCommissioner && order.differsFromProvider && (
          <Alert color="blue" variant="light">
            <Stack gap={6} align="flex-start">
              <Text size="sm">{provider}'s waiver order is different from this one.</Text>
              <Button
                size="xs"
                variant="light"
                loading={busy}
                onClick={() =>
                  void run(
                    () => reseedWaiverOrder({ seasonId }),
                    "Failed to copy the waiver order.",
                  )
                }
              >
                Use {provider}'s order
              </Button>
            </Stack>
          </Alert>
        )}
        {isCommissioner && (draft || unpositioned.length > 0) && (
          <Group>
            <Button
              loading={busy}
              onClick={() =>
                void run(
                  () =>
                    setWaiverOrder({
                      seasonId,
                      teamIds: rows.map((r) => r.teamId as Id<"seasonTeams">),
                    }),
                  "Failed to save the waiver order.",
                )
              }
            >
              Save order
            </Button>
            {draft && (
              <Button variant="subtle" disabled={busy} onClick={() => setDraft(null)}>
                Reset
              </Button>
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
  );
}
