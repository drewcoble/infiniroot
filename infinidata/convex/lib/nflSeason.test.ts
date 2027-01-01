import { describe, expect, it } from "vitest";
import { nflSeasonYear } from "./nflSeason";
import { nflSeasonYear as appNflSeasonYear } from "../../../shared/nflSeason";

describe.each([
  ["convex", nflSeasonYear],
  ["apps", appNflSeasonYear],
])("nflSeasonYear (%s)", (_name, seasonYear) => {
  it.each([
    ["kickoff", "2026-09-10T00:20:00Z", "2026"],
    ["New Year's Eve", "2026-12-31T23:00:00-05:00", "2026"],
    ["New Year's Day", "2027-01-01T11:00:00-05:00", "2026"],
    ["Super Bowl Sunday", "2027-02-14T18:30:00-05:00", "2026"],
    ["the last minute of February", "2027-02-28T23:59:00-05:00", "2026"],
    ["March 1", "2027-03-01T00:00:00-05:00", "2027"],
    ["a leap day", "2028-02-29T12:00:00-05:00", "2027"],
    ["draft season", "2027-08-20T12:00:00-04:00", "2027"],
  ])("on %s", (_label, date, expected) => {
    expect(seasonYear(Date.parse(date))).toBe(expected);
  });
});
