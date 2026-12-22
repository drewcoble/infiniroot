import { describe, expect, it } from "vitest";
import {
  DEFAULT_PAUSE_END_MINUTE,
  DEFAULT_PAUSE_START_MINUTE,
  effectivePauseWindow,
  etMinuteOfDay,
  isInPauseWindow,
  nextEtMinuteAfter,
  nextPickClockTransition,
  pausePickClock,
  resumePickClock,
  retimePickClock,
  settlePickClock,
  startPickClock,
  validatePickClockSettings,
  type PauseWindow,
  type PickClockSettings,
} from "./pickClockMath";

/**
 * Story 458: the pick clock's time math - expiry, the slow-draft overnight
 * pause (Eastern time, across midnight and DST), and commissioner
 * pause/resume.
 */

const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;

// Eastern wall-clock times as UTC ms. EST is UTC-5, EDT is UTC-4.
const est = (y: number, m: number, d: number, h: number, mi = 0) =>
  Date.UTC(y, m - 1, d, h + 5, mi);
const edt = (y: number, m: number, d: number, h: number, mi = 0) =>
  Date.UTC(y, m - 1, d, h + 4, mi);

const OVERNIGHT: PauseWindow = {
  startMinute: DEFAULT_PAUSE_START_MINUTE,
  endMinute: DEFAULT_PAUSE_END_MINUTE,
};

const settings = (overrides: Partial<PickClockSettings> = {}): PickClockSettings => ({
  enabled: true,
  pickSeconds: 12 * 60 * 60,
  overnightPause: true,
  pauseStartMinute: DEFAULT_PAUSE_START_MINUTE,
  pauseEndMinute: DEFAULT_PAUSE_END_MINUTE,
  ...overrides,
});

describe("Eastern time helpers", () => {
  it("reads the Eastern time of day in winter and summer", () => {
    expect(etMinuteOfDay(est(2027, 1, 15, 22, 30))).toBe(22 * 60 + 30);
    expect(etMinuteOfDay(edt(2027, 7, 15, 7, 59))).toBe(7 * 60 + 59);
  });

  it("treats 10 PM to 8 AM as one window across midnight", () => {
    expect(isInPauseWindow(est(2027, 1, 15, 21, 59), OVERNIGHT)).toBe(false);
    expect(isInPauseWindow(est(2027, 1, 15, 22, 0), OVERNIGHT)).toBe(true);
    expect(isInPauseWindow(est(2027, 1, 16, 0, 0), OVERNIGHT)).toBe(true);
    expect(isInPauseWindow(est(2027, 1, 16, 7, 59), OVERNIGHT)).toBe(true);
    expect(isInPauseWindow(est(2027, 1, 16, 8, 0), OVERNIGHT)).toBe(false);
  });

  it("handles a window that doesn't cross midnight", () => {
    const window = { startMinute: 1 * 60, endMinute: 9 * 60 };
    expect(isInPauseWindow(est(2027, 1, 15, 0, 59), window)).toBe(false);
    expect(isInPauseWindow(est(2027, 1, 15, 1, 0), window)).toBe(true);
    expect(isInPauseWindow(est(2027, 1, 15, 9, 0), window)).toBe(false);
  });

  it("finds the next boundary later the same day or the next day", () => {
    expect(nextEtMinuteAfter(est(2027, 1, 15, 15, 0), 22 * 60)).toBe(
      est(2027, 1, 15, 22, 0),
    );
    expect(nextEtMinuteAfter(est(2027, 1, 15, 23, 0), 8 * 60)).toBe(
      est(2027, 1, 16, 8, 0),
    );
    // Strictly after: sitting on the boundary moves to the next day's.
    expect(nextEtMinuteAfter(est(2027, 1, 15, 22, 0), 22 * 60)).toBe(
      est(2027, 1, 16, 22, 0),
    );
  });

  it("follows the spring-forward night (9 real hours)", () => {
    // DST starts 2 AM Sunday March 14, 2027.
    const start = est(2027, 3, 13, 22, 0);
    const end = nextEtMinuteAfter(start, 8 * 60);
    expect(end).toBe(edt(2027, 3, 14, 8, 0));
    expect(end - start).toBe(9 * HOUR);
  });

  it("moves a boundary inside the spring-forward gap past it", () => {
    // 2:30 AM doesn't exist on March 14, 2027 (local time jumps 2:00 ->
    // 3:00); it moves forward an hour to 3:30, never back before the gap.
    expect(nextEtMinuteAfter(est(2027, 3, 13, 23, 0), 2 * 60 + 30)).toBe(
      edt(2027, 3, 14, 3, 30),
    );
    // A real time right after the change still lands exactly.
    expect(nextEtMinuteAfter(est(2027, 3, 13, 23, 0), 3 * 60)).toBe(
      edt(2027, 3, 14, 3, 0),
    );
  });

  it("follows the fall-back night (11 real hours)", () => {
    // DST ends 2 AM Sunday November 7, 2027.
    const start = edt(2027, 11, 6, 22, 0);
    const end = nextEtMinuteAfter(start, 8 * 60);
    expect(end).toBe(est(2027, 11, 7, 8, 0));
    expect(end - start).toBe(11 * HOUR);
  });
});

