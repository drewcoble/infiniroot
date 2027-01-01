import { Stack, Text } from "@mantine/core";
import { Trash2 } from "lucide-react";
import type { Doc, Id } from "@infinidata/dataModel";
import classes from "@shared/glass/GlassMatchupCard.module.css";
import type { Position } from "@shared/positionColors";
import type { DraftTierRow } from "../../types";
import { draftCardData, draftCardStats, type DraftCardContext } from "./draftCardData";
import { GlassDraftPlayerRow } from "./GlassDraftPlayerRow";
import { CARD_GAP } from "@shared/glass/GlassSlot";

// "3.07" for a snake/linear pick (round.pick), "#28" otherwise.
function pickLabel(pick: Doc<"draftPicks">): string {
  return pick.round !== undefined && pick.pickInRound !== undefined
    ? `${pick.round}.${String(pick.pickInRound).padStart(2, "0")}`
    : `#${pick.sequence}`;
}

// Recent picks as glass player cards: the pick number in the chip, who
// took him on the detail line, the price (auction) on the right. Long-press
// for the detail card - with Remove pick when `onRemove` is given.
export function GlassPickList({
  picks,
  boardByFpid,
  teamNameById,
  ctx,
  playerByFpid,
  trackConsecutiveYears,
  onSelect,
  onRemove,
}: {
  picks: Doc<"draftPicks">[];
  boardByFpid: ReadonlyMap<number, DraftTierRow>;
  teamNameById: ReadonlyMap<string, string>;
  ctx: DraftCardContext;
  // For a pick that isn't on the value board (a keeper outside the
  // draft-relevant pool, say) - just who he is.
  playerByFpid: ReadonlyMap<number, { name: string; team: string | null; position: Position }>;
  trackConsecutiveYears: boolean;
  onSelect: (fpid: number) => void;
  onRemove?: ((pickId: Id<"draftPicks">) => void) | undefined;
}) {
  return (
    <Stack gap={CARD_GAP}>
      <span className={classes.sectionLabel}>Recent picks</span>
      {picks.length === 0 ? (
        <Text size="sm" c="dimmed">
          No picks yet.
        </Text>
      ) : (
        picks.map((pick) => {
          const row = boardByFpid.get(pick.fpid);
          const player = playerByFpid.get(pick.fpid);
          if (!row && !player) return null;
          const base = row
            ? draftCardData(row, ctx)
            : {
                fpid: pick.fpid,
                rank: undefined,
                name: player!.name,
                position: player!.position,
                positionRank: undefined,
                team: player!.team,
                tierLabel: undefined,
                isRookie: ctx.rookieFpids.has(pick.fpid),
                injury: ctx.injuriesByFpid.get(pick.fpid),
                tag: ctx.tagByFpid.get(pick.fpid),
                valueGap: undefined,
                consistency: undefined,
                keeperLabel: undefined,
                value: "",
                versus: undefined,
              };
          const keeper = pick.isKeeper
            ? trackConsecutiveYears
              ? `Keeper · Yr ${pick.keeperStreak ?? 1}`
              : "Keeper"
            : undefined;
          const ourValue = row ? Math.round(row.dollarValue) : undefined;
          return (
            <GlassDraftPlayerRow
              key={pick._id}
              data={{
                ...base,
                chip: pickLabel(pick),
                // Autopicks (story 459) say so, like the board does.
                detailText: `${teamNameById.get(pick.teamId) ?? "—"}${
                  pick.isAutopick ? " · Autopick" : ""
                }`,
                keeperLabel: keeper,
                // Auction: what he went for, against our value for him.
                ...(ctx.isAuction && pick.price !== undefined
                  ? {
                      value: `$${pick.price}`,
                      versus:
                        ourValue !== undefined
                          ? { label: `Val $${ourValue}`, diff: ourValue - pick.price }
                          : undefined,
                    }
                  : {}),
              }}
              stats={() => (row ? draftCardStats(row, ctx) : [])}
              actions={
                onRemove
                  ? [
                      {
                        key: "remove",
                        label: "Remove pick",
                        icon: Trash2,
                        color: "red",
                        onClick: () => onRemove(pick._id),
                      },
                    ]
                  : []
              }
              onSelect={onSelect}
            />
          );
        })
      )}
    </Stack>
  );
}
