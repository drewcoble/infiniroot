import { useCallback, useEffect, useRef, useState } from "react";
import { ConvexError } from "convex/values";
import { Button, Group, Modal, Stack, Text } from "@mantine/core";

// Drew (Dec 23): when a snake/linear keeper lands in a round its team
// already has (another keeper, or a pick that was traded or forfeited), ask
// whether it goes a round earlier, a round later, or not at all, instead of
// moving it quietly. A team can keep one player per pick it holds in a
// round, so this only comes up once all of them are used. The server
// refuses with the nearest open round on each side (picks.ts's
// assertKeeperRoundOpen); this asks and tries again.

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

  // One question at a time: a second one (a quick add while the first is
  // open) waits its turn instead of replacing it.
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const mounted = useRef(true);
  const openResolve = useRef<((round: number | null) => void) | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      // Leaving the screen cancels the open question and any waiting ones.
      mounted.current = false;
      openResolve.current?.(null);
      openResolve.current = null;
    };
  }, []);
  const choose = useCallback((taken: KeeperRoundTaken, details: KeeperRoundAskDetails) => {
    const next = queue.current.then(
      () =>
        new Promise<number | null>((resolve) => {
          if (!mounted.current) {
            resolve(null);
            return;
          }
          openResolve.current = resolve;
          setAsk({ ...details, taken, resolve });
        }),
    );
    queue.current = next;
    return next;
  }, []);

  const close = (round: number | null) => {
    ask?.resolve(round);
    openResolve.current = null;
    setAsk(null);
  };

  // Runs attempt(round). If that round is taken, asks which round to use
  // and runs it again with that one. Resolves to the round that was saved,
  // or null when they cancel; any other error is thrown to the caller.
  const withRoundChoice = useCallback(
    async (
      attempt: (round: number) => Promise<unknown>,
      round: number,
      details: KeeperRoundAskDetails,
    ): Promise<number | null> => {
      let next = round;
      // The round picked can fill up while a question waits its turn; then
      // it asks again with fresh choices. A few rounds at most.
      for (let tries = 0; ; tries++) {
        try {
          await attempt(next);
          return next;
        } catch (err) {
          const taken = keeperRoundTakenFrom(err);
          if (!taken || tries >= 3) throw err;
          const chosen = await choose(taken, details);
          if (chosen === null) return null;
          next = chosen;
        }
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
            {ask.teamName ?? "This team"} has no open pick left in round {ask.taken.round}.{" "}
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

  return { withRoundChoice, modal, asking: ask !== null };
}
