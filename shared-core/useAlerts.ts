import { useConvexAuth, useMutation, useQuery } from "convex/react";
import type { GenericId as Id } from "convex/values";
import { api } from "@infinidata/api";

// Mirrors convex/lib/alertKinds.ts (story 106). Team kinds go to a team's
// managers; commissioner kinds to the league's commissioner only.
export const TEAM_ALERT_KINDS = ["outbid", "invalidBid", "closingSoon", "results"] as const;
export const COMMISSIONER_ALERT_KINDS = ["runReport", "movesNotDone", "waiverExtension"] as const;
export type AlertKind =
  | (typeof TEAM_ALERT_KINDS)[number]
  | (typeof COMMISSIONER_ALERT_KINDS)[number];

// Where tapping an alert goes, inside its season's league.
export interface AlertLink {
  tab: "myBids" | "results" | "dashboard";
  fpid?: number;
}

// Mirrors convex/infinileague/auction/alerts.ts's AlertItem.
export interface AlertItem {
  _id: Id<"faAlerts">;
  seasonId: Id<"seasons">;
  kind: AlertKind;
  title: string;
  body: string;
  urgent: boolean;
  link: AlertLink;
  createdAt: number;
  read: boolean;
}

export interface AlertListItem extends AlertItem {
  leagueName: string | null;
}

export interface AlertSummary {
  unreadCount: number;
  // At least unreadCount unread - the count is capped.
  more: boolean;
  // Newest unread urgent alerts, for the banner.
  urgent: AlertItem[];
}

export interface AlertPrefs {
  off: AlertKind[];
  isCommissioner: boolean;
}

// The header's unread count and the banner's urgent alerts. Null when
// signed out, undefined while loading.
export function useAlertSummary(): AlertSummary | null | undefined {
  const { isAuthenticated } = useConvexAuth();
  return useQuery(
    api.infinileague.auction.alerts.getMyAlertSummary,
    isAuthenticated ? {} : "skip",
  );
}

// The bell's list - pass enabled false to skip it while the list is closed.
export function useAlertList(enabled: boolean): AlertListItem[] | undefined {
  const { isAuthenticated } = useConvexAuth();
  return useQuery(
    api.infinileague.auction.alerts.listMyAlerts,
    isAuthenticated && enabled ? {} : "skip",
  );
}

export function useAlertPrefs(enabled: boolean): AlertPrefs | null | undefined {
  const { isAuthenticated } = useConvexAuth();
  return useQuery(
    api.infinileague.auction.alerts.getMyAlertPrefs,
    isAuthenticated && enabled ? {} : "skip",
  );
}

export function useMarkAlertRead(): (args: { alertId: Id<"faAlerts"> }) => Promise<null> {
  return useMutation(api.infinileague.auction.alerts.markAlertRead);
}

// Marks a batch read; returns { more } while unread alerts are left.
export function useMarkAllAlertsRead(): () => Promise<{ more: boolean }> {
  const markAll = useMutation(api.infinileague.auction.alerts.markAllAlertsRead);
  return () => markAll({});
}

export function useSetAlertPref(): (args: { kind: AlertKind; on: boolean }) => Promise<null> {
  return useMutation(api.infinileague.auction.alerts.setAlertPref);
}