describe("settings", () => {
  it("applies the overnight pause only to slow drafts with it switched on", () => {
    expect(effectivePauseWindow(settings())).toEqual(OVERNIGHT);
    expect(effectivePauseWindow(settings({ overnightPause: false }))).toBeNull();
    expect(effectivePauseWindow(settings({ pickSeconds: 90 }))).toBeNull();
    expect(
      effectivePauseWindow(settings({ pickSeconds: 8 * 60 * 60 })),
    ).toEqual(OVERNIGHT);
  });

  it("validates the pick time and pause hours", () => {
    expect(validatePickClockSettings(settings())).toBeNull();
    expect(validatePickClockSettings(settings({ pickSeconds: 5 }))).toMatch(
      /between/,
    );
    expect(
      validatePickClockSettings(settings({ pickSeconds: 25 * 60 * 60 })),
    ).toMatch(/between/);
    expect(validatePickClockSettings(settings({ pickSeconds: 90.5 }))).toMatch(
      /between/,
    );
    expect(
      validatePickClockSettings(settings({ pauseStartMinute: 24 * 60 })),
    ).toMatch(/time of day/);
    expect(
      validatePickClockSettings(
        settings({ pauseStartMinute: 600, pauseEndMinute: 600 }),
      ),
    ).toMatch(/different/);
  });
});

describe("normal clock", () => {
  it("expires when the pick time runs out", () => {
    const now = est(2027, 8, 20, 20, 0);
    const state = startPickClock(now, 90_000, null);
    expect(state).toEqual({
      status: "running",
      runningSince: now,
      endsAt: now + 90_000,
    });
    expect(nextPickClockTransition(state, null)).toBe(now + 90_000);
    expect(settlePickClock(state, now + 89_999, null)).toBe(state);
    expect(settlePickClock(state, now + 90_000, null)).toEqual({
      status: "expired",
      expiredAt: now + 90_000,
    });
  });
});

