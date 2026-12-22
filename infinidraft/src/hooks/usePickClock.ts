import { useEffect, useState } from "react";
import { useMutation } from "convex/react";
import { api } from "@infinidata/api";
import type { FunctionReturnType } from "convex/server";

// The live clock as the server returns it (convex/infinidraft/draft/
// pickClock.ts's getPickClock().live / getPickClockPublic).
export type LivePickClock = NonNullable<
  FunctionReturnType<typeof api.infinidraft.draft.pickClock.getPickClockPublic>
>;

export type PickClockView = (
  // waitingToStart: inside the few seconds after a pick before this clock
  // starts - not shown, but the next pick isn't open yet.
  | { kind: "running"; remainingMs: number; urgent: boolean; waitingToStart: boolean }
  | { kind: "overnight"; remainingMs: number; resumesAt: number }
  | { kind: "paused"; remainingMs: number }
  | { kind: "expired" }
) & {
  // The team on the clock is on autopick (story 459): a short turn that
  // ends in an autopick, not a countdown to worry about.
  autopick: boolean;
};

// Server time minus device time, measured once per page load and shared by
// every clock on the page, so a phone whose clock is a minute off still
// shows the same countdown as the TV board.
let cachedOffsetMs: number | null = null;
let pendingOffset: Promise<number> | null = null;

function useServerTimeOffset(enabled: boolean): number {
  const getServerTime = useMutation(
    api.infinidraft.draft.pickClock.getServerTime,
  );
  const [offsetMs, setOffsetMs] = useState(() => cachedOffsetMs ?? 0);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    pendingOffset ??= (async () => {
      const sentAt = Date.now();
      const serverNow = await getServerTime({});
      const receivedAt = Date.now();
      // Assume the server read its clock halfway through the round trip.
      return serverNow - (sentAt + receivedAt) / 2;
    })();
    pendingOffset.then(
      (offset) => {
        cachedOffsetMs = offset;
        if (!cancelled) setOffsetMs(offset);
      },
      () => {
        // Fall back to the device clock; try again next mount.
        pendingOffset = null;
      },
    );
    return () => {
      cancelled = true;
    };
  }, [enabled, getServerTime]);
  return offsetMs;
}

// Ticks once a second while a clock is counting down. Nothing is written
// anywhere per second: the countdown is endsAt minus server time.
function useServerNow(ticking: boolean, offsetMs: number): number {
  const [deviceNow, setDeviceNow] = useState(() => Date.now());
  useEffect(() => {
    if (!ticking) return;
    // Read the time right away too: while stopped (paused overnight, say)
    // the stored reading goes stale, and the first frame after resuming
    // would otherwise count from it.
    const tick = () => setDeviceNow(Date.now());
    const first = window.setTimeout(tick, 0);
    const id = window.setInterval(tick, 1000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(id);
    };
  }, [ticking]);
  return deviceNow + offsetMs;
}

// Last 10 seconds of a normal clock, or the last hour of a slow draft.
function urgentThresholdMs(clock: LivePickClock): number {
  return clock.isSlowDraft ? 60 * 60 * 1000 : 10 * 1000;
}

export function usePickClockView(
  clock: LivePickClock | null | undefined,
): PickClockView | null {
  const offsetMs = useServerTimeOffset(Boolean(clock));
  const now = useServerNow(clock?.state.status === "running", offsetMs);
  if (!clock) return null;
  const { state } = clock;
  const autopick = clock.autopick;
  // Once the server says time's up, the autopick runs right after; if
  // it's still expired, the autopick couldn't pick and the host has to.
  if (state.status === "expired") return { kind: "expired", autopick: false };
  if (state.status === "paused") {
    return state.reason === "overnight"
      ? {
          kind: "overnight",
          remainingMs: state.remainingMs,
          resumesAt: state.resumesAt,
          autopick,
        }
      : { kind: "paused", remainingMs: state.remainingMs, autopick };
  }
  // During the few seconds after a pick (runningSince still ahead) this
  // holds at the full pick time, so the gap itself never shows.
  const remainingMs = Math.min(state.endsAt - now, state.endsAt - state.runningSince);
  // The server marks it expired a moment later; show it as up already.
  if (remainingMs <= 0) return { kind: "expired", autopick };
  return {
    kind: "running",
    remainingMs,
    // A short autopick turn isn't a deadline anyone has to beat.
    urgent: !autopick && remainingMs <= urgentThresholdMs(clock),
    waitingToStart: now < state.runningSince,
    autopick,
  };
}

// False only in the few seconds after a pick before the next clock starts,
// when the server refuses picks (pickClock.ts's assertPickOpen).
export function isPickOpen(view: PickClockView | null): boolean {
  return !(view?.kind === "running" && view.waitingToStart);
}

// "1:30" under an hour, "7h 05m" from an hour up (slow drafts). Rounds up
// so the clock reads 0:01 until time is really gone.
export function formatPickClock(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}h ${String(minutes).padStart(2, "0")}m`;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

// "8:00 AM ET" - pause hours are always Eastern (see pickClockMath.ts).
export function formatEasternTime(ms: number): string {
  const time = new Date(ms).toLocaleTimeString("en-US", {
    timeZone: "America/New_York",
    hour: "numeric",
    minute: "2-digit",
  });
  return `${time} ET`;
}

export function pickClockStatusText(view: PickClockView): string {
  switch (view.kind) {
    case "running":
      return view.autopick ? "Autopicking" : "Time left";
    case "overnight":
      return `Paused overnight until ${formatEasternTime(view.resumesAt)}`;
    case "paused":
      return "Clock paused";
    case "expired":
      // autopick is only set here in the moment before the server ends an
      // autopick turn. A clock the server marked expired reads "Time's up"
      // (if autopick couldn't pick, it's the host's pick).
      return view.autopick ? "Autopicking" : "Time's up";
  }
}
