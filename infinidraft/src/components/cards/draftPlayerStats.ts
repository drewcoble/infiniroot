import type { StatGroup } from "@shared/glass/StatGroups";
import type { ConsistencyLabel } from "../../lib/consistency";
import type { Position, ValueGap } from "../../types";

const VALUE_GAP_LABEL: Record<ValueGap["direction"], string> = {
  undervalued: "Undervalued",
  breakout: "Breakout",
  falloff: "Falloff",
  overvalued: "Overvalued",
};

const dash = (value: string | undefined) => value ?? "—";

// The long-press card's numbers (GlassDraftPlayerPopover): this league's
// value against the market, the projection, and last season - the same
// numbers the Players lists show, in one place.
export function draftPlayerStats({
  isAuction,
  position,
  dollarValue,
  marketValue,
  ourRank,
  adp,
  points,
  valueGap,
  consistency,
}: {
  isAuction: boolean;
  position: Position;
  dollarValue: number | undefined;
  marketValue: number | undefined;
  ourRank: number | undefined;
  adp: number | undefined;
  points: number;
  valueGap: ValueGap | undefined;
  consistency: ConsistencyLabel | undefined;
}): StatGroup[] {
  const value: StatGroup = isAuction
    ? {
        label: "Value",
        items: [
          { label: "Ours", value: dash(dollarValue !== undefined ? `$${Math.round(dollarValue)}` : undefined) },
          { label: "Market", value: dash(marketValue !== undefined ? `$${Math.round(marketValue)}` : undefined) },
          { label: "Proj pts", value: String(Math.round(points)) },
        ],
      }
    : {
        label: "Value",
        items: [
          { label: "Our rank", value: dash(ourRank !== undefined ? `#${ourRank}` : undefined) },
          { label: "ADP", value: dash(adp !== undefined ? adp.toFixed(1) : undefined) },
          { label: "Proj pts", value: String(Math.round(points)) },
        ],
      };
  const groups: StatGroup[] = [value];
  if (valueGap) {
    groups.push({
      label: `Last year · ${VALUE_GAP_LABEL[valueGap.direction]}`,
      items: [
        { label: "PPG", value: valueGap.lastYearPpg.toFixed(1) },
        { label: "Finished", value: `${position}${valueGap.lastYearRank}` },
        { label: "Proj", value: `${position}${valueGap.projRank}` },
        { label: "ADP", value: `${position}${valueGap.adpRank}` },
      ],
    });
  }
  if (consistency) {
    groups.push({ label: "Consistency", items: [{ label: "Last year", value: consistency }] });
  }
  return groups;
}
