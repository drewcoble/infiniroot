import { useState } from "react";
import type { GenericId as Id } from "convex/values";
import {
  Alert,
  Button,
  Card,
  Center,
  Group,
  Loader,
  NumberInput,
  Select,
  Stack,
  Text,
  TextInput,
  Title,
} from "@mantine/core";
import { getErrorMessage } from "@shared/errors";
import type { CycleType } from "@shared-core/CycleType";
import { useAuctionSettings } from "@shared-core/useAuctionSettings";
import {
  useAdjustFaab,
  useAcceptFaabDrop,
  useDismissFaabMismatch,
  useFaabLedger,
  useFaabMismatches,
  useMarkAwardOnPlatform,
  type FaabLedgerRow,
} from "@shared-core/useFaabLedger";
import { FaabTradeForm } from "./FaabTradeForm";

const RUN_LABEL: Record<CycleType, string> = {
  weekly: "Weekly run",
  daily: "Daily run",
  playerDrop: "Drop window",
  manual: "Commissioner cycle",
};

function formatAmount(amount: number): string {
  if (amount === 0) return "$0";
  return `${amount < 0 ? "-" : "+"}$${Math.abs(amount)}`;
}

function entryLabel(entry: FaabLedgerRow): string {
  switch (entry.kind) {
    case "award":
      return `${entry.playerName ?? "Award"}${entry.voided ? " (voided)" : ""}`;
    case "adjustment":
      return "Commissioner adjustment";
    case "trade":
      if (entry.counterpartyTeamName === null) return "FAAB trade";
      return entry.amount < 0
        ? `Traded to ${entry.counterpartyTeamName}`
        : `Traded from ${entry.counterpartyTeamName}`;
    case "awardVoid":
      return `${entry.playerName ?? "Win"} voided`;
  }
}

interface FaabLedgerCardProps {
  seasonId: Id<"seasons">;
  isCommissioner: boolean;
  // Every team the viewer can act for - the commissioner's team picker.
  teams: Array<{ teamId: string; name: string }>;
}

