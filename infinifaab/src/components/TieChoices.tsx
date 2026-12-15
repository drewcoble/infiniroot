import { Button, Group, Paper, Stack, Text, UnstyledButton } from "@mantine/core";
import type { TieStatus } from "@shared-core/useTieStatus";

// The bid sheet's tie views (story 118: first bid wins, with a waiver
// option). TieChoices is what a team sees when its max matches the
// leader's and it isn't winning - the challenger right after bidding, or
// the old leader once a waiver is applied against it (Apply waiver only
// when its spot is ahead of the applied one). ConfirmWaiver is
// the confirm step before applyWaiver, which counts as a new bid.

function waiverLabel(position: number | null): string {
  return position === null ? "Apply waiver" : `Apply waiver #${position}`;
}

function spot(position: number | null): string {
  return position === null ? "no spot" : `#${position}`;
}

function waiverDetail(status: TieStatus): string {
  const price = `$${status.price}`;
  switch (status.blockedReason) {
    case "noPosition":
      return "You don't have a waiver spot yet. Your commissioner sets the waiver order.";
    case "usedElsewhere":
      return `Used on ${status.waiverHeldOn?.playerName ?? "another player"}. It frees up only if you're outbid there. Waivers can't be moved.`;
    default:
      return status.rivalCanAnswerWithWaiver
        ? `Lead at ${price} for now. Their ${spot(status.rivalWaiverPosition)} is ahead of yours, so they can take it back with their waiver.`
        : `Lead at ${price} with your waiver spot. Their ${spot(status.rivalWaiverPosition)} is behind yours, so they could only answer with a raise.`;
  }
}

interface ChoiceProps {
  title: string;
  detail: string;
  disabled?: boolean;
  onClick: () => void;
}

function Choice({ title, detail, disabled, onClick }: ChoiceProps) {
  return (
    <UnstyledButton onClick={onClick} disabled={disabled} style={{ opacity: disabled ? 0.5 : 1 }}>
      <Paper withBorder radius="md" p="sm">
        <Text fw={700}>{title}</Text>
        <Text size="sm" c="dimmed" mt={4}>
          {detail}
        </Text>
      </Paper>
    </UnstyledButton>
  );
}

interface TieChoicesProps {
  status: TieStatus;
  minIncrement: number;
  busy: boolean;
  // Set when this team's bid is $0, which can still be canceled.
  onCancelBid: (() => void) | undefined;
  onIncrease: () => void;
  onApplyWaiver: () => void;
  onClose: () => void;
}

export function TieChoices({
  status,
  minIncrement,
  busy,
  onCancelBid,
  onIncrease,
  onApplyWaiver,
  onClose,
}: TieChoicesProps) {
  const price = `$${status.price}`;
  const why = status.rivalOnWaiver
    ? `${status.rivalTeamName} applied waiver ${spot(status.rivalWaiverPosition)} and holds it at ${price}.`
    : `${status.rivalTeamName} bid ${price} first, so they hold it at ${price}.`;
  return (
    <Stack gap="sm">
      <div>
        <Text fz={20} fw={700}>
          {status.price === 0 && !status.rivalOnWaiver ? "Tied at $0" : "You're not winning"}
        </Text>
        <Text size="sm" c="dimmed" mt={4}>
          {why}{" "}
          {status.canApplyWaiver
            ? "Either choice below puts you in the lead."
            : "A higher bid puts you in the lead."}
        </Text>
      </div>
      <Choice
        title="Increase bid"
        detail={`Raise your max to $${status.price + minIncrement} or more. Leads outright and keeps your waiver spot.`}
        disabled={busy}
        onClick={onIncrease}
      />
      {status.blockedReason === "spotBehind" ? (
        // The rival holds it on a better applied spot: Apply waiver isn't
        // offered at all (story 118), only a note on why.
        <Text size="xs" c="dimmed" ta="center">
          Applying your waiver isn&apos;t offered here because {spot(status.myWaiverPosition)} is
          behind their {spot(status.rivalWaiverPosition)}. Raising is the way back.
        </Text>
      ) : (
        <Choice
          title={waiverLabel(status.myWaiverPosition)}
          detail={waiverDetail(status)}
          disabled={busy || !status.canApplyWaiver}
          onClick={onApplyWaiver}
        />
      )}
      <Group justify="flex-end">
        {onCancelBid && (
          <Button variant="subtle" color="red" mr="auto" disabled={busy} onClick={onCancelBid}>
            Cancel my $0 bid
          </Button>
        )}
        <Button variant="subtle" disabled={busy} onClick={onClose}>
          Stay 2nd at {price}
        </Button>
      </Group>
    </Stack>
  );
}

