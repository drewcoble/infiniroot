import { useState } from "react";
import type { GenericId as Id } from "convex/values";
import {
  Alert,
  Button,
  Group,
  Loader,
  Modal,
  NumberInput,
  Select,
  Stack,
  Text,
  TextInput,
} from "@mantine/core";
import { getErrorMessage } from "@shared/errors";
import type { AuctionResultRow } from "@shared-core/useAuctionResults";
import {
  usePreviewVoidAward,
  useVoidAward,
  type CorrectionRow,
  type VoidAwardPreview,
} from "@shared-core/useCorrections";
import { useAdjustFaab, useFaabLedger } from "@shared-core/useFaabLedger";

// Story 97: the commissioner's corrections to one run on the Results tab -
// void a win, or adjust a team's FAAB - each through a review step before
// it saves, and the run's history of corrections, which managers see too
// (voids, and their own teams' adjustments). Nothing here shows a max bid
// or a drop list.

const NOTE_MAX = 200;
// Above the Modal (200), which portals to document.body like the dropdown.
const DROPDOWN_Z = 1000;

function formatSigned(amount: number): string {
  return `${amount < 0 ? "-" : "+"}$${Math.abs(amount)}`;
}

function historyText(row: CorrectionRow): string {
  const when = new Date(row.createdAt).toLocaleString();
  const what =
    row.kind === "voidAward"
      ? `Voided ${row.teamName}'s win on ${row.playerName ?? "a player"} ($${row.amount})` +
        (row.movedToRunDate ? `, moved to the ${row.movedToRunDate} run` : "")
      : `${formatSigned(row.amount)} FAAB for ${row.teamName}`;
  return `${what}. "${row.note}" · ${row.byName} · ${when}`;
}

interface RunCorrectionsProps {
  seasonId: Id<"seasons">;
  cycleId: string;
  rows: AuctionResultRow[];
  corrections: CorrectionRow[];
  isCommissioner: boolean;
  teams: Array<{ teamId: string; name: string }>;
}

export function RunCorrections({
  seasonId,
  cycleId,
  rows,
  corrections,
  isCommissioner,
  teams,
}: RunCorrectionsProps) {
  const [open, setOpen] = useState<"void" | "adjust" | null>(null);
  const wins = rows.filter((row) => row.winnerTeamName !== null);

  if (!isCommissioner && corrections.length === 0) return null;

  return (
    <Stack gap={6}>
      {corrections.map((row) => (
        <Text key={row.id} size="xs" c="dimmed">
          {historyText(row)}
        </Text>
      ))}
      {isCommissioner && (
        <Group gap="xs">
          <Button
            size="xs"
            variant="light"
            disabled={wins.length === 0}
            onClick={() => setOpen("void")}
          >
            Void a win
          </Button>
          <Button size="xs" variant="light" onClick={() => setOpen("adjust")}>
            Adjust FAAB
          </Button>
        </Group>
      )}
      {/* Mounted only while open, so the Results tab adds no reads. */}
      {isCommissioner && open === "void" && (
        <VoidWinModal
          opened
          onClose={() => setOpen(null)}
          seasonId={seasonId}
          cycleId={cycleId as Id<"faAuctionCycles">}
          wins={wins}
        />
      )}
      {isCommissioner && open === "adjust" && (
        <AdjustFaabModal
          opened
          onClose={() => setOpen(null)}
          seasonId={seasonId}
          cycleId={cycleId as Id<"faAuctionCycles">}
          teams={teams}
        />
      )}
    </Stack>
  );
}

function useSave() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (
    action: () => Promise<unknown>,
    fallback: string,
  ): Promise<boolean> => {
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
  return { busy, error, setError, run };
}

