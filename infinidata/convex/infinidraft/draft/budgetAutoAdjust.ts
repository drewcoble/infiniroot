import type { MutationCtx } from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";
import type { RosterSlotCounts, SlotDescriptor } from "../../lib/rosterSlots";
import { expandRosterSlots } from "../../lib/rosterSlots";

export type OverspendBehavior = "bench" | "spread" | "ask";

// Only "bench"/"spread" actually redistribute anything - "ask" (labeled
// "Handle manually" in the UI, see src/constants/budget.ts) is the
// explicit opt-out: nothing about the budget changes automatically, full
// stop. Kept as the historical "ask" value rather than renamed, so no
// schema/data migration is needed for leagues that already had it saved.
function shouldAutoAdjust(
  behavior: OverspendBehavior,
): behavior is "bench" | "spread" {
  return behavior === "bench" || behavior === "spread";
}

// Evenly nudges every slot in `targetSlots` by its share of `diff` (the
// total to add, if positive/underspent, or claw back, if
// negative/overspent), clamped so no slot drops below the $1 floor used
// everywhere else in the budget system (lib/budgetPresets.ts's
// generatePresetAmounts, etc.). Re-spreads in passes so one low-budget
// slot hitting its floor doesn't strand the rest of a clawback onto it
// alone. If `targetSlots` collectively can't absorb a full clawback,
// whatever's left over just isn't touched here - callers that want a
// fallback tier (see `redistributeAcrossTiers`) handle that; a lone call
// site leaves it genuinely over cap, and the Budget tab's "$X over" badge
// is the honest signal for that.
function redistribute(
  targetSlots: readonly SlotDescriptor[],
  diff: number,
  currentAmounts: Record<string, number>,
): Record<string, number> {
  const changes: Record<string, number> = {};
  if (targetSlots.length === 0 || diff === 0) return changes;

  if (diff > 0) {
    const share = Math.floor(diff / targetSlots.length);
    let remainder = diff - share * targetSlots.length;
    for (const slot of targetSlots) {
      const bump = share + (remainder > 0 ? 1 : 0);
      if (remainder > 0) remainder--;
      if (bump !== 0) {
        changes[slot.key] = (currentAmounts[slot.key] ?? 0) + bump;
      }
    }
    return changes;
  }

  let remaining = -diff;
  const amounts: Record<string, number> = { ...currentAmounts };
  let room = targetSlots.filter((slot) => (amounts[slot.key] ?? 0) > 1);
  while (remaining > 0 && room.length > 0) {
    const share = Math.max(1, Math.floor(remaining / room.length));
    let tookAny = false;
    for (const slot of room) {
      if (remaining <= 0) break;
      const current = amounts[slot.key] ?? 0;
      const take = Math.min(current - 1, share, remaining);
      if (take > 0) {
        amounts[slot.key] = current - take;
        remaining -= take;
        tookAny = true;
      }
    }
    room = targetSlots.filter((slot) => (amounts[slot.key] ?? 0) > 1);
    if (!tookAny) break;
  }
  for (const slot of targetSlots) {
    const next = amounts[slot.key] ?? 0;
    if (next !== (currentAmounts[slot.key] ?? 0)) {
      changes[slot.key] = next;
    }
  }
  return changes;
}

// How much of the requested diff `changes` actually accounts for, relative
// to `currentAmounts` - lets a caller tell whether `redistribute` fully
// absorbed what it asked for or came up short (only possible on a
// clawback that ran every slot in `targetSlots` down to the $1 floor).
function appliedDiff(
  changes: Record<string, number>,
  targetSlots: readonly SlotDescriptor[],
  currentAmounts: Record<string, number>,
): number {
  let total = 0;
  for (const slot of targetSlots) {
    const changed = changes[slot.key];
    if (changed !== undefined) {
      total += changed - (currentAmounts[slot.key] ?? 0);
    }
  }
  return total;
}

// Tries each tier of slots in order, only spilling into the next tier with
// whatever's still left over once the previous one hits its floor (or, on
// the add-money side, there's never a shortfall to spill in the first
// place since slots have no ceiling). This is what makes "bench" mean
// "bench first, then starters" instead of "bench only".
function redistributeAcrossTiers(
  tiers: readonly (readonly SlotDescriptor[])[],
  diff: number,
  currentAmounts: Record<string, number>,
): Record<string, number> {
  const changes: Record<string, number> = {};
  let remainingDiff = diff;
  for (const tier of tiers) {
    if (remainingDiff === 0) break;
    const tierChanges = redistribute(tier, remainingDiff, currentAmounts);
    Object.assign(changes, tierChanges);
    remainingDiff -= appliedDiff(tierChanges, tier, currentAmounts);
  }
  return changes;
}

