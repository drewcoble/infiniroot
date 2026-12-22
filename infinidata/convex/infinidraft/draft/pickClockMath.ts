// Pure time math for the snake/linear pick clock (story 458) - no Convex
// imports, so every rule here is unit-testable on its own and the Convex
// side (pickClock.ts) only stores state and schedules the next transition.
//
// The clock is a small state machine. While a team is on the clock it is
// either running toward `endsAt`, paused (overnight or by the commissioner)
// holding `remainingMs`, or expired. Overnight pause is materialized as real
// state changes at the window's edges (one scheduled job per edge) rather
// than recomputed on every read, so clients only ever need `endsAt` minus
// the server's current time: no time-zone or DST math in the browser.

export const PICK_CLOCK_TIME_ZONE = "America/New_York";

// Drew's definition of a slow draft: "8+ hours, up to 24 hours". The
// overnight pause only applies at or above this length.
export const SLOW_DRAFT_MIN_SECONDS = 8 * 60 * 60;
export const PICK_CLOCK_MAX_SECONDS = 24 * 60 * 60;
export const PICK_CLOCK_MIN_SECONDS = 10;

// 10 PM to 8 AM Eastern, as minutes after local midnight.
export const DEFAULT_PAUSE_START_MINUTE = 22 * 60;
export const DEFAULT_PAUSE_END_MINUTE = 8 * 60;
export const DEFAULT_PICK_SECONDS = 90;

// After each pick, the next team's clock waits this long before it starts
// (Drew: time for the TV board's "just drafted" flash). Not shown anywhere:
// the clock just holds at the full pick time until it starts, and no pick
// can be made during the gap.
export const PICK_GAP_MS = 5000;

const MINUTES_PER_DAY = 24 * 60;

export interface PickClockSettings {
  enabled: boolean;
  pickSeconds: number;
  overnightPause: boolean;
  pauseStartMinute: number;
  pauseEndMinute: number;
}

export interface PauseWindow {
  startMinute: number;
  endMinute: number;
}

export type PickClockState =
  | { status: "running"; runningSince: number; endsAt: number }
  | {
      status: "paused";
      reason: "overnight";
      remainingMs: number;
      resumesAt: number;
    }
  | { status: "paused"; reason: "commissioner"; remainingMs: number }
  | { status: "expired"; expiredAt: number };

export function isSlowDraft(pickSeconds: number): boolean {
  return pickSeconds >= SLOW_DRAFT_MIN_SECONDS;
}

// The window that actually applies: only when the pause is switched on AND
// the clock is long enough to be a slow draft. A short clock keeps whatever
// pause settings were saved (so switching back to a slow clock restores
// them) but ignores them.
export function effectivePauseWindow(
  settings: PickClockSettings,
): PauseWindow | null {
  if (!settings.overnightPause || !isSlowDraft(settings.pickSeconds)) {
    return null;
  }
  if (settings.pauseStartMinute === settings.pauseEndMinute) return null;
  return {
    startMinute: settings.pauseStartMinute,
    endMinute: settings.pauseEndMinute,
  };
}

// Returns an error message, or null when the settings are valid.
export function validatePickClockSettings(
  settings: PickClockSettings,
): string | null {
  const { pickSeconds, pauseStartMinute, pauseEndMinute } = settings;
  if (
    !Number.isInteger(pickSeconds) ||
    pickSeconds < PICK_CLOCK_MIN_SECONDS ||
    pickSeconds > PICK_CLOCK_MAX_SECONDS
  ) {
    return `Pick time must be between ${PICK_CLOCK_MIN_SECONDS} seconds and 24 hours.`;
  }
  for (const minute of [pauseStartMinute, pauseEndMinute]) {
    if (!Number.isInteger(minute) || minute < 0 || minute >= MINUTES_PER_DAY) {
      return "Pause times must be a time of day.";
    }
  }
  if (settings.overnightPause && pauseStartMinute === pauseEndMinute) {
    return "The overnight pause needs different start and end times.";
  }
  return null;
}

// --- Eastern time helpers -------------------------------------------------

// Built once: constructing an Intl.DateTimeFormat is the expensive part.
const etFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: PICK_CLOCK_TIME_ZONE,
  hourCycle: "h23",
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "numeric",
  second: "numeric",
});