// What the void will do, in the order the commissioner acts on it.
function voidReviewLines(preview: VoidAwardPreview): string[] {
  const player = preview.playerName;
  const team = preview.teamName;
  const provider = preview.provider;
  const lines = [
    `${team} loses ${player}, won at $${preview.price}. No one gets ${player} instead, not even the runner-up.`,
  ];

  switch (preview.faabEffect) {
    case "infinifaab":
      lines.push(
        `${team}'s FAAB goes from $${preview.remainingBefore} to $${preview.remainingAfter} left.`,
      );
      break;
    case "pendingOnPlatform":
      lines.push(
        `${provider ?? "The platform"} hasn't charged it yet, so nothing changes there. ` +
          `${team} goes from $${preview.remainingBefore} to $${preview.remainingAfter} left.`,
      );
      break;
    case "chargedOnPlatform":
      lines.push(
        `${provider ?? "The platform"} already charged $${preview.price}: refund it there. ` +
          `Until a sync shows the refund, InfiniFaab counts it as refunded: ` +
          `$${preview.remainingBefore} to $${preview.remainingAfter} left.`,
      );
      break;
    case "none":
      lines.push("No FAAB changes: the win cost $0.");
      break;
  }

  const next = preview.nextRun;
  switch (next.kind) {
    case "nextRun":
      lines.push(
        next.type === "weekly"
          ? `${player} goes into the weekly run, closing ${new Date(next.closesAt).toLocaleString()}.`
          : `${player} goes into the ${next.runDate} daily run, closing ${new Date(next.closesAt).toLocaleString()}.`,
      );
      if (provider === "Yahoo") {
        lines.push(
          `Extend ${player}'s waiver date on Yahoo so the player stays on waivers until then.`,
        );
      }
      break;
    case "rostered":
      lines.push(
        `${player} is on ${next.teamName ?? "a team"}'s roster on ${provider ?? "the platform"} now. ` +
          `Undo that move there. Once InfiniFaab sees the drop, ${player} goes into a daily run.`,
      );
      break;
    case "alreadyInRun":
      lines.push(`${player} is already in an open run.`);
      break;
    case "none":
      lines.push(
        `There's no open run to put ${player} in, so ${player} goes back to the player pool.`,
      );
      break;
  }

  if (preview.addedOnPlatform && next.kind !== "rostered") {
    lines.push(
      `${provider ?? "The platform"} shows ${player} added to ${team}: undo that move there.`,
    );
  }
  if (preview.dropPlayerName && provider) {
    lines.push(
      `If ${preview.dropPlayerName} was already dropped on ${provider} for this win, undo that too.`,
    );
  }
  if (preview.wonOnWaiver) {
    lines.push(
      `This win moved ${team} to the bottom of the waiver order. Voiding doesn't move it back; ` +
        "you can change the order in Settings.",
    );
  }
  lines.push(
    "Every team sees that the win was voided, and your note shows in this run's history.",
  );
  return lines;
}

interface VoidWinModalProps {
  opened: boolean;
  onClose: () => void;
  seasonId: Id<"seasons">;
  cycleId: Id<"faAuctionCycles">;
  wins: AuctionResultRow[];
}

function VoidWinModal({
  opened,
  onClose,
  seasonId,
  cycleId,
  wins,
}: VoidWinModalProps) {
  const [fpid, setFpid] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [reviewing, setReviewing] = useState(false);
  const voidAward = useVoidAward();
  const { busy, error, setError, run } = useSave();
  const preview = usePreviewVoidAward(
    opened && reviewing && fpid !== null
      ? { seasonId, cycleId, fpid: Number(fpid) }
      : null,
  );

  const close = () => {
    setFpid(null);
    setNote("");
    setReviewing(false);
    setError(null);
    onClose();
  };

  const confirm = async () => {
    if (!preview || fpid === null) return;
    const saved = await run(
      () =>
        voidAward({
          seasonId,
          cycleId,
          fpid: Number(fpid),
          expectedTeamId: preview.teamId as Id<"seasonTeams">,
          note,
        }),
      "Couldn't void this win.",
    );
    if (saved) close();
  };

  return (
    <Modal opened={opened} onClose={close} title="Void a win">
      {!reviewing ? (
        <Stack gap="sm">
          <Select
            label="Win"
            placeholder="Pick a win"
            data={wins.map((row) => ({
              value: String(row.fpid),
              label: `${row.playerName ?? `Player #${row.fpid}`} · ${row.winnerTeamName} · $${row.price}`,
            }))}
            value={fpid}
            onChange={setFpid}
            comboboxProps={{ zIndex: DROPDOWN_Z }}
          />
          <TextInput
            label="Note"
            placeholder="Why"
            value={note}
            maxLength={NOTE_MAX}
            onChange={(e) => setNote(e.currentTarget.value)}
          />
          <Text size="xs" c="dimmed">
            No one gets the player, not even the runner-up. The player goes into
            the next run.
          </Text>
          <Group justify="flex-end">
            <Button variant="subtle" onClick={close}>
              Cancel
            </Button>
            <Button
              disabled={fpid === null || note.trim() === ""}
              onClick={() => setReviewing(true)}
            >
              Review
            </Button>
          </Group>
        </Stack>
      ) : (
        <Stack gap="sm">
          {preview === undefined ? (
            <Loader size="sm" />
          ) : preview === null ? (
            <Alert color="yellow" variant="light">
              There's no win to void here any more.
            </Alert>
          ) : (
            <Stack gap={6}>
              {voidReviewLines(preview).map((line) => (
                <Text key={line} size="sm">
                  {line}
                </Text>
              ))}
              <Text size="sm" c="dimmed">
                Note: {note.trim()}
              </Text>
            </Stack>
          )}
          {error && (
            <Alert color="red" variant="light">
              {error}
            </Alert>
          )}
          <Group justify="flex-end">
            <Button
              variant="subtle"
              onClick={() => setReviewing(false)}
              disabled={busy}
            >
              Back
            </Button>
            <Button
              color="red"
              loading={busy}
              disabled={!preview}
              onClick={() => void confirm()}
            >
              Void win
            </Button>
          </Group>
        </Stack>
      )}
    </Modal>
  );
}

