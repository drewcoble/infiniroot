import { useCallback, useEffect, useRef, useState } from "react";
import { ConvexError } from "convex/values";
import { Button, Group, Modal, Stack, Text } from "@mantine/core";

// Story 569: an auction win over the team's max bid, or for a team whose
// roster is full, asks before it's recorded instead of going through
// quietly. The host can still record it (story 491's warn, not lock). The
// server decides, from the picks it has (picks.ts resolvePick, via
// settingsChecks.ts auctionWinWarnings), so every way of logging a win
// gets the same check: Assign, "I won" and "Log winner", phone or desktop.

export function auctionWinWarningsFrom(err: unknown): string[] | null {
  if (!(err instanceof ConvexError)) return null;
  const data = err.data as { code?: unknown; warnings?: unknown } | null;
  if (!data || data.code !== "auctionWinWarning" || !Array.isArray(data.warnings)) return null;
  const warnings = data.warnings.filter((w): w is string => typeof w === "string");
  return warnings.length > 0 ? warnings : null;
}

interface PendingAsk {
  warnings: string[];
  resolve: (recordAnyway: boolean) => void;
}

export function useAuctionWinWarning() {
  const [ask, setAsk] = useState<PendingAsk | null>(null);
  const openResolve = useRef<((recordAnyway: boolean) => void) | null>(null);
  useEffect(
    () => () => {
      // Leaving the draft room answers an open question with "Go back".
      openResolve.current?.(false);
      openResolve.current = null;
    },
    [],
  );

  const close = (recordAnyway: boolean) => {
    ask?.resolve(recordAnyway);
    openResolve.current = null;
    setAsk(null);
  };

  // One win at a time (story 573): a second press of Assign, "I won" or
  // "Log winner" while the first is still saving, or while its warning is
  // open, is ignored. Without this, the second call reached the server
  // after the player had left the block and showed an error for a win that
  // went through.
  const busy = useRef(false);

  // Runs record(false). If the server warns, asks, and on "Record anyway"
  // runs record(true). Resolves to true once the win is recorded, false
  // when the host goes back or the press was ignored. Any other error is
  // thrown to the caller.
  const recordWin = useCallback(
    async (record: (overrideWarnings: boolean) => Promise<unknown>): Promise<boolean> => {
      if (busy.current) return false;
      busy.current = true;
      try {
        try {
          await record(false);
          return true;
        } catch (err) {
          const warnings = auctionWinWarningsFrom(err);
          if (!warnings) throw err;
          const recordAnyway = await new Promise<boolean>((resolve) => {
            openResolve.current = resolve;
            setAsk({ warnings, resolve });
          });
          if (!recordAnyway) return false;
          await record(true);
          return true;
        }
      } finally {
        busy.current = false;
      }
    },
    [],
  );

  const modal = (
    <Modal
      opened={ask !== null}
      onClose={() => close(false)}
      title="Record this win anyway?"
      centered
      size="sm"
    >
      {ask && (
        <Stack gap="md">
          {ask.warnings.map((warning) => (
            <Text key={warning} size="sm">
              {warning}
            </Text>
          ))}
          <Group justify="flex-end" gap="sm">
            <Button variant="default" onClick={() => close(false)}>
              Go back
            </Button>
            <Button color="red" onClick={() => close(true)}>
              Record anyway
            </Button>
          </Group>
        </Stack>
      )}
    </Modal>
  );

  return { recordWin, modal };
}