interface WallClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function etWallClock(ms: number): WallClock {
  const out: WallClock = {
    year: 0,
    month: 0,
    day: 0,
    hour: 0,
    minute: 0,
    second: 0,
  };
  for (const part of etFormatter.formatToParts(new Date(ms))) {
    if (part.type in out) {
      out[part.type as keyof WallClock] = Number(part.value);
    }
  }
  // Some engines print midnight as hour 24 even with h23.
  if (out.hour === 24) out.hour = 0;
  return out;
}

// Eastern wall-clock time minus UTC at `ms`, in ms (-5h or -4h).
function etOffsetMs(ms: number): number {
  const wall = etWallClock(ms);
  const wallAsUtc = Date.UTC(
    wall.year,
    wall.month - 1,
    wall.day,
    wall.hour,
    wall.minute,
    wall.second,
  );
  return wallAsUtc - Math.floor(ms / 1000) * 1000;
}

export function etMinuteOfDay(ms: number): number {
  const wall = etWallClock(ms);
  return wall.hour * 60 + wall.minute;
}

// The UTC instant of an Eastern wall-clock time. `day` may overflow the
// month (Date.UTC normalizes it). Near a DST change the offset at the
// guess can be the wrong one, so both candidate offsets are tried and the
// one that really reads as that wall time wins. A time that doesn't exist
// (inside the spring-forward gap, 2:00-2:59 AM) moves forward an hour
// (2:30 becomes 3:30 EDT), the usual handling of a skipped time, so it
// never lands before the gap.
function etWallToUtc(
  year: number,
  month: number,
  day: number,
  minuteOfDay: number,
): number {
  const wallAsUtc = Date.UTC(year, month - 1, day, 0, minuteOfDay);
  const firstOffset = etOffsetMs(wallAsUtc);
  const first = wallAsUtc - firstOffset;
  const second = wallAsUtc - etOffsetMs(first);
  for (const candidate of [first, second]) {
    if (etOffsetMs(candidate) + candidate === wallAsUtc) return candidate;
  }
  return Math.max(first, second);
}

// The first instant strictly after `ms` whose Eastern time of day is
// `minuteOfDay`. Handles windows that cross midnight and DST changes,
// since it builds the candidate from the Eastern calendar date itself.
export function nextEtMinuteAfter(ms: number, minuteOfDay: number): number {
  const wall = etWallClock(ms);
  for (let dayOffset = 0; dayOffset <= 2; dayOffset++) {
    const candidate = etWallToUtc(
      wall.year,
      wall.month,
      wall.day + dayOffset,
      minuteOfDay,
    );
    if (candidate > ms) return candidate;
  }
  throw new Error("Could not find the next pause boundary.");
}

export function isInPauseWindow(ms: number, window: PauseWindow): boolean {
  const minute = etMinuteOfDay(ms);
  const { startMinute, endMinute } = window;
  if (startMinute === endMinute) return false;
  return startMinute < endMinute
    ? minute >= startMinute && minute < endMinute
    : minute >= startMinute || minute < endMinute;
}

// --- State machine --------------------------------------------------------

// A team comes on the clock with `durationMs` to pick, counting from
// `startAt` (now, or a few seconds from now after a pick - see
// PICK_GAP_MS). Starting inside the overnight window holds the full time
// until the window ends.
export function startPickClock(
  startAt: number,
  durationMs: number,
  window: PauseWindow | null,
): PickClockState {
  if (window && isInPauseWindow(startAt, window)) {
    return {
      status: "paused",
      reason: "overnight",
      remainingMs: durationMs,
      resumesAt: nextEtMinuteAfter(startAt, window.endMinute),
    };
  }
  return {
    status: "running",
    runningSince: startAt,
    endsAt: startAt + durationMs,
  };
}

// True while a running clock is still in the gap after a pick: it hasn't
// started counting yet, and the next pick isn't open.
export function isInPickGap(state: PickClockState, now: number): boolean {
  return state.status === "running" && state.runningSince > now;
}

// Time left at `now` on a running clock; the gap before it starts doesn't
// count, so this never exceeds the pick time.
export function runningRemainingMs(
  state: Extract<PickClockState, { status: "running" }>,
  now: number,
): number {
  return Math.max(
    Math.min(state.endsAt - now, state.endsAt - state.runningSince),
    0,
  );
}

