// The weekly close's day and time, as the Settings form and the setup
// flow (story 88) show them. Times are always Eastern (settings.ts's
// AUCTION_TIME_ZONE); closeHour is 24h.

export const WEEKDAY_OPTIONS = [
  { value: "0", label: "Sunday" },
  { value: "1", label: "Monday" },
  { value: "2", label: "Tuesday" },
  { value: "3", label: "Wednesday" },
  { value: "4", label: "Thursday" },
  { value: "5", label: "Friday" },
  { value: "6", label: "Saturday" },
];

export function weekdayName(weekday: number): string {
  return WEEKDAY_OPTIONS[weekday]?.label ?? "";
}

// 22, 0 -> "10:00 PM"
export function formatCloseTime(hour: number, minute: number): string {
  const hour12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${hour12}:${String(minute).padStart(2, "0")} ${hour >= 12 ? "PM" : "AM"}`;
}

// 1 -> "next night", 2 -> "2 nights later"
export function formatDropDelay(days: number): string {
  return days === 1 ? "next night" : `${days} nights later`;
}