describe("slow draft with overnight pause", () => {
  it("pauses at 10 PM and resumes where it left off at 8 AM", () => {
    // 12 hours from 3 PM: 7 hours today, 5 hours tomorrow morning.
    const start = est(2027, 1, 15, 15, 0);
    const state = startPickClock(start, 12 * HOUR, OVERNIGHT);
    expect(nextPickClockTransition(state, OVERNIGHT)).toBe(
      est(2027, 1, 15, 22, 0),
    );

    const overnight = settlePickClock(state, est(2027, 1, 15, 22, 0), OVERNIGHT);
    expect(overnight).toEqual({
      status: "paused",
      reason: "overnight",
      remainingMs: 5 * HOUR,
      resumesAt: est(2027, 1, 16, 8, 0),
    });

    const morning = settlePickClock(overnight, est(2027, 1, 16, 8, 0), OVERNIGHT);
    expect(morning).toEqual({
      status: "running",
      runningSince: est(2027, 1, 16, 8, 0),
      endsAt: est(2027, 1, 16, 13, 0),
    });
    expect(
      settlePickClock(morning, est(2027, 1, 16, 13, 0), OVERNIGHT),
    ).toEqual({ status: "expired", expiredAt: est(2027, 1, 16, 13, 0) });
  });

  it("holds the full time when a pick starts inside the window", () => {
    const start = est(2027, 1, 15, 23, 30);
    const state = startPickClock(start, 8 * HOUR, OVERNIGHT);
    expect(state).toEqual({
      status: "paused",
      reason: "overnight",
      remainingMs: 8 * HOUR,
      resumesAt: est(2027, 1, 16, 8, 0),
    });
    // Starting after midnight still resumes the same morning.
    expect(startPickClock(est(2027, 1, 16, 2, 0), 8 * HOUR, OVERNIGHT)).toEqual({
      status: "paused",
      reason: "overnight",
      remainingMs: 8 * HOUR,
      resumesAt: est(2027, 1, 16, 8, 0),
    });
  });

  it("settles a whole night in one step when a job runs late", () => {
    // 24 hours from 8 AM: 14 h, overnight, 10 h -> 6 PM the next day.
    const start = est(2027, 1, 15, 8, 0);
    const state = startPickClock(start, 24 * HOUR, OVERNIGHT);
    expect(settlePickClock(state, est(2027, 1, 20, 0, 0), OVERNIGHT)).toEqual({
      status: "expired",
      expiredAt: est(2027, 1, 16, 18, 0),
    });
  });

  it("counts running out exactly at 10 PM as expired, not paused", () => {
    const start = est(2027, 1, 15, 14, 0);
    const state = startPickClock(start, 8 * HOUR, OVERNIGHT);
    expect(settlePickClock(state, est(2027, 1, 15, 22, 0), OVERNIGHT)).toEqual({
      status: "expired",
      expiredAt: est(2027, 1, 15, 22, 0),
    });
  });

  it("gives back the lost hour across spring forward", () => {
    // 10 hours from 8 PM Saturday: 2 h, overnight (9 real h), 8 h -> 4 PM.
    const start = est(2027, 3, 13, 20, 0);
    const state = startPickClock(start, 10 * HOUR, OVERNIGHT);
    expect(settlePickClock(state, edt(2027, 3, 15, 0, 0), OVERNIGHT)).toEqual({
      status: "expired",
      expiredAt: edt(2027, 3, 14, 16, 0),
    });
  });

  it("keeps the clock stopped through the extra fall-back hour", () => {
    const start = edt(2027, 11, 6, 20, 0);
    const state = startPickClock(start, 10 * HOUR, OVERNIGHT);
    expect(settlePickClock(state, est(2027, 11, 8, 0, 0), OVERNIGHT)).toEqual({
      status: "expired",
      expiredAt: est(2027, 11, 7, 16, 0),
    });
  });

  it("uses commissioner-edited hours", () => {
    const window = { startMinute: 23 * 60 + 30, endMinute: 6 * 60 };
    const start = est(2027, 1, 15, 22, 30);
    const state = startPickClock(start, 9 * HOUR, window);
    expect(state.status).toBe("running");
    // 1 h until 11:30 PM, then 8 h from 6 AM -> 2 PM.
    expect(settlePickClock(state, est(2027, 1, 17, 0, 0), window)).toEqual({
      status: "expired",
      expiredAt: est(2027, 1, 16, 14, 0),
    });
  });
});

