// Draft start time helpers (story 490): the draft starts at its set time or
// on its first real pick, whichever comes first.

export function formatDraftStart(startAt: number): string {
  return new Date(startAt).toLocaleString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  });
}

// <input type="datetime-local"> value (local time, minute precision) for an
// epoch ms, and back. Empty or invalid input reads as null.
export function toDateTimeLocalValue(epochMs: number): string {
  const date = new Date(epochMs);
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}`
  );
}

export function fromDateTimeLocalValue(value: string): number | null {
  if (!value) return null;
  const epochMs = new Date(value).getTime();
  return Number.isNaN(epochMs) ? null : epochMs;
}

// "in 3 days", "in 5 hours", "in 12 minutes", "any minute now".
export function formatTimeUntil(startAt: number, now: number): string {
  const ms = startAt - now;
  if (ms <= 60_000) return "any minute now";
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `in ${minutes} minute${minutes === 1 ? "" : "s"}`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `in ${hours} hour${hours === 1 ? "" : "s"}`;
  const days = Math.round(hours / 24);
  return `in ${days} days`;
}
