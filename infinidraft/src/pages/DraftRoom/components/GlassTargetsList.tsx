import { Stack, Text } from "@mantine/core";
import { ChevronDown, ChevronUp, Trash2 } from "lucide-react";
import type { Doc } from "@infinidata/dataModel";
import classes from "@shared/glass/GlassMatchupCard.module.css";
import { draftCardData, draftCardStats, type DraftCardContext } from "../../../components/cards/draftCardData";
import { GlassDraftPlayerRow } from "../../../components/cards/GlassDraftPlayerRow";
import type { DraftTierRow } from "../../../types";
import { CARD_GAP } from "@shared/glass/GlassSlot";

export interface TargetRow {
  tag: Doc<"draftPlayerTags">;
  row: DraftTierRow | undefined;
  pick: Doc<"draftPicks"> | undefined;
  draftedByTeam: Doc<"seasonTeams"> | undefined;
}

// Your targets, in your order - glass player cards; a drafted one says who
// took him and for how much. Long-press to move one up or down, or drop it.
export function GlassTargetsList({
  rows,
  ctx,
  rankByFpid,
  onMove,
  onRemove,
  onSelect,
}: {
  rows: TargetRow[];
  ctx: DraftCardContext;
  rankByFpid: ReadonlyMap<number, number>;
  onMove: (index: number, delta: number) => void;
  onRemove: (fpid: number) => void;
  onSelect: (fpid: number) => void;
}) {
  return (
    <Stack gap={CARD_GAP}>
      <span className={classes.sectionLabel}>Targets</span>
      {rows.length === 0 ? (
        <Text size="sm" c="dimmed">
          No targets yet - long-press a player to mark one.
        </Text>
      ) : (
        rows.map(({ tag, row, pick, draftedByTeam }, index) => {
          if (!row) return null;
          const taken = pick
            ? `${draftedByTeam?.isSelf ? "You" : (draftedByTeam?.name ?? "Drafted")}${
                pick.price !== undefined ? ` · $${pick.price}` : ""
              }`
            : undefined;
          return (
            <GlassDraftPlayerRow
              key={tag.fpid}
              data={{
                ...draftCardData(row, ctx),
                rank: rankByFpid.get(row.fpid),
                ...(taken
                  ? {
                      detailText: taken,
                      status: draftedByTeam?.isSelf
                        ? { label: "Yours", color: "saddlebrown" }
                        : { label: "Taken", color: "gray" },
                    }
                  : {}),
              }}
              stats={() => draftCardStats(row, ctx)}
              actions={[
                {
                  key: "up",
                  label: "Up",
                  icon: ChevronUp,
                  color: "gray",
                  disabled: index === 0,
                  onClick: () => onMove(index, -1),
                },
                {
                  key: "down",
                  label: "Down",
                  icon: ChevronDown,
                  color: "gray",
                  disabled: index === rows.length - 1,
                  onClick: () => onMove(index, 1),
                },
                {
                  key: "remove",
                  label: "Remove",
                  icon: Trash2,
                  color: "red",
                  onClick: () => onRemove(tag.fpid),
                },
              ]}
              onSelect={onSelect}
            />
          );
        })
      )}
    </Stack>
  );
}
