import { useEffect, useState } from "react";
import type { GenericId as Id } from "convex/values";
import { Alert, Button, Group, Modal, Select, Stack, Text } from "@mantine/core";
import { EditableNumberStepper } from "@shared/NumberStepper";
import { getErrorMessage } from "@shared/errors";
import { useCancelBid } from "@shared-core/useCancelBid";
import { useMatchAndApplyWaiver, usePlaceBid } from "@shared-core/usePlaceBid";
import { useAllInOption, useApplyWaiver, useTieStatus } from "@shared-core/useTieStatus";
import { AllInChoice, ConfirmWaiver, TieChoices } from "./TieChoices";

export interface BidModalTarget {
  fpid: number;
  name: string;
  initialAmount: number;
  // Set when the caller's own bid on this player is $0 - the only kind
  // that can be canceled (bids over $0 are locked in).
  cancelableTeamId?: string;
  // Opens straight on the tie choices for this team's bid (a tie it's
  // losing, from the Bids tab).
  tieTeamId?: string;
}

interface BidModalProps {
  seasonId: Id<"seasons">;
  target: BidModalTarget | null;
  onClose: () => void;
  teams: Array<{ teamId: string; name: string }>;
  minIncrement: number;
  antiSnipeMinutes: number;
}

type Step = "bid" | "tie" | "confirmWaiver" | "confirmAllIn";