// Called from resolvePick right after a self-team pick lands in a tracked
// plan slot - compares what was actually paid against that slot's current
// budgeted amount and, per `behavior`, redistributes the difference:
// "bench" tries open bench slots first and only spills into starter slots
// once the bench can't absorb any more (so starters are protected as long
// as there's bench room, but a big enough clawback still reaches them
// rather than leaving the team silently over cap), "spread" touches every
// slot still open in one tier. Returns the full set of override patches to
// write, including the filled slot's own entry (set to the real price
// paid, not the stale plan amount) - that's what keeps the team's total
// budget conserved exactly when the target slots have enough room to
// absorb the diff; it falls short (visibly, via the unallocated badge)
// only when every tier is floored out. Returns null when there's nothing
// to do (manual mode, or price already matched the plan exactly).
export function computeAutoAdjustedOverrides({
  behavior,
  rosterSlots,
  filledSlotKey,
  price,
  currentAmounts,
  otherOpenSlotKeys,
}: {
  behavior: OverspendBehavior;
  rosterSlots: RosterSlotCounts;
  filledSlotKey: string;
  price: number;
  currentAmounts: Record<string, number>;
  otherOpenSlotKeys: ReadonlySet<string>;
}): Record<string, number> | null {
  if (!shouldAutoAdjust(behavior)) return null;

  const plannedAmount = currentAmounts[filledSlotKey] ?? 0;
  const diff = plannedAmount - price;
  if (diff === 0) return null;

  const openSlots = expandRosterSlots(rosterSlots).filter((slot) =>
    otherOpenSlotKeys.has(slot.key),
  );
  const tiers =
    behavior === "bench"
      ? [
          openSlots.filter((slot) => slot.label.startsWith("BN")),
          openSlots.filter((slot) => !slot.label.startsWith("BN")),
        ]
      : [openSlots];

  const changes = redistributeAcrossTiers(tiers, diff, currentAmounts);
  changes[filledSlotKey] = price;
  return changes;
}

export type PlanAdjustment = NonNullable<Doc<"draftPicks">["planAdjustment"]>;

// DB-aware wrapper resolvePick calls right after inserting a pick with a
// planSlotKey - loads whatever computeAutoAdjustedOverrides needs, then
// writes the result back onto draftLiveBudgetOverrides (creating the row
// if this is the first override of the draft). No-ops for anyone but the
// self team, since budget plans only ever exist for it. Returns what it
// changed, slot by slot, so the pick can keep it for undoPlanAdjustment
// (story 570), or null when nothing changed.
export async function autoAdjustLiveBudgetForPick(
  ctx: MutationCtx,
  draftId: Id<"drafts">,
  seasonId: Id<"seasons">,
  teamId: Id<"seasonTeams">,
  planSlotKey: string,
  price: number,
): Promise<PlanAdjustment | null> {
  const team = await ctx.db.get(teamId);
  if (!team?.isSelf) return null;

  const season = await ctx.db.get(seasonId);
  if (!season) return null;

  const [plan, liveOverride, picks] = await Promise.all([
    ctx.db
      .query("draftBudgetPlans")
      .withIndex("by_draft", (q) => q.eq("draftId", draftId))
      .first(),
    ctx.db
      .query("draftLiveBudgetOverrides")
      .withIndex("by_draft", (q) => q.eq("draftId", draftId))
      .first(),
    ctx.db
      .query("draftPicks")
      .withIndex("by_draft_sequence", (q) => q.eq("draftId", draftId))
      .collect(),
  ]);

  const behavior = liveOverride?.overspendBehavior ?? plan?.overspendBehavior ?? "bench";
  const currentAmounts = {
    ...(plan?.amounts ?? {}),
    ...(liveOverride?.overrides ?? {}),
  };

  const filledSlotKeys = new Set(
    picks
      .filter((pick) => pick.teamId === teamId)
      .map((pick) => pick.planSlotKey)
      .filter((key): key is string => !!key),
  );
  const otherOpenSlotKeys = new Set(
    expandRosterSlots(season.rosterSlots)
      .map((slot) => slot.key)
      .filter((key) => key !== planSlotKey && !filledSlotKeys.has(key)),
  );

  const changes = computeAutoAdjustedOverrides({
    behavior,
    rosterSlots: season.rosterSlots,
    filledSlotKey: planSlotKey,
    price,
    currentAmounts,
    otherOpenSlotKeys,
  });
  if (!changes) return null;

  const before = liveOverride?.overrides ?? {};
  const adjustment: PlanAdjustment = Object.entries(changes).map(([slotKey, to]) => ({
    slotKey,
    from: currentAmounts[slotKey] ?? 0,
    to,
    hadOverride: before[slotKey] !== undefined,
  }));

  const nextOverrides = { ...before, ...changes };
  if (liveOverride) {
    await ctx.db.patch(liveOverride._id, {
      overrides: nextOverrides,
      updatedAt: Date.now(),
    });
  } else {
    await ctx.db.insert("draftLiveBudgetOverrides", {
      draftId,
      overrides: nextOverrides,
      updatedAt: Date.now(),
    });
  }
  return adjustment;
}

