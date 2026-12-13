// A sync time as "Dec 13, 7:30 PM" in the viewer's own time zone.
export function formatSyncTime(at: number): string {
  return new Date(at).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}
