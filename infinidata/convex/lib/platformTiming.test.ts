import { describe, expect, it } from "vitest";
import {
  dailyDropWindow,
  moveFinishBy,
  nextYahooWeeklyRun,
  timingPlatformFor,
  weeklyCommissionerWindow,
  yahooDropClearsAt,
} from "./platformTiming";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// Tuesday Oct 6, 2026, 10 PM Eastern (EDT, UTC-4) - the default weekly
// close. Yahoo's run is Tuesday 11:59 PM Pacific (PDT, UTC-7), which is
// Wednesday 06:59 UTC.
const TUE_10PM_ET = Date.UTC(2026, 9, 7, 2, 0);
const YAHOO_RUN = Date.UTC(2026, 9, 7, 6, 59);

describe("timingPlatformFor", () => {
  it("is Yahoo only for now", () => {
    expect(timingPlatformFor({ yahooLeagueKey: "nfl.l.1" })).toBe("yahoo");
    expect(timingPlatformFor({})).toBeNull();
  });
});

describe("nextYahooWeeklyRun", () => {
  it("is Tuesday 11:59 PM Pacific", () => {
    expect(nextYahooWeeklyRun(TUE_10PM_ET)).toBe(YAHOO_RUN);
  });

  it("is strictly after the given time", () => {
    expect(nextYahooWeeklyRun(YAHOO_RUN)).toBe(YAHOO_RUN + 7 * DAY);
  });

  it("follows Pacific daylight saving", () => {
    // Tuesday Nov 10, 2026: PST (UTC-8), so 07:59 UTC Wednesday.
    expect(nextYahooWeeklyRun(Date.UTC(2026, 10, 9))).toBe(Date.UTC(2026, 10, 11, 7, 59));
  });
});

describe("weeklyCommissionerWindow", () => {
  it("gives the default Tuesday 10 PM ET close about 5 hours", () => {
    expect(weeklyCommissionerWindow(TUE_10PM_ET)).toEqual({
      closesAt: TUE_10PM_ET,
      platformRunAt: YAHOO_RUN,
      windowMs: 4 * HOUR + 59 * MINUTE,
      status: "ok",
    });
  });

  it("warns under 2 hours", () => {
    // Wednesday 2 AM ET: 59 minutes before Yahoo's run.
    const window = weeklyCommissionerWindow(TUE_10PM_ET + 4 * HOUR);
    expect(window.windowMs).toBe(59 * MINUTE);
    expect(window.status).toBe("tooShort");
  });

  it("accepts exactly 2 hours", () => {
    expect(weeklyCommissionerWindow(YAHOO_RUN - 2 * HOUR).status).toBe("ok");
  });

  it("warns when the close lands after Yahoo's run", () => {
    // Wednesday 4 AM ET: Yahoo ran an hour earlier.
    expect(weeklyCommissionerWindow(TUE_10PM_ET + 6 * HOUR).status).toBe("afterPlatformRun");
    // Thursday night.
    expect(weeklyCommissionerWindow(TUE_10PM_ET + 2 * DAY).status).toBe("afterPlatformRun");
  });

  it("accepts a close a few days before Yahoo's run", () => {
    // Sunday 10 PM ET.
    const window = weeklyCommissionerWindow(TUE_10PM_ET - 2 * DAY);
    expect(window.windowMs).toBe(2 * DAY + 4 * HOUR + 59 * MINUTE);
    expect(window.status).toBe("ok");
  });
});

describe("dailyDropWindow", () => {
  it("gives the default schedule (next day, 10 PM) exactly 2 hours", () => {
    expect(dailyDropWindow(1, 22, 0)).toEqual({ windowMs: 2 * HOUR, status: "ok" });
  });

  it("warns when the close is later in the day", () => {
    expect(dailyDropWindow(1, 22, 30)).toEqual({ windowMs: 90 * MINUTE, status: "tooShort" });
  });

  it("warns when players clear Yahoo waivers before their run closes", () => {
    expect(dailyDropWindow(2, 22, 0).status).toBe("clearsBeforeClose");
    expect(dailyDropWindow(1, 23, 59).windowMs).toBe(MINUTE);
    // Exactly at the close counts as before it.
    expect(dailyDropWindow(2, 0, 0)).toEqual({ windowMs: 0, status: "clearsBeforeClose" });
  });

  it("is roomy with an earlier close", () => {
    expect(dailyDropWindow(1, 12, 0)).toEqual({ windowMs: 12 * HOUR, status: "ok" });
  });
});

describe("moveFinishBy", () => {
  const droppedAt = Date.UTC(2026, 9, 5, 4, 1);

  it("is Yahoo's weekly run for a weekly win, pinned drops included", () => {
    const weekly = { type: "weekly", closesAt: TUE_10PM_ET };
    expect(moveFinishBy("yahoo", weekly, undefined, YAHOO_RUN)).toBe(YAHOO_RUN);
    expect(moveFinishBy("yahoo", weekly, droppedAt, YAHOO_RUN)).toBe(YAHOO_RUN);
    // Rows from before cycle types existed were all weekly.
    expect(moveFinishBy("yahoo", { closesAt: TUE_10PM_ET }, undefined, YAHOO_RUN)).toBe(
      YAHOO_RUN,
    );
  });

  it("is the drop time plus 2 days for a daily win", () => {
    const daily = { type: "daily", closesAt: droppedAt + DAY };
    expect(yahooDropClearsAt(droppedAt)).toBe(droppedAt + 2 * DAY);
    expect(moveFinishBy("yahoo", daily, droppedAt, YAHOO_RUN)).toBe(droppedAt + 2 * DAY);
  });

  it("is unknown without a drop time, for manual runs, or off Yahoo", () => {
    const daily = { type: "daily", closesAt: droppedAt + DAY };
    expect(moveFinishBy("yahoo", daily, undefined, YAHOO_RUN)).toBeUndefined();
    expect(
      moveFinishBy("yahoo", { type: "manual", closesAt: droppedAt }, droppedAt, YAHOO_RUN),
    ).toBeUndefined();
    expect(moveFinishBy(null, daily, droppedAt, YAHOO_RUN)).toBeUndefined();
  });
});