// When the server next has to act on this clock (expire it, pause it for
// the night, or resume it in the morning), or null when nothing is due.
export function nextPickClockTransition(
  state: PickClockState,
  window: PauseWindow | null,
): number | null {
  if (state.status === "running") {
    if (!window) return state.endsAt;
    return Math.min(
      state.endsAt,
      nextEtMinuteAfter(state.runningSince, window.startMinute),
    );
  }
  if (state.status === "paused" && state.reason === "overnight") {
    return state.resumesAt;
  }
  return null;
}

// Plays every transition due at or before `now`, so a job that ran late (or
// a whole night that passed while nothing ran) still lands on the right
// state. Running out exactly at the start of the window counts as expiry.
export function settlePickClock(
  state: PickClockState,
  now: number,
  window: PauseWindow | null,
): PickClockState {
  let current = state;
  // A 24h clock crosses at most a few windows; the cap only guards against
  // a bad window producing a loop.
  for (let step = 0; step < 1000; step++) {
    if (current.status === "running") {
      const transition = nextPickClockTransition(current, window)!;
      if (transition > now) return current;
      if (current.endsAt <= transition || !window) {
        return { status: "expired", expiredAt: current.endsAt };
      }
      current = {
        status: "paused",
        reason: "overnight",
        remainingMs: current.endsAt - transition,
        resumesAt: nextEtMinuteAfter(transition, window.endMinute),
      };
      continue;
    }
    if (current.status === "paused" && current.reason === "overnight") {
      if (current.resumesAt > now) return current;
      current = {
        status: "running",
        runningSince: current.resumesAt,
        endsAt: current.resumesAt + current.remainingMs,
      };
      continue;
    }
    return current;
  }
  throw new Error("Pick clock did not settle.");
}

export function pausePickClock(
  state: PickClockState,
  now: number,
  window: PauseWindow | null,
): PickClockState {
  const settled = settlePickClock(state, now, window);
  if (settled.status === "expired") {
    throw new Error("Time already ran out on this pick.");
  }
  if (settled.status === "running") {
    return {
      status: "paused",
      reason: "commissioner",
      remainingMs: runningRemainingMs(settled, now),
    };
  }
  if (settled.reason === "commissioner") {
    throw new Error("The clock is already paused.");
  }
  return {
    status: "paused",
    reason: "commissioner",
    remainingMs: settled.remainingMs,
  };
}

// Resuming inside the overnight window goes straight to the overnight
// pause, so a commissioner resume at midnight doesn't run the clock.
export function resumePickClock(
  state: PickClockState,
  now: number,
  window: PauseWindow | null,
): PickClockState {
  if (state.status !== "paused" || state.reason !== "commissioner") {
    throw new Error("The clock isn't paused.");
  }
  return startPickClock(now, state.remainingMs, window);
}

// The commissioner changed the clock settings while a team is on the
// clock. Time already used on this pick counts against the new length (a
// 12-hour pick with 4 hours used has 4 hours left at 8 hours, 20 at 24),
// and the new pause window applies from now. A pick whose used time is
// already past the new length runs out right away (the server expires it
// on its next job, at `now`). A clock that already ran out stays expired,
// and a commissioner pause stays paused.
export function retimePickClock(
  state: PickClockState,
  now: number,
  oldPickMs: number,
  newPickMs: number,
  oldWindow: PauseWindow | null,
  newWindow: PauseWindow | null,
): PickClockState {
  const settled = settlePickClock(state, now, oldWindow);
  if (settled.status === "expired") return settled;
  if (settled.status === "running" && settled.runningSince > now) {
    // Still in the gap after a pick: start on time with the new length.
    return startPickClock(settled.runningSince, newPickMs, newWindow);
  }
  const remaining =
    settled.status === "running"
      ? runningRemainingMs(settled, now)
      : settled.remainingMs;
  const used = Math.max(oldPickMs - remaining, 0);
  const newRemaining = Math.max(newPickMs - used, 0);
  if (settled.status === "paused" && settled.reason === "commissioner") {
    return { status: "paused", reason: "commissioner", remainingMs: newRemaining };
  }
  if (newRemaining === 0) {
    return { status: "running", runningSince: now, endsAt: now };
  }
  return startPickClock(now, newRemaining, newWindow);
}
