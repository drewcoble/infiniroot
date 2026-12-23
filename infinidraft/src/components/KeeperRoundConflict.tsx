import { useCallback, useState } from "react";
import { ConvexError } from "convex/values";
import { Button, Group, Modal, Stack, Text } from "@mantine/core";

// Drew (Dec 23): when a snake/linear keeper lands in a round its team
// already has (another keeper, or a pick that was traded or forfeited), ask
// whether it goes a round earlier, a round later, or not at all, instead of
// moving it quietly. The server refuses with the nearest open round on each
// side (picks.ts's assertKeeperRoundOpen); this asks and tries again.

export interface KeeperRoundTaken {
  round: number;
  earlier: number | null;
  later: number | null;
}

export function keeperRoundTakenFrom(err: unknown): KeeperRoundTaken | null {
  if (!(err instanceof ConvexError)) return null;
  const data = err.data as {
    code?: unknown;
    round?: unknown;
    earlier?: unknown;
    later?: unknown;
  } | null;
  if (!data || data.code !== "keeperRoundTaken" || typeof data.round !== "number") return null;
  return {
    round: data.round,
    earlier: typeof data.earlier === "number" ? data.earlier : null,
    later: typeof data.later === "number" ? data.later : null,
  };
}

export interface KeeperRoundAskDetails {
  playerName: string;
  teamName?: string | undefined;
  // "add" offers "Don't add" in place of "Cancel".
  action: "add" | "change";
}

interface PendingAsk extends KeeperRoundAskDetails {
  taken: KeeperRoundTaken;
  resolve: (round: number | null) => void;
}

export function useKeeperRoundConflict(preferred: "earlier" | "later" = "earlier") {
  const [ask, setAsk] = useState<PendingAsk | null>(null);

  const choose = useCallback(
    (taken: KeeperRoundTaken, details: KeeperRoundAskDetails) =>
      new Promise<number | null>((resolve) => setAsk({ ...details, taken, resolve })),
    [],
  );

  const close = (round: number | null) => {
    ask?.resolve(round);
    setAsk(null);
  };

  // Runs attempt(round). If that round is taken, asks which round to use
  // and runs it again with that one. Resolves false when they cancel; any
  // other error is thrown to the caller as usual.
  const withRoundChoice = useCallback(
    async (
      attempt: (round: number) => Promise<unknown>,
      round: number,
      details: KeeperRoundAskDetails,
    ): Promise<boolean> => {
      try {
        await attempt(round);
        return true;
      } catch (err) {
        const taken = keeperRoundTakenFrom(err);
        if (!taken) throw err;
        const chosen = await choose(taken, details);
        if (chosen === null) return false;
        await attempt(chosen);
        return true;
      }
    },
    [choose],
  );

  const options = ask
    ? (
        [
          ask.taken.earlier !== null
            ? { side: "earlier" as const, round: ask.taken.earlier }
            : null,
          ask.taken.later !== null ? { side: "later" as const, round: ask.taken.later } : null,
        ].filter((o): o is { side: "earlier" | "later"; round: number } => o !== null)
      )
    : [];

  const modal = (
    <Modal
      opened={ask !== null}
      onClose={() => close(null)}
      title={ask ? `Round ${ask.taken.round} is taken` : ""}
      centered
      size="sm"
    >
      {ask && (
        <Stack gap="md">
          <Text size="sm">
            {ask.teamName ?? "This team"} already has a keeper in round {ask.taken.round}, or
            doesn&apos;t hold that pick.{" "}
            {options.length > 0
              ? `Where should ${ask.playerName} go?`
              : `There's no open round for ${ask.playerName}. Remove or move another keeper first.`}
          </Text>
          <Group justify="flex-end" gap="sm">
            <Button variant="subtle" color="gray" onClick={() => close(null)}>
              {ask.action === "add" ? "Don't add" : "Cancel"}
            </Button>
            {options.map((option) => (
              <Button
                key={option.side}
                variant={option.side === preferred || options.length === 1 ? "filled" : "default"}
                onClick={() => close(option.round)}
              >
                Round {option.round} ({option.side})
              </Button>
            ))}
          </Group>
        </Stack>
      )}
    </Modal>
  );

  return { withRoundChoice, modal };
}
