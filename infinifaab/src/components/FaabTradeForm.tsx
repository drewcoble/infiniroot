import { useState } from "react";
import type { GenericId as Id } from "convex/values";
import { Alert, Button, Group, NumberInput, Select, Stack, Text, TextInput } from "@mantine/core";
import { getErrorMessage } from "@shared/errors";
import { useRecordFaabTrade } from "@shared-core/useFaabTrades";

interface FaabTradeFormProps {
  seasonId: Id<"seasons">;
  teams: Array<{ teamId: string; name: string }>;
  // The team whose ledger is open - the giving side to start with.
  fromTeamId: string;
}

// The commissioner's form for FAAB traded between teams (convex/
// infinileague/auction/faabTrades.ts's recordFaabTrade): both teams'
// balances move at once, and both see the trade in their ledgers.
export function FaabTradeForm({ seasonId, teams, fromTeamId: initialFrom }: FaabTradeFormProps) {
  const recordTrade = useRecordFaabTrade();
  const [fromTeamId, setFromTeamId] = useState<string | null>(initialFrom);
  const [toTeamId, setToTeamId] = useState<string | null>(null);
  const [amount, setAmount] = useState<number | "">("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recorded, setRecorded] = useState(false);

  const teamOptions = teams.map((team) => ({ value: team.teamId, label: team.name }));
  const ready =
    fromTeamId !== null &&
    toTeamId !== null &&
    fromTeamId !== toTeamId &&
    amount !== "" &&
    amount > 0 &&
    note.trim() !== "";

  const handleRecord = async () => {
    if (!ready) return;
    setBusy(true);
    setError(null);
    setRecorded(false);
    try {
      await recordTrade({
        seasonId,
        fromTeamId: fromTeamId as Id<"seasonTeams">,
        toTeamId: toTeamId as Id<"seasonTeams">,
        amount,
        note,
      });
      setAmount("");
      setNote("");
      setRecorded(true);
    } catch (err) {
      setError(getErrorMessage(err, "Failed to record the trade."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Stack gap="xs">
      <Text size="sm" fw={500}>
        Record a FAAB trade
      </Text>
      <Group align="flex-end" wrap="wrap">
        <Select
          label="From"
          data={teamOptions}
          value={fromTeamId}
          onChange={(value) => {
            setFromTeamId(value);
            setRecorded(false);
          }}
          allowDeselect={false}
          style={{ flex: 1, minWidth: 140 }}
        />
        <Select
          label="To"
          placeholder="Pick a team"
          data={teamOptions.filter((option) => option.value !== fromTeamId)}
          value={toTeamId === fromTeamId ? null : toTeamId}
          onChange={(value) => {
            setToTeamId(value);
            setRecorded(false);
          }}
          allowDeselect={false}
          style={{ flex: 1, minWidth: 140 }}
        />
        <NumberInput
          label="Amount ($)"
          placeholder="10"
          allowDecimal={false}
          allowNegative={false}
          min={1}
          value={amount}
          onChange={(value) => setAmount(typeof value === "number" ? value : "")}
          w={110}
        />
      </Group>
      <Group align="flex-end" wrap="wrap">
        <TextInput
          label="Note"
          placeholder="What the trade was for"
          value={note}
          maxLength={200}
          onChange={(e) => setNote(e.currentTarget.value)}
          style={{ flex: 1, minWidth: 160 }}
        />
        <Button loading={busy} disabled={!ready} onClick={() => void handleRecord()}>
          Record trade
        </Button>
      </Group>
      {recorded && (
        <Text size="sm" c="green">
          Trade recorded.
        </Text>
      )}
      {error && (
        <Alert color="red" variant="light">
          {error}
        </Alert>
      )}
    </Stack>
  );
}
