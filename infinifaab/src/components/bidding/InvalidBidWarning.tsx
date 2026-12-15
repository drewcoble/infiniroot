import { Alert, Button, Stack, Text } from "@mantine/core";
import { formatCloseTime } from "../../lib/auctionRuns";

// The warning under an invalid (flagged) bid's card, on the Players and
// Bids tabs (story 102). The bid stays in place and keeps leading; this
// says what happens if it isn't fixed, and "Add a drop" opens its sheet.
export function InvalidBidWarning({
  playerName,
  closesAt,
  onAddDrop,
}: {
  playerName: string;
  closesAt: number;
  onAddDrop?: (() => void) | undefined;
}) {
  return (
    <Alert color="yellow" variant="light" title="This bid is invalid">
      <Stack gap="xs" align="flex-start">
        <Text size="sm">
          Your drop list for this bid is one player short for the bids you&apos;re winning. If it
          isn&apos;t fixed before bidding closes {formatCloseTime(closesAt)}, the move will fail and{" "}
          {playerName} will go into the next bid cycle.
        </Text>
        {onAddDrop && (
          <Button size="xs" color="yellow" variant="light" onClick={onAddDrop}>
            Add a drop
          </Button>
        )}
      </Stack>
    </Alert>
  );
}