// What the confirm step needs - from a TieStatus (Apply waiver) or an
// all-in AllInOption (Match and apply waiver).
export interface WaiverConfirmation {
  price: number;
  myWaiverPosition: number | null;
  rivalTeamName: string;
  rivalWaiverPosition: number | null;
  rivalCanAnswerWithWaiver: boolean;
  // All-in: the bid that goes in with the waiver.
  matchBid: boolean;
}

interface ConfirmWaiverProps {
  confirmation: WaiverConfirmation;
  antiSnipeMinutes: number;
  busy: boolean;
  onConfirm: () => void;
  onBack: () => void;
}

export function ConfirmWaiver({
  confirmation: c,
  antiSnipeMinutes,
  busy,
  onConfirm,
  onBack,
}: ConfirmWaiverProps) {
  const price = `$${c.price}`;
  const rows: Array<[string, string]> = [];
  if (c.matchBid) rows.push(["Your max bid", `${price}, all your free FAAB`]);
  rows.push(
    ["Your waiver spot", `${spot(c.myWaiverPosition)}, held here while you lead`],
    [
      `${c.rivalTeamName} can answer with`,
      c.rivalCanAnswerWithWaiver
        ? `Their waiver (${spot(c.rivalWaiverPosition)} is ahead)`
        : c.rivalWaiverPosition === null
          ? "A raise only"
          : `A raise only (${spot(c.rivalWaiverPosition)} is behind)`,
    ],
    ["If you're outbid", "Free to use on another player"],
    ["If you win at close", "You move to the bottom of the waiver order"],
  );
  if (antiSnipeMinutes > 0) {
    rows.push(["Close time", `Moves to ${antiSnipeMinutes} min if under ${antiSnipeMinutes}`]);
  }
  return (
    <Stack gap="sm">
      <Paper withBorder radius="md" p="sm">
        <Text fz={18} fw={700}>
          {c.matchBid ? `Match ${price} and lead on waiver` : `Lead at ${price} on waiver`}
        </Text>
        <Text size="sm" c="dimmed">
          {c.matchBid
            ? `Your ${price} bid goes in with your waiver spot.`
            : `Price stays ${price}. No extra FAAB.`}
        </Text>
      </Paper>
      <Stack gap={6}>
        {rows.map(([label, value]) => (
          <Group key={label} justify="space-between" wrap="nowrap" gap="sm">
            <Text size="sm" c="dimmed">
              {label}
            </Text>
            <Text size="sm" fw={600} ta="right">
              {value}
            </Text>
          </Group>
        ))}
      </Stack>
      <Text size="xs" c="dimmed">
        You have one waiver, on one winning bid at a time in any run. It can't be moved later.
        {c.matchBid ? " Your bid is locked in, like any bid over $0." : ""}
      </Text>
      <Group justify="flex-end">
        <Button variant="subtle" disabled={busy} onClick={onBack}>
          Back
        </Button>
        <Button loading={busy} onClick={onConfirm}>
          {c.matchBid ? "Match and apply waiver" : "Apply waiver"}
        </Button>
      </Group>
    </Stack>
  );
}

// The all-in offer on the bid step (story 118): the winning bid is exactly
// your free FAAB, so a raise isn't possible but a match plus your waiver is.
export function AllInChoice({
  price,
  myWaiverPosition,
  disabled,
  onClick,
}: {
  price: number;
  myWaiverPosition: number;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <Choice
      title={`Match and apply waiver #${myWaiverPosition}`}
      detail={`$${price} is all the FAAB you have free. Match it and lead with your waiver spot.`}
      disabled={disabled}
      onClick={onClick}
    />
  );
}