// A team's FAAB ledger (convex/infinileague/auction/ledger.ts): your own
// team's wins, adjustments and trades. The commissioner can open any
// team's, adjust its balance with a note, record FAAB traded between teams
// (when the league allows it and keeps FAAB in InfiniFaab only), and review
// platform FAAB changes that didn't match InfiniFaab's awards. Prices paid
// only - never a max.
export function FaabLedgerCard({ seasonId, isCommissioner, teams }: FaabLedgerCardProps) {
  const [teamId, setTeamId] = useState<string | null>(null);
  const ledger = useFaabLedger(seasonId, (teamId ?? undefined) as Id<"seasonTeams"> | undefined);
  const mismatches = useFaabMismatches(seasonId);
  // Already subscribed by the league layout (route.tsx) - no new read.
  const settings = useAuctionSettings(seasonId);
  const adjustFaab = useAdjustFaab();
  const markAwardOnPlatform = useMarkAwardOnPlatform();
  const dismissMismatch = useDismissFaabMismatch();
  const acceptDrop = useAcceptFaabDrop();

  const [amount, setAmount] = useState<number | "">("");
  const [note, setNote] = useState("");
  // Story 97: an adjustment shows what it will do before it saves.
  const [reviewing, setReviewing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (action: () => Promise<unknown>, fallback: string): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await action();
      return true;
    } catch (err) {
      setError(getErrorMessage(err, fallback));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const handleAdjust = async () => {
    if (!ledger || amount === "") return;
    const done = await run(
      () =>
        adjustFaab({
          seasonId,
          teamId: ledger.teamId as Id<"seasonTeams">,
          amount,
          note,
        }),
      "Failed to adjust FAAB.",
    );
    if (done) {
      setAmount("");
      setNote("");
      setReviewing(false);
    }
  };

  if (ledger === undefined || mismatches === undefined) {
    return (
      <Card padding="md" radius="md">
        <Center py="md">
          <Loader size="sm" />
        </Center>
      </Card>
    );
  }

  const provider = ledger?.provider ?? "the platform";

  return (
    <Card padding="md" radius="md">
      <Stack gap="sm">
        <Title order={5}>FAAB ledger</Title>
        {mismatches.map((row) => (
          <Alert key={row.id} color="yellow" variant="light">
            <Stack gap={6} align="flex-start">
              <Text size="sm">
                {row.kind === "drop"
                  ? `${row.teamName}: ${provider} now says $${row.platformSpentAfter} spent, down from $${row.platformSpentBefore}. We're still using $${row.platformSpentBefore}.`
                  : `${row.teamName}: ${provider}'s FAAB spent went from $${row.platformSpentBefore} to $${row.platformSpentAfter}, which doesn't match $${row.pendingTotal} in pending awards.`}
              </Text>
              {row.kind === "drop" && (
                <Button
                  size="xs"
                  disabled={busy}
                  onClick={() =>
                    void run(
                      () =>
                        acceptDrop({
                          seasonId,
                          mismatchId: row.id as Id<"faAuctionFaabMismatches">,
                        }),
                      "Failed to accept.",
                    )
                  }
                >
                  Use ${row.platformSpentAfter}
                </Button>
              )}
              <Button
                size="xs"
                variant="light"
                disabled={busy}
                onClick={() =>
                  void run(
                    () =>
                      dismissMismatch({
                        seasonId,
                        mismatchId: row.id as Id<"faAuctionFaabMismatches">,
                      }),
                    "Failed to dismiss.",
                  )
                }
              >
                {row.kind === "drop" ? `Keep $${row.platformSpentBefore}` : "Dismiss"}
              </Button>
            </Stack>
          </Alert>
        ))}
        {isCommissioner && (
          <Select
            label="Team"
            placeholder="Pick a team"
            data={teams.map((team) => ({ value: team.teamId, label: team.name }))}
            value={teamId ?? ledger?.teamId ?? null}
            onChange={(value) => {
              // A half-typed adjustment never carries over to another team.
              setTeamId(value);
              setAmount("");
              setNote("");
              setReviewing(false);
            }}
            allowDeselect={false}
          />
        )}
        {ledger === null ? (
          <Text size="sm" c="dimmed">
            {isCommissioner ? "Pick a team to see its ledger." : "You don't have a team here."}
          </Text>
        ) : (
          <>
            <Text size="sm">
              {ledger.teamName}: ${ledger.remaining} left of ${ledger.budget}
            </Text>
            {ledger.mode === "mirrored" && (
              <Text size="xs" c="dimmed">
                Mirrors {provider}'s FAAB. A win counts here until {provider} shows it.
              </Text>
            )}
            {ledger.entries.length === 0 ? (
              <Text size="sm" c="dimmed">
                No FAAB activity yet.
              </Text>
            ) : (
              <Stack gap={8}>
                {ledger.entries.map((entry) => (
                  <Group key={entry.id} justify="space-between" wrap="nowrap" gap="xs">
                    <Stack gap={0} style={{ minWidth: 0 }}>
                      <Text size="sm" truncate>
                        {entryLabel(entry)}
                      </Text>
                      <Text size="xs" c="dimmed" truncate>
                        {[
                          new Date(entry.createdAt).toLocaleDateString(),
                          entry.cycleType ? RUN_LABEL[entry.cycleType] : null,
                          entry.note,
                          entry.platformStatus === "pending"
                            ? entry.kind === "awardVoid"
                              ? `Refund waiting on ${provider}`
                              : `Waiting on ${provider}`
                            : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </Text>
                    </Stack>
                    <Group gap="xs" wrap="nowrap">
                      {isCommissioner && entry.kind === "award" && entry.platformStatus === "pending" && (
                        <Button
                          size="compact-xs"
                          variant="subtle"
                          disabled={busy}
                          onClick={() =>
                            void run(
                              () =>
                                markAwardOnPlatform({
                                  seasonId,
                                  entryId: entry.id as Id<"faAuctionLedger">,
                                }),
                              "Failed to update the award.",
                            )
                          }
                        >
                          On {provider}
                        </Button>
                      )}
                      <Text size="sm" fw={600}>
                        {formatAmount(entry.amount)}
                      </Text>
                    </Group>
                  </Group>
                ))}
              </Stack>
            )}
            {isCommissioner && (
              <Group align="flex-end" wrap="wrap">
                <NumberInput
                  label="Adjust ($)"
                  placeholder="-5 or 10"
                  allowDecimal={false}
                  value={amount}
                  onChange={(value) => {
                    setAmount(typeof value === "number" ? value : "");
                    setReviewing(false);
                  }}
                  w={120}
                />
                <TextInput
                  label="Note"
                  placeholder="Why"
                  value={note}
                  maxLength={200}
                  onChange={(e) => {
                    setNote(e.currentTarget.value);
                    setReviewing(false);
                  }}
                  style={{ flex: 1, minWidth: 160 }}
                />
                <Button
                  disabled={amount === "" || amount === 0 || note.trim() === "" || reviewing}
                  onClick={() => setReviewing(true)}
                >
                  Review
                </Button>
              </Group>
            )}
            {isCommissioner && reviewing && amount !== "" && (
              <Alert variant="light">
                <Stack gap={6} align="flex-start">
                  <Text size="sm">
                    {amount < 0 ? "-" : "+"}${Math.abs(amount)} FAAB for {ledger.teamName}: $
                    {ledger.remaining} to ${ledger.remaining + amount} left. Note: {note.trim()}
                  </Text>
                  <Group gap="xs">
                    <Button size="xs" loading={busy} onClick={() => void handleAdjust()}>
                      Adjust
                    </Button>
                    <Button
                      size="xs"
                      variant="subtle"
                      disabled={busy}
                      onClick={() => setReviewing(false)}
                    >
                      Back
                    </Button>
                  </Group>
                </Stack>
              </Alert>
            )}
            {isCommissioner && ledger.mode === "infinifaab" && settings?.faabTradesAllowed && (
              <FaabTradeForm
                // A new team picked above starts the form over from that team.
                key={ledger.teamId}
                seasonId={seasonId}
                teams={teams}
                fromTeamId={ledger.teamId}
              />
            )}
          </>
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
