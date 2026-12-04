import { useSyncExternalStore } from "react";

// Public leagues this browser has opened (convex/infiniyoffs/leagues.ts's
// getPublicSeasons), as season ids - kept on the device so they show on
// the dashboard and in the switcher signed in or not. infiniyoffs only.
const KEY = "yoffs:watchedLeagues";
const listeners = new Set<() => void>();

function read(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

let ids = read();

function write(next: string[]) {
  ids = next;
  localStorage.setItem(KEY, JSON.stringify(next));
  for (const listener of listeners) listener();
}

// Another tab's changes.
window.addEventListener("storage", (event) => {
  if (event.key !== KEY) return;
  ids = read();
  for (const listener of listeners) listener();
});

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useWatchedLeagueIds(): string[] {
  return useSyncExternalStore(subscribe, () => ids);
}

export function watchLeague(seasonId: string) {
  if (!ids.includes(seasonId)) write([...ids, seasonId]);
}

export function unwatchLeague(seasonId: string) {
  if (ids.includes(seasonId)) write(ids.filter((id) => id !== seasonId));
}
