import { describe, expect, it, vi } from "vitest";
import { extractRosterPlayers } from "./league";
import {
  fetchAllWaiverPlayerNodes,
  WAIVER_MAX_PAGES,
  WAIVER_PAGE_SIZE,
  waiverPagePath,
} from "./waivers";
import { fixturePlayers, playersPage } from "./yahoo.fixtures";

describe("waiverPagePath", () => {
  it("asks Yahoo for the waiver status, one page at a time", () => {
    expect(waiverPagePath("461.l.1", 50)).toBe("/league/461.l.1/players;status=W;start=50;count=25");
  });
});

describe("fetchAllWaiverPlayerNodes", () => {
  const all = fixturePlayers(60);
  const page = (start: number) => playersPage(all.slice(start, start + WAIVER_PAGE_SIZE));

  it("pages through every player, not just the first page", async () => {
    const fetchPage = vi.fn(async (start: number) => page(start));
    const nodes = await fetchAllWaiverPlayerNodes(fetchPage);
    expect(nodes).toHaveLength(60);
    expect(fetchPage.mock.calls.map((c) => c[0])).toEqual([0, 25, 50]);
    expect(extractRosterPlayers(nodes)[59]).toMatchObject({ name: "Player Number59", position: "WR" });
  });

  it("reads the whole first post-draft pool (every undrafted player is on waivers)", async () => {
    // Story 120: right after the draft Yahoo lists 1,000+ players on waivers.
    const big = fixturePlayers(1_500);
    const fetchPage = vi.fn(async (start: number) =>
      playersPage(big.slice(start, start + WAIVER_PAGE_SIZE)),
    );
    expect(await fetchAllWaiverPlayerNodes(fetchPage)).toHaveLength(1_500);
    expect(WAIVER_MAX_PAGES * WAIVER_PAGE_SIZE).toBeGreaterThanOrEqual(3_000);
  });

  it("makes one more request when the pool is an exact multiple of the page size", async () => {
    const exact = fixturePlayers(50);
    const fetchPage = vi.fn(async (start: number) =>
      playersPage(exact.slice(start, start + WAIVER_PAGE_SIZE)),
    );
    expect(await fetchAllWaiverPlayerNodes(fetchPage)).toHaveLength(50);
    expect(fetchPage).toHaveBeenCalledTimes(3);
  });

  it("handles an empty waiver list", async () => {
    expect(await fetchAllWaiverPlayerNodes(async () => playersPage([]))).toEqual([]);
  });

  it("stops if Yahoo ignores `start` and repeats page one", async () => {
    const fetchPage = vi.fn(async () => playersPage(fixturePlayers(WAIVER_PAGE_SIZE)));
    expect(await fetchAllWaiverPlayerNodes(fetchPage)).toHaveLength(WAIVER_PAGE_SIZE);
    expect(fetchPage).toHaveBeenCalledTimes(2);
  });

  it("fails rather than returning a truncated list at the page cap", async () => {
    const fetchPage = async (start: number) => playersPage(fixturePlayers(WAIVER_PAGE_SIZE, start));
    await expect(fetchAllWaiverPlayerNodes(fetchPage)).rejects.toThrow(
      new RegExp(`after ${WAIVER_MAX_PAGES} pages`),
    );
  });

  it("propagates a page error so the pool isn't replaced by a partial one", async () => {
    const fetchPage = async (start: number) => {
      if (start > 0) throw new Error("Yahoo API request failed: 500");
      return page(0);
    };
    await expect(fetchAllWaiverPlayerNodes(fetchPage)).rejects.toThrow("500");
  });
});
