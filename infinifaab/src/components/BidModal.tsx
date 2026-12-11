import { useEffect, useState } from "react";
import type { GenericId as Id } from "convex/values";
import { Alert, Button, Group, Modal, Select, Stack, Text } from "@mantine/core";
import { EditableNumberStepper } from "@shared/NumberStepper";
import { getErrorMessage } from "@shared/errors";
import { useCancelBid } from "@shared-core/useCancelBid";
import { usePlaceBid } from "@shared-core/usePlaceBid";

export interface BidModalTarget {
  fpid: number;
  name: string;
  initialAmount: number;
  // Set when the caller's own bid on this player is $0 - the only kind
  // that can be canceled (bids over $0 are locked in).
  cancelableTeamId?: string;
}

interface BidModalProps {
  seasonId: Id<"seasons">;
  target: BidModalTarget | null;
  onClose: () => void;
  teams: Array<{ teamId: string; name: string }>;
}

// Shared "place a bid" dialog - both the Players tab (bidding on a player
// with no prior bid) and the Bids tab ("Increase max bid" on one you're
// already winning/outbid on) open the exact same modal rather than each
// keeping their own copy of this state/submit logic.
export function BidModal({ seasonId, target, onClose, teams }: BidModalProps) {
  const placeBid = usePlaceBid();
  const cancelBid = useCancelBid();
  const [bidTeamId, setBidTeamId] = useState<string | null>(null);
  const [bidAmount, setBidAmount] = useState<number | "">("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (target) {
      setBidTeamId(teams[0]?.teamId ?? null);
      setBidAmount(target.initialAmount);
      setError(null);
    }
    // Only reset when the target itself changes (a new modal open) - not
    // on every `teams` reference change from a parent re-render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target]);

  const handleSubmit = async () => {
    if (!target || !bidTeamId || bidAmount === "") return;
    setSubmitting(true);
    setError(null);
    try {
      await placeBid({
        seasonId,
        teamId: bidTeamId as Id<"seasonTeams">,
        fpid: target.fpid,
        maxBid: bidAmount,
      });
      onClose();
    } catch (err) {
      setError(getErrorMessage(err, "Failed to place bid."));
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancelBid = async () => {
    if (!target?.cancelableTeamId) return;
    setSubmitting(true);
    setError(null);
    try {
      await cancelBid({
        seasonId,
        teamId: target.cancelableTeamId as Id<"seasonTeams">,
        fpid: target.fpid,
      });
      onClose();
    } catch (err) {
      setError(getErrorMessage(err, "Failed to cancel bid."));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      opened={target !== null}
      onClose={onClose}
      title={target ? `Bid on ${target.name}` : ""}
    >
      <Stack gap="sm">
        {teams.length > 1 && (
          <Select
            label="Bidding as"
            data={teams.map((t) => ({ value: t.teamId, label: t.name }))}
            value={bidTeamId}
            onChange={setBidTeamId}
            // Both this dropdown and the Modal itself portal to
            // document.body, so they stack by z-index, not DOM nesting -
            // bump this one above the Modal's own z-index (200) so it
            // renders on top.
            comboboxProps={{ zIndex: 1000 }}
          />
        )}
        <Stack gap={4}>
          <Text size="sm" fw={500}>
            Your max bid
          </Text>
          <EditableNumberStepper
            value={bidAmount === "" ? undefined : bidAmount}
            onChange={(value) => setBidAmount(value ?? "")}
            min={0}
            step={1}
            prefix="$"
            width={110}
            size="md"
            label="max bid"
          />
          <Text size="xs" c="dimmed">
            Kept private - only the price needed to beat the next-highest bidder is ever shown.
          </Text>
          <Text size="xs" c="dimmed">
            A $0 bid can be canceled. Bids over $0 can only be raised.
          </Text>
        </Stack>
        {error && (
          <Alert color="red" variant="light">
            {error}
          </Alert>
        )}
        <Group justify="flex-end">
          {target?.cancelableTeamId && (
            <Button
              variant="subtle"
              color="red"
              mr="auto"
              onClick={() => void handleCancelBid()}
              disabled={submitting}
            >
              Cancel bid
            </Button>
          )}
          <Button variant="subtle" onClick={onClose} disabled={submitting}>
            Cancel
          </Button>
          <Button
            onClick={() => void handleSubmit()}
            loading={submitting}
            disabled={!bidTeamId || bidAmount === ""}
          >
            Place Bid
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
