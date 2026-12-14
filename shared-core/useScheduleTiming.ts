import { useConvexAuth, useQuery } from "convex/react";
import type { GenericId as Id } from "convex/values";
import { api } from "@infinidata/api";

// Mirrors convex/infinileague/auction/scheduleTiming.ts's ScheduleTiming.
export interface ScheduleTiming {
  platform: "yahoo";
  minWindowMs: number;
  weekly: {
    closesAt: number;
    platformRunAt: number;
    windowMs: number;
    status: "ok" | "tooShort" | "afterPlatformRun";
  };
  daily: {
    windowMs: number;
    status: "ok" | "tooShort" | "clearsBeforeClose";
    platformWaiverDays: number;
  };
}

export interface ScheduleTimingArgs {
  closeWeekday: number;
  closeHour: number;
  closeMinute: number;
  dropDelayDays: number;
}

// Story 89: how the schedule (the Settings form's unsaved values) lines up
// with the platform's waiver timing. Commissioner only - pass enabled
// false for anyone else. Null where InfiniFaab has no timing rules for the
// league's platform yet.
export function useScheduleTiming(
  seasonId: Id<"seasons">,
  args: ScheduleTimingArgs,
  enabled: boolean,
): ScheduleTiming | null | undefined {
  const { isAuthenticated } = useConvexAuth();
  return useQuery(
    api.infinileague.auction.scheduleTiming.getScheduleTiming,
    isAuthenticated && enabled ? { seasonId, ...args } : "skip",
  );
}