describe("commissioner pause and resume", () => {
  it("freezes the remaining time and picks up from it", () => {
    const start = est(2027, 8, 20, 20, 0);
    const running = startPickClock(start, 90_000, null);
    const paused = pausePickClock(running, start + 30_000, null);
    expect(paused).toEqual({
      status: "paused",
      reason: "commissioner",
      remainingMs: 60_000,
    });
    expect(nextPickClockTransition(paused, null)).toBeNull();
    // Time passing while paused changes nothing.
    expect(settlePickClock(paused, start + 10 * MINUTE, null)).toBe(paused);

    const resumed = resumePickClock(paused, start + 10 * MINUTE, null);
    expect(resumed).toEqual({
      status: "running",
      runningSince: start + 10 * MINUTE,
      endsAt: start + 11 * MINUTE,
    });
  });

  it("takes over an overnight pause and resumes into it if still night", () => {
    const start = est(2027, 1, 15, 21, 0);
    const running = startPickClock(start, 8 * HOUR, OVERNIGHT);
    const paused = pausePickClock(running, est(2027, 1, 15, 23, 0), OVERNIGHT);
    expect(paused).toEqual({
      status: "paused",
      reason: "commissioner",
      remainingMs: 7 * HOUR,
    });
    expect(resumePickClock(paused, est(2027, 1, 16, 1, 0), OVERNIGHT)).toEqual({
      status: "paused",
      reason: "overnight",
      remainingMs: 7 * HOUR,
      resumesAt: est(2027, 1, 16, 8, 0),
    });
  });

  it("refuses to pause a clock that ran out or is already paused", () => {
    const start = est(2027, 8, 20, 20, 0);
    const running = startPickClock(start, 90_000, null);
    expect(() => pausePickClock(running, start + 90_000, null)).toThrow(
      /ran out/,
    );
    const paused = pausePickClock(running, start, null);
    expect(() => pausePickClock(paused, start, null)).toThrow(/already paused/);
    expect(() => resumePickClock(running, start, null)).toThrow(/isn't paused/);
  });
});

describe("settings changed mid-pick", () => {
  it("counts used time against the new length", () => {
    const start = est(2027, 1, 15, 9, 0);
    const state = startPickClock(start, 12 * HOUR, null);
    const now = start + 4 * HOUR;
    expect(retimePickClock(state, now, 12 * HOUR, 8 * HOUR, null, null)).toEqual({
      status: "running",
      runningSince: now,
      endsAt: now + 4 * HOUR,
    });
    expect(retimePickClock(state, now, 12 * HOUR, 24 * HOUR, null, null)).toEqual({
      status: "running",
      runningSince: now,
      endsAt: now + 20 * HOUR,
    });
  });

  it("runs out at once when the used time is past the new length", () => {
    const start = est(2027, 1, 15, 9, 0);
    const state = startPickClock(start, 12 * HOUR, null);
    const now = start + 10 * HOUR;
    expect(retimePickClock(state, now, 12 * HOUR, 8 * HOUR, null, null)).toEqual({
      status: "running",
      runningSince: now,
      endsAt: now,
    });
  });

  it("keeps a gap's start time and a commissioner pause", () => {
    const now = est(2027, 1, 15, 9, 0);
    const gapped = startPickClock(now + 5_000, 90_000, null);
    expect(retimePickClock(gapped, now, 90_000, 60_000, null, null)).toEqual({
      status: "running",
      runningSince: now + 5_000,
      endsAt: now + 65_000,
    });
    const paused = { status: "paused", reason: "commissioner", remainingMs: 60_000 } as const;
    expect(retimePickClock(paused, now, 90_000, 120_000, null, null)).toEqual({
      status: "paused",
      reason: "commissioner",
      remainingMs: 90_000,
    });
  });

  it("applies a new pause window from now", () => {
    const start = est(2027, 1, 15, 20, 0);
    const state = startPickClock(start, 8 * HOUR, OVERNIGHT);
    const now = est(2027, 1, 15, 21, 0);
    const earlier = { startMinute: 20 * 60 + 30, endMinute: 8 * 60 };
    expect(
      retimePickClock(state, now, 8 * HOUR, 8 * HOUR, OVERNIGHT, earlier),
    ).toEqual({
      status: "paused",
      reason: "overnight",
      remainingMs: 7 * HOUR,
      resumesAt: est(2027, 1, 16, 8, 0),
    });
  });
});
