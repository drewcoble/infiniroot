import { useState } from "react";
import { Stack, Text } from "@mantine/core";
import { GlassSegmented } from "@shared/glass/GlassSegmented";
import classes from "@shared/glass/GlassMatchupCard.module.css";
import { draftCardData, draftCardStats, type DraftCardContext } from "../../../components/cards/draftCardData";
import { tagActions } from "../../../components/cards/draftCardActions";
import { GlassDraftPlayerRow } from "../../../components/cards/GlassDraftPlayerRow";
import type { NominationStrategyResults } from "../../../lib/nominationStrategies";
import type { PlayerTag } from "../../../types";
import { CARD_GAP } from "@shared/glass/GlassSlot";

type Strategy = "highDemand" | "discount" | "dump";

const EMPTY_TEXT: Record<Strategy, string> = {
  highDemand: "No high-demand nominations right now.",
  discount: "No discount nominations right now.",
  dump: "Nothing to dump yet - you still need every position.",
};

// Who to put on the block next, by strategy - glass player cards with the
// reason on the detail line; long-press to nominate.
export function GlassRecommendedNominations({
  results,
  ctx,
  rankByFpid,
  hasActiveNomination,
  onNominate,
  onSetTag,
  onSelect,
}: {
  results: NominationStrategyResults;
  ctx: DraftCardContext;
  rankByFpid: ReadonlyMap<number, number>;
  hasActiveNomination: boolean;
  onNominate: (fpid: number) => void;
  onSetTag: (fpid: number, tag: PlayerTag) => void;
  onSelect: (fpid: number) => void;
}) {
  const [strategy, setStrategy] = useState<Strategy>("highDemand");
  const rows = results[strategy];

  return (
    <Stack gap={CARD_GAP}>
      <span className={classes.sectionLabel}>Recommended nominations</span>
      <GlassSegmented
        compact
        label="Nomination strategy"
        value={strategy}
        onChange={setStrategy}
        options={[
          { label: "High demand", value: "highDemand" as const },
          { label: "Great time", value: "discount" as const },
          { label: "Don't need", value: "dump" as const },
        ]}
      />
      {rows.length === 0 ? (
        <Text size="sm" c="dimmed">
          {EMPTY_TEXT[strategy]}
        </Text>
      ) : (
        rows.map(({ row, reason }) => (
          <GlassDraftPlayerRow
            key={row.fpid}
            data={{
              ...draftCardData(row, ctx),
              rank: rankByFpid.get(row.fpid),
              detailText: reason,
            }}
            stats={() => draftCardStats(row, ctx)}
            actions={[
              ...tagActions(ctx.tagByFpid.get(row.fpid), (tag) => onSetTag(row.fpid, tag)),
              {
                key: "nominate",
                label: "Nominate",
                color: "saddlebrown",
                tinted: true,
                disabled: hasActiveNomination,
                onClick: () => onNominate(row.fpid),
              },
            ]}
            onSelect={onSelect}
          />
        ))
      )}
      {hasActiveNomination && (
        <Text size="xs" c="dimmed">
          Resolve the current nomination first.
        </Text>
      )}
    </Stack>
  );
}
