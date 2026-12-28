import type { useNavigate } from "@tanstack/react-router";
import type { AlertItem } from "@shared-core/useAlerts";

// Where tapping an alert goes: its season's bids tab (opening the player's
// bid sheet), results tab, or dashboard (the commissioner's run report and
// Yahoo moves live there).
export function openAlertLink(
  navigate: ReturnType<typeof useNavigate>,
  alert: Pick<AlertItem, "seasonId" | "link">,
): void {
  const leagueId = alert.seasonId as string;
  switch (alert.link.tab) {
    case "myBids":
      void navigate({
        to: "/league/$leagueId/myBids",
        params: { leagueId },
        search: alert.link.fpid !== undefined ? { player: alert.link.fpid } : {},
      });
      return;
    case "results":
      void navigate({ to: "/league/$leagueId/results", params: { leagueId } });
      return;
    case "dashboard":
      void navigate({ to: "/league/$leagueId", params: { leagueId } });
      return;
  }
}

// "just now", "5m ago", "3h ago", "2d ago".
export function timeAgo(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}
