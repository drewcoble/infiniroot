import { useQuery } from "convex/react";
import { api } from "@infinidata/api";
import { useWatchedLeagueIds } from "../lib/watchedLeagues";
import { useMySeasons, type YoffsSeason } from "./useMySeasons";

// This browser's watched leagues that are still public, minus any the
// user is in - the dashboard's and switcher's watched rows.
export function useWatchedSeasons(): YoffsSeason[] | undefined {
  const ids = useWatchedLeagueIds();
  const mine = useMySeasons();
  const watched = useQuery(api.infiniyoffs.leagues.getPublicSeasons, { seasonIds: ids });
  if (watched === undefined) return undefined;
  const mineIds = new Set((mine ?? []).filter((s) => s.inYoffs).map((s) => s._id));
  return watched.filter((season) => !mineIds.has(season._id));
}
