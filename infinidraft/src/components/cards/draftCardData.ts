import type { StatGroup } from "@shared/glass/StatGroups";
import type { ConsistencyLabel } from "../../lib/consistency";
import type { StandardValueRow } from "../../lib/standardValues";
import type { DraftTierRow, PlayerTag, ValueGap } from "../../types";
import { draftPlayerStats } from "./draftPlayerStats";
import type { GlassDraftPlayerRowData } from "./GlassDraftPlayerRow";

// Everything a list needs on hand to turn a draft-board row into a glass
// player card - each list builds these maps already for its own columns.
export interface DraftCardContext {
  isAuction: boolean;
  standardValueByFpid: ReadonlyMap<number, StandardValueRow>;
  blendedAdpByFpid: ReadonlyMap<number, number>;
  ourRankByFpid: ReadonlyMap<number, number>;
  valueGapByFpid: ReadonlyMap<number, ValueGap>;
  tagByFpid: ReadonlyMap<number, PlayerTag>;
  injuriesByFpid: ReadonlyMap<number, { status: string; statusShort: string }>;
  rookieFpids: ReadonlySet<number>;
  consistencyByFpid?: ReadonlyMap<number, ConsistencyLabel> | undefined;
}

// The big value and its "vs the market" line: $ against ESPN's price for
// auction, ADP against our own rank for snake/linear.
export function draftCardValue(
  row: DraftTierRow,
  ctx: DraftCardContext,
): Pick<GlassDraftPlayerRowData, "value" | "versus"> {
  if (ctx.isAuction) {
    const standardValue = ctx.standardValueByFpid.get(row.fpid);
    const diff = standardValue
      ? Math.round(row.dollarValue) - Math.round(standardValue.auctionValue)
      : undefined;
    return {
      value: `$${Math.round(row.dollarValue)}`,
      versus:
        diff === undefined
          ? undefined
          : { label: `Mkt ${diff > 0 ? "+" : diff < 0 ? "-" : "±"}$${Math.abs(diff)}`, diff },
    };
  }
  const adp = ctx.blendedAdpByFpid.get(row.fpid);
  const ourRank = ctx.ourRankByFpid.get(row.fpid);
  const diff = adp !== undefined && ourRank !== undefined ? Math.round(adp) - ourRank : undefined;
  return {
    value: adp !== undefined ? `ADP ${adp.toFixed(1)}` : "",
    versus: diff === undefined ? undefined : { label: `vs ADP ${diff > 0 ? "+" : ""}${diff}`, diff },
  };
}

export function draftCardData(row: DraftTierRow, ctx: DraftCardContext): GlassDraftPlayerRowData {
  return {
    fpid: row.fpid,
    rank: ctx.isAuction ? undefined : ctx.ourRankByFpid.get(row.fpid),
    name: row.name,
    position: row.position,
    positionRank: row.positionRank,
    team: row.team ?? null,
    tierLabel: row.tierLabel,
    isRookie: ctx.rookieFpids.has(row.fpid),
    injury: ctx.injuriesByFpid.get(row.fpid),
    tag: ctx.tagByFpid.get(row.fpid),
    valueGap: ctx.valueGapByFpid.get(row.fpid),
    consistency: ctx.consistencyByFpid?.get(row.fpid),
    keeperLabel: undefined,
    ...draftCardValue(row, ctx),
  };
}

export function draftCardStats(row: DraftTierRow, ctx: DraftCardContext): StatGroup[] {
  return draftPlayerStats({
    isAuction: ctx.isAuction,
    position: row.position,
    dollarValue: row.dollarValue,
    marketValue: ctx.standardValueByFpid.get(row.fpid)?.auctionValue,
    ourRank: ctx.ourRankByFpid.get(row.fpid),
    adp: ctx.blendedAdpByFpid.get(row.fpid),
    points: row.points,
    valueGap: ctx.valueGapByFpid.get(row.fpid),
    consistency: ctx.consistencyByFpid?.get(row.fpid),
  });
}
