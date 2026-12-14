import { useState } from "react";
import { Alert, Button, Stack, Text } from "@mantine/core";
import type { GenericId as Id } from "convex/values";
import { getErrorMessage } from "@shared/errors";
import type { AuctionResultRow } from "@shared-core/useAuctionResults";
import {
  useCloseMoveCheck,
  useDismissPlatformClaim,
  type MoveCheckRow,
  type MoveProblemRow,
  type PlatformClaimRow,
} from "@shared-core/useMoveChecks";

// Story 96: the commissioner's view of whether each win's move landed on
// Yahoo, and of Yahoo waiver claims no InfiniFaab result explains. Every
// list here is empty for managers (the queries return nothing), so nothing
// renders for them.

const PLATFORM = "Yahoo";

function useRunAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (action: () => Promise<unknown>, fallback: string) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(getErrorMessage(err, fallback));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}

function problemText(problem: MoveProblemRow, row: AuctionResultRow, check: MoveCheckRow): string {
  const player = row.playerName ?? `Player #${row.fpid}`;
  const winner = row.winnerTeamName ?? "the winning team";
  switch (problem.kind) {
    case "otherTeam":
      return (
        `${player} went to ${problem.teamName ?? "another team"} on ${PLATFORM}` +
        (problem.viaWaiverClaim ? ` on a ${PLATFORM} waiver claim` : "") +
        `, not ${winner}. Undo that move and add ${player} to ${winner}.`
      );
    case "wrongDrop":
      return check.openSpot
        ? `The move dropped ${problem.playerName ?? "a player"}, but this win used an open spot.`
        : `The move dropped ${problem.playerName ?? "a player"} instead of ${row.dropPlayerName ?? "the win's drop"}.`;
    case "priceDiffers":
      return `${PLATFORM} charged $${problem.platformPrice ?? "?"} FAB, but the price was $${row.price ?? "?"}.`;
    case "faabNotCharged":
      return `${PLATFORM}'s FAB for ${winner} doesn't show the $${row.price ?? "?"} for ${player} yet.`;
    case "clearedWaivers":
      return `${player} has cleared ${PLATFORM} waivers and is a free agent now. Add ${player} to ${winner} before another team does.`;
    case "late": {
      const missing = !check.added
        ? `adding ${player}`
        : `dropping ${row.dropPlayerName ?? "the win's drop"}`;
      return `${winner}'s move isn't on ${PLATFORM} yet: ${missing}.`;
    }
  }
}

interface RunMoveChecksProps {
  seasonId: Id<"seasons">;
  rows: AuctionResultRow[];
  checks: MoveCheckRow[];
}

// Under one run's results: how many of its moves are on Yahoo, and one
// notice per move with a problem.
export function RunMoveChecks({ seasonId, rows, checks }: RunMoveChecksProps) {
  const closeCheck = useCloseMoveCheck();
  const { busy, error, run } = useRunAction();
  if (checks.length === 0) return null;

  const rowByFpid = new Map(rows.map((row) => [row.fpid, row]));
  const done = checks.filter((check) => check.status !== "waiting").length;
  const withProblems = checks.filter((check) => check.problems.length > 0);

  return (
    <Stack gap={6}>
      <Text size="xs" c="dimmed">
        {done === checks.length
          ? `All ${checks.length} ${checks.length === 1 ? "move is" : "moves are"} on ${PLATFORM}.`
          : `${done} of ${checks.length} ${checks.length === 1 ? "move" : "moves"} on ${PLATFORM} so far.`}
      </Text>
      {withProblems.map((check) => {
        const row = rowByFpid.get(check.fpid);
        if (!row) return null;
        return (
          <Alert key={check.id} color="yellow" variant="light">
            <Stack gap={6} align="flex-start">
              {check.problems.map((problem) => (
                <Text key={problem.kind} size="sm">
                  {problemText(problem, row, check)}
                </Text>
              ))}
              <Button
                size="xs"
                variant="light"
                disabled={busy}
                onClick={() =>
                  void run(
                    () =>
                      closeCheck({
                        seasonId,
                        checkId: check.id as Id<"faAuctionMoveChecks">,
                      }),
                    "Couldn't update this move.",
                  )
                }
              >
                Mark handled
              </Button>
            </Stack>
          </Alert>
        );
      })}
      {error && (
        <Text size="xs" c="red">
          {error}
        </Text>
      )}
    </Stack>
  );
}

interface PlatformClaimsAlertProps {
  seasonId: Id<"seasons">;
  claims: PlatformClaimRow[];
}

// Yahoo waiver claims no InfiniFaab result explains. The league rule is no
// Yahoo claims, so each one is for the commissioner to undo on Yahoo.
export function PlatformClaimsAlert({ seasonId, claims }: PlatformClaimsAlertProps) {
  const dismissClaim = useDismissPlatformClaim();
  const { busy, error, run } = useRunAction();
  if (claims.length === 0) return null;

  return (
    <Alert color="yellow" variant="light" title={`${PLATFORM} waiver claims to undo`}>
      <Stack gap={8} align="flex-start">
        <Text size="sm">
          Waiver players go through InfiniFaab, so these claims made on {PLATFORM} need to be
          undone there. Free agent adds are fine and aren't listed.
        </Text>
        {claims.map((claim) => (
          <Stack key={claim.id} gap={4} align="flex-start">
            <Text size="sm">
              {claim.teamName ?? "A team"} claimed {claim.playerName} on{" "}
              {new Date(claim.claimedAt).toLocaleDateString()}
              {claim.faabBid !== null ? ` for $${claim.faabBid} FAB` : ""}.
            </Text>
            <Button
              size="xs"
              variant="light"
              disabled={busy}
              onClick={() =>
                void run(
                  () =>
                    dismissClaim({
                      seasonId,
                      claimId: claim.id as Id<"faAuctionPlatformClaims">,
                    }),
                  "Couldn't dismiss this claim.",
                )
              }
            >
              Dismiss
            </Button>
          </Stack>
        ))}
        {error && (
          <Text size="xs" c="red">
            {error}
          </Text>
        )}
      </Stack>
    </Alert>
  );
}