// Story 570: removing or undoing a pick takes back what its auto-adjust did
// to the live plan. A slot still at the amount the pick wrote goes back to
// what it was (or back to mirroring the pre-draft plan). A slot changed
// since, by hand on the Budget tab or by a later pick's auto-adjust, keeps
// that change: only this pick's own shift comes off it. A slot that a later
// pick or keeper has since filled keeps its price, so its share of the
// shift goes to the open slots instead, the way the plan's Auto Adjustments
// setting spreads money ("Handle manually" spreads it evenly). The same
// goes for any amount the $1 floor kept a slot from giving back. That way
// the plan's total comes back to what it was. A plan reset since the pick
// (no live row, or the slot no longer overridden) has nothing to take back.
// Call after the pick is deleted.
export async function undoPlanAdjustment(
  ctx: MutationCtx,
  pick: Doc<"draftPicks">,
): Promise<void> {
  if (!pick.planAdjustment || pick.planAdjustment.length === 0) return;
  const live = await ctx.db
    .query("draftLiveBudgetOverrides")
    .withIndex("by_draft", (q) => q.eq("draftId", pick.draftId))
    .first();
  if (!live) return;
  const filledByOthers = new Set(
    (
      await ctx.db
        .query("draftPicks")
        .withIndex("by_draft_sequence", (q) => q.eq("draftId", pick.draftId))
        .collect()
    )
      .filter((other) => other.teamId === pick.teamId && other._id !== pick._id)
      .map((other) => other.planSlotKey)
      .filter((key): key is string => !!key),
  );

  const overrides = { ...live.overrides };
  let changed = false;
  // Money the plan still has to give back (positive) or take back
  // (negative) somewhere else.
  let owed = 0;
  for (const { slotKey, from, to, hadOverride } of pick.planAdjustment) {
    const current = overrides[slotKey];
    if (current === undefined) continue;
    const shift = to - from;
    if (filledByOthers.has(slotKey)) {
      owed -= shift;
      continue;
    }
    changed = true;
    if (current === to) {
      if (hadOverride) overrides[slotKey] = from;
      else delete overrides[slotKey];
    } else {
      // Same $1 floor as the auto-adjust itself, unless the slot started
      // lower than that.
      const wanted = current - shift;
      const next = Math.max(Math.min(1, from), wanted);
      overrides[slotKey] = next;
      owed -= next - wanted;
    }
  }

  if (owed !== 0) {
    const draft = await ctx.db.get(pick.draftId);
    const season = draft ? await ctx.db.get(draft.seasonId) : null;
    const plan = await ctx.db
      .query("draftBudgetPlans")
      .withIndex("by_draft", (q) => q.eq("draftId", pick.draftId))
      .first();
    if (season) {
      const behavior = live.overspendBehavior ?? plan?.overspendBehavior ?? "bench";
      const openSlots = expandRosterSlots(season.rosterSlots).filter(
        (slot) => !filledByOthers.has(slot.key),
      );
      const tiers =
        behavior === "bench"
          ? [
              openSlots.filter((slot) => slot.label.startsWith("BN")),
              openSlots.filter((slot) => !slot.label.startsWith("BN")),
            ]
          : [openSlots];
      const amounts = { ...(plan?.amounts ?? {}), ...overrides };
      const spread = redistributeAcrossTiers(tiers, owed, amounts);
      if (Object.keys(spread).length > 0) {
        Object.assign(overrides, spread);
        changed = true;
      }
    }
  }

  if (!changed) return;
  await ctx.db.patch(live._id, { overrides, updatedAt: Date.now() });
}
