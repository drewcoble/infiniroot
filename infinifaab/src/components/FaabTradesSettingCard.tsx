import { useState } from "react";
import type { GenericId as Id } from "convex/values";
import { Alert, Card, Stack, Switch, Text, Title } from "@mantine/core";
import { getErrorMessage } from "@shared/errors";
import type { FaabMode } from "@shared-core/useFaabLedger";
import { useSetFaabTradesAllowed } from "@shared-core/useFaabTrades";

interface FaabTradesSettingCardProps {
  seasonId: Id<"seasons">;
  isCommissioner: boolean;
  allowed: boolean;
  faabMode: FaabMode;
}

// The league's "FAAB can be traded" setting (convex/infinileague/auction/
// settings.ts's setFaabTradesAllowed). Everyone sees it; only the
// commissioner can flip it, and it saves on its own.
export function FaabTradesSettingCard({
  seasonId,
  isCommissioner,
  allowed,
  faabMode,
}: FaabTradesSettingCardProps) {
  const setAllowed = useSetFaabTradesAllowed();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleChange = async (checked: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await setAllowed({ seasonId, allowed: checked });
    } catch (err) {
      setError(getErrorMessage(err, "Failed to save."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card padding="md" radius="md">
      <Stack gap="sm">
        <Title order={5}>FAAB trades</Title>
        <Switch
          label="FAAB can be traded between teams"
          checked={allowed}
          disabled={!isCommissioner || busy}
          onChange={(e) => void handleChange(e.currentTarget.checked)}
        />
        <Text size="xs" c="dimmed">
          {faabMode === "mirrored"
            ? "This league's FAAB is kept on its platform, so trades are recorded there."
            : "The commissioner records each trade in the FAAB ledger on the Dashboard. A team can't trade dollars its winning bids are holding."}
        </Text>
        {error && (
          <Alert color="red" variant="light">
            {error}
          </Alert>
        )}
      </Stack>
    </Card>
  );
}