// Shared "place a bid" dialog - both the Players tab (bidding on a player
// with no prior bid) and the Bids tab ("Increase max bid" on one you're
// already winning/outbid on) open the exact same modal rather than each
// keeping their own copy of this state/submit logic. A bid that matches
// the leader's max moves on to the tie choices: Increase bid, or Apply
// waiver #N with its confirm step.
export function BidModal({
  seasonId,
  target,
  onClose,
  teams,
  minIncrement,
  antiSnipeMinutes,
}: BidModalProps) {
  const placeBid = usePlaceBid();
  const cancelBid = useCancelBid();
  const applyWaiver = useApplyWaiver();
  const matchAndApplyWaiver = useMatchAndApplyWaiver();
  const [step, setStep] = useState<Step>("bid");
  const [bidTeamId, setBidTeamId] = useState<string | null>(null);
  const [bidAmount, setBidAmount] = useState<number | "">("");
  // The team whose $0 bid can be canceled from this sheet, if any.
  const [cancelableTeamId, setCancelableTeamId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (target) {
      setBidTeamId(target.tieTeamId ?? teams[0]?.teamId ?? null);
      setBidAmount(target.initialAmount);
      setCancelableTeamId(target.cancelableTeamId ?? null);
      setStep(target.tieTeamId ? "tie" : "bid");
      setError(null);
    }
    // Only reset when the target itself changes (a new modal open) - not
    // on every `teams` reference change from a parent re-render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target]);

  const bidKey =
    target && bidTeamId
      ? { seasonId, teamId: bidTeamId as Id<"seasonTeams">, fpid: target.fpid }
      : null;
  const inTie = step === "tie" || step === "confirmWaiver";
  const tieStatus = useTieStatus(inTie ? bidKey : null);
  const allInOption = useAllInOption(inTie ? null : bidKey);

  const run = async (action: () => Promise<void>, fallback: string) => {
    setSubmitting(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(getErrorMessage(err, fallback));
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = () =>
    run(async () => {
      if (!target || !bidTeamId || bidAmount === "") return;
      const result = await placeBid({
        seasonId,
        teamId: bidTeamId as Id<"seasonTeams">,
        fpid: target.fpid,
        maxBid: bidAmount,
      });
      if (result.matchedLeader) {
        setCancelableTeamId(bidAmount === 0 ? bidTeamId : null);
        setStep("tie");
      } else {
        onClose();
      }
    }, "Failed to place bid.");

  const handleCancelBid = () =>
    run(async () => {
      if (!target || !cancelableTeamId) return;
      await cancelBid({
        seasonId,
        teamId: cancelableTeamId as Id<"seasonTeams">,
        fpid: target.fpid,
      });
      onClose();
    }, "Failed to cancel bid.");

  const handleApplyWaiver = () =>
    run(async () => {
      if (!target || !bidTeamId) return;
      await applyWaiver({ seasonId, teamId: bidTeamId as Id<"seasonTeams">, fpid: target.fpid });
      onClose();
    }, "Failed to apply your waiver.");

  const handleMatchAndApply = () =>
    run(async () => {
      if (!target || !bidTeamId || !allInOption) return;
      const result = await matchAndApplyWaiver({
        seasonId,
        teamId: bidTeamId as Id<"seasonTeams">,
        fpid: target.fpid,
        maxBid: allInOption.price,
      });
      if (result.leading) {
        onClose();
      } else {
        // The leader's hidden max was higher: the bid stands, outbid.
        setStep("bid");
        setError("Your bid is in, but the leader's max is higher, so you're not winning.");
      }
    }, "Failed to match and apply your waiver.");

  const errorAlert = error && (
    <Alert color="red" variant="light">
      {error}
    </Alert>
  );

  let body;
  if (step === "confirmAllIn") {
    body = allInOption ? (
      <ConfirmWaiver
        confirmation={{
          price: allInOption.price,
          myWaiverPosition: allInOption.myWaiverPosition,
          rivalTeamName: allInOption.leaderTeamName,
          rivalWaiverPosition: allInOption.leaderWaiverPosition,
          rivalCanAnswerWithWaiver: allInOption.leaderCanAnswerWithWaiver,
          matchBid: true,
        }}
        antiSnipeMinutes={antiSnipeMinutes}
        busy={submitting}
        onConfirm={() => void handleMatchAndApply()}
        onBack={() => setStep("bid")}
      />
    ) : (
      <Stack gap="sm">
        <Text size="sm">Match and apply waiver isn't available on this player anymore.</Text>
        <Group justify="flex-end">
          <Button variant="subtle" onClick={() => setStep("bid")}>
            Back
          </Button>
        </Group>
      </Stack>
    );
  } else if (step !== "bid") {
    if (tieStatus === undefined) {
      body = null;
    } else if (tieStatus === null || tieStatus.leading) {
      // Someone raised, canceled or applied a waiver since - the tie moved.
      body = (
        <Stack gap="sm">
          <Text size="sm">
            {tieStatus?.leading
              ? "You're leading this player now."
              : "Your bid isn't tied with the leader anymore."}
          </Text>
          <Group justify="flex-end">
            <Button variant="subtle" onClick={onClose}>
              Close
            </Button>
          </Group>
        </Stack>
      );
    } else if (step === "tie") {
      body = (
        <TieChoices
          status={tieStatus}
          minIncrement={minIncrement}
          busy={submitting}
          onCancelBid={cancelableTeamId ? () => void handleCancelBid() : undefined}
          onIncrease={() => {
            setBidAmount(tieStatus.price + minIncrement);
            setStep("bid");
          }}
          onApplyWaiver={() => setStep("confirmWaiver")}
          onClose={onClose}
        />
      );
    } else {
      body = (
        <ConfirmWaiver
          confirmation={{ ...tieStatus, matchBid: false }}
          antiSnipeMinutes={antiSnipeMinutes}
          busy={submitting}
          onConfirm={() => void handleApplyWaiver()}
          onBack={() => setStep("tie")}
        />
      );
    }
  }

  return (
    <Modal
      opened={target !== null}
      onClose={onClose}
      title={target ? `Bid on ${target.name}` : ""}
    >
      {step !== "bid" ? (
        <Stack gap="sm">
          {body}
          {errorAlert}
        </Stack>
      ) : (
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
              Match the leader's max and you won't be winning: they bid first. You can then raise
              or apply your waiver spot.
            </Text>
            <Text size="xs" c="dimmed">
              A $0 bid can be canceled. Bids over $0 can only be raised.
            </Text>
          </Stack>
          {allInOption && (
            <AllInChoice
              price={allInOption.price}
              myWaiverPosition={allInOption.myWaiverPosition}
              disabled={submitting}
              onClick={() => setStep("confirmAllIn")}
            />
          )}
          {errorAlert}
          <Group justify="flex-end">
            {cancelableTeamId && (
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
      )}
    </Modal>
  );
}
