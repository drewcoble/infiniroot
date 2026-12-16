import { test } from "node:test";
import assert from "node:assert/strict";
import { sortLeagueFaab } from "./leagueFaab.ts";

const row = (
  teamName: string,
  faabRemaining: number,
  faabSpent: number,
  activeWinningBids: number,
  waiverPosition: number | null,
) => ({ teamName, faabRemaining, faabSpent, activeWinningBids, waiverPosition });

const rows = [row("Cobras", 80, 20, 1, 3), row("Aces", 80, 20, 0, null), row("Bears", 95, 5, 2, 1)];
const names = (list: { teamName: string }[]) => list.map((r) => r.teamName);

test("sorts by FAAB left, ties by team name", () => {
  assert.deepEqual(names(sortLeagueFaab(rows, "remaining", "desc")), ["Bears", "Aces", "Cobras"]);
  assert.deepEqual(names(sortLeagueFaab(rows, "remaining", "asc")), ["Aces", "Cobras", "Bears"]);
});

test("sorts by winning count and team name", () => {
  assert.deepEqual(names(sortLeagueFaab(rows, "winning", "desc")), ["Bears", "Cobras", "Aces"]);
  assert.deepEqual(names(sortLeagueFaab(rows, "team", "asc")), ["Aces", "Bears", "Cobras"]);
});

test("teams with no waiver spot sort last both ways", () => {
  assert.deepEqual(names(sortLeagueFaab(rows, "waiver", "asc")), ["Bears", "Cobras", "Aces"]);
  assert.deepEqual(names(sortLeagueFaab(rows, "waiver", "desc")), ["Cobras", "Bears", "Aces"]);
});

test("does not change the list it was given", () => {
  const before = names(rows);
  sortLeagueFaab(rows, "team", "desc");
  assert.deepEqual(names(rows), before);
});
