import { useAction, useMutation } from "convex/react";
import type { GenericId as Id } from "convex/values";
import { api } from "@infinidata/api";

// Story 120: the season calendar fields getAuctionSettings adds when set
// (convex/infinileague/auction/settings.ts). All times are unix ms.
// No biddingStopKind is the default (story 279): bidding stops when the
// league's season ends on the platform, playoffs included, and
// biddingStopsAt follows the platform's end once it's been read. "none"
// means bidding doesn't stop.
export type BiddingStopKind = "regularSeason" | "playoffs" | "date" | "none";

export interface SeasonCalendarFields {
  biddingOpensAt?: number;
  biddingStopsAt?: number;
  biddingStopKind?: BiddingStopKind;
  biddingStopWeek?: number;
  runsPaused?: boolean;
  // Unset means teams out of the playoffs can still bid (the default).
  eliminatedTeamsCanBid?: boolean;
  eliminatedTeamIds?: Id<"seasonTeams">[];
}

export type SeasonCalendarStop =
  | { kind: "platform" }
  | { kind: "none" }
  | { kind: "regularSeason" | "playoffs"; week: number }
  | { kind: "date"; date: string };

export interface UpdateSeasonCalendarArgs {
  seasonId: Id<"seasons">;
  // A date like "2027-09-12" and an Eastern Time hour/minute, or null for
  // "as soon as the auction is on".
  opens: { date: string; hour: number; minute: number } | null;
  stop: SeasonCalendarStop;
  eliminatedTeamsCanBid: boolean;
}

// Mirrors convex/infinileague/auction/calendar.ts's CalendarSuggestions.
export interface CalendarSuggestions {
  source: "yahoo" | "defaults";
  draftAt: number | null;
  suggestedOpensAt: number | null;
  regularSeasonEndWeek: number;
  regularSeasonEndsAt: number;
  lastWeek: number;
  playoffsEndAt: number;
}

// Commissioner only (calendar.ts checks).
export function useUpdateSeasonCalendar(): (args: UpdateSeasonCalendarArgs) => Promise<null> {
  return useMutation(api.infinileague.auction.calendar.updateSeasonCalendar);
}

export function useSetRunsPaused(): (args: {
  seasonId: Id<"seasons">;
  paused: boolean;
}) => Promise<null> {
  return useMutation(api.infinileague.auction.calendar.setRunsPaused);
}

// An action (it reads the platform's settings), so the caller runs it when
// the commissioner opens the calendar form, not on every page load.
export function useCalendarSuggestions(): (args: {
  seasonId: Id<"seasons">;
}) => Promise<CalendarSuggestions> {
  return useAction(api.infinileague.auction.calendar.getCalendarSuggestions);
}