interface AdjustFaabModalProps {
  opened: boolean;
  onClose: () => void;
  seasonId: Id<"seasons">;
  cycleId: Id<"faAuctionCycles">;
  teams: Array<{ teamId: string; name: string }>;
}

function AdjustFaabModal({
  opened,
  onClose,
  seasonId,
  cycleId,
  teams,
}: AdjustFaabModalProps) {
  const [teamId, setTeamId] = useState<string | null>(null);
  const [amount, setAmount] = useState<number | "">("");
  const [note, setNote] = useState("");
  const [reviewing, setReviewing] = useState(false);
  const adjustFaab = useAdjustFaab();
  const { busy, error, setError, run } = useSave();
  // Only once a team is picked - the commissioner's view of its ledger.
  const ledger = useFaabLedger(
    seasonId,
    opened && teamId ? (teamId as Id<"seasonTeams">) : undefined,
  );
  const picked =
    opened && teamId !== null && ledger?.teamId === teamId ? ledger : null;

  const close = () => {
    setTeamId(null);
    setAmount("");
    setNote("");
    setReviewing(false);
    setError(null);
    onClose();
  };

  const confirm = async () => {
    if (!picked || amount === "") return;
    const saved = await run(
      () =>
        adjustFaab({
          seasonId,
          teamId: picked.teamId as Id<"seasonTeams">,
          amount,
          note,
          cycleId,
        }),
      "Couldn't adjust FAAB.",
    );
    if (saved) close();
  };

  return (
    <Modal opened={opened} onClose={close} title="Adjust FAAB">
      {!reviewing ? (
        <Stack gap="sm">
          <Select
            label="Team"
            placeholder="Pick a team"
            data={teams.map((team) => ({
              value: team.teamId,
              label: team.name,
            }))}
            value={teamId}
            onChange={setTeamId}
            comboboxProps={{ zIndex: DROPDOWN_Z }}
          />
          <NumberInput
            label="Adjust ($)"
            placeholder="-5 or 10"
            allowDecimal={false}
            value={amount}
            onChange={(value) =>
              setAmount(typeof value === "number" ? value : "")
            }
          />
          <TextInput
            label="Note"
            placeholder="Why"
            value={note}
            maxLength={NOTE_MAX}
            onChange={(e) => setNote(e.currentTarget.value)}
          />
          <Group justify="flex-end">
            <Button variant="subtle" onClick={close}>
              Cancel
            </Button>
            <Button
              disabled={
                teamId === null ||
                amount === "" ||
                amount === 0 ||
                note.trim() === ""
              }
              onClick={() => setReviewing(true)}
            >
              Review
            </Button>
          </Group>
        </Stack>
      ) : (
        <Stack gap="sm">
          {!picked || amount === "" ? (
            <Loader size="sm" />
          ) : (
            <Stack gap={6}>
              <Text size="sm">
                {formatSigned(amount)} FAAB for {picked.teamName}: $
                {picked.remaining} to ${picked.remaining + amount} left.
              </Text>
              <Text size="sm" c="dimmed">
                Note: {note.trim()}
              </Text>
              <Text size="xs" c="dimmed">
                {picked.teamName} sees this in its FAAB ledger, and it shows in
                this run's history.
              </Text>
            </Stack>
          )}
          {error && (
            <Alert color="red" variant="light">
              {error}
            </Alert>
          )}
          <Group justify="flex-end">
            <Button
              variant="subtle"
              onClick={() => setReviewing(false)}
              disabled={busy}
            >
              Back
            </Button>
            <Button
              loading={busy}
              disabled={!picked}
              onClick={() => void confirm()}
            >
              Adjust
            </Button>
          </Group>
        </Stack>
      )}
    </Modal>
  );
}
