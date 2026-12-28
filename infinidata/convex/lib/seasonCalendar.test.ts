import { describe, expect, it } from "vitest";
import {
  calendarPhase,
  canStartRun,
  closeCappedToStop,
  easternDateTime,
  eliminatedTeams,
  endOfEasternDay,
  nflWeekEndsAt,
  platformSeasonEndsAt,
  suggestedOpening,
  teamMayBid,
  type PlayoffPicture,
} from "./seasonCalendar";

const HOUR = 60 * 60 * 1000;

describe("calendarPhase / canStartRun", () => {
  const opens = Date.UTC(2026, 8, 11, 13);
  const stops = Date.UTC(2026, 11, 22, 8);

  it("is open with no dates (the old behaviour)", () => {
    expect(calendarPhase({}, opens)).toBe("open");
    expect(canStartRun({}, opens, opens + 1000 * HOUR)).toBe(true);
  });

  it("waits for the opening and ends at the stop", () => {
    const settings = { biddingOpensAt: opens, biddingStopsAt: stops };
    expect(calendarPhase(settings, opens - 1)).toBe("beforeOpen");
    expect(calendarPhase(settings, opens)).toBe("open");
    expect(calendarPhase(settings, stops)).toBe("ended");
    expect(canStartRun(settings, opens - 1, opens + HOUR)).toBe(false);
    expect(canStartRun(settings, stops, stops + HOUR)).toBe(false);
  });

  it("never starts a run that would close after the stop", () => {
    const settings = { biddingStopsAt: stops };
    expect(canStartRun(settings, stops - 10 * HOUR, stops)).toBe(true);
    expect(canStartRun(settings, stops - 10 * HOUR, stops + 1)).toBe(false);
  });

  it("starts nothing while paused, and the stop still wins", () => {
    expect(calendarPhase({ runsPaused: true }, opens)).toBe("paused");
    expect(canStartRun({ runsPaused: true }, opens, opens + HOUR)).toBe(false);
    expect(calendarPhase({ runsPaused: true, biddingStopsAt: stops }, stops)).toBe("ended");
  });
});

describe("closeCappedToStop", () => {
  const stop = Date.UTC(2026, 11, 22, 8);
  it("leaves runs that close in time alone", () => {
    expect(closeCappedToStop({}, stop + HOUR, stop)).toBeNull();
    expect(closeCappedToStop({ biddingStopsAt: stop }, stop, stop - HOUR)).toBeNull();
  });
  it("pulls a later close in to the stop, or to now once the stop passed", () => {
    expect(closeCappedToStop({ biddingStopsAt: stop }, stop + HOUR, stop - HOUR)).toBe(stop);
    expect(closeCappedToStop({ biddingStopsAt: stop }, stop + 5 * HOUR, stop + HOUR)).toBe(
      stop + HOUR,
    );
  });
});

describe("teamMayBid", () => {
  it("lets everyone bid by default, even teams on the list", () => {
    expect(teamMayBid({ eliminatedTeamIds: ["a"] }, "a")).toBe(true);
  });
  it("keeps eliminated teams out when the league says so", () => {
    const settings = { eliminatedTeamsCanBid: false, eliminatedTeamIds: ["a"] };
    expect(teamMayBid(settings, "a")).toBe(false);
    expect(teamMayBid(settings, "b")).toBe(true);
  });
});

describe("dates", () => {
  it("ends NFL week 1 of 2026 at 3 AM ET on Tuesday Sep 15", () => {
    // Labor Day 2026 is Sep 7, so week 1 starts Thursday Sep 10.
    expect(nflWeekEndsAt(2026, 1)).toBe(Date.UTC(2026, 8, 15, 7));
  });
  it("ends week 14 of 2026 on Tuesday Dec 15 (Eastern standard time)", () => {
    expect(nflWeekEndsAt(2026, 14)).toBe(Date.UTC(2026, 11, 15, 8));
  });
  it("reads Eastern dates and times", () => {
    expect(easternDateTime("2027-09-12", 9, 30)).toBe(Date.UTC(2027, 8, 12, 13, 30));
    expect(endOfEasternDay("2026-12-31")).toBe(Date.UTC(2027, 0, 1, 4, 59));
    expect(() => easternDateTime("2027-02-30", 9, 0)).toThrow("isn't a real date");
    expect(() => easternDateTime("9/12/2027", 9, 0)).toThrow("2027-09-12");
    expect(() => easternDateTime("2027-09-12", 24, 0)).toThrow("Hour");
  });
  it("suggests 9 AM ET the day after the draft", () => {
    // Draft Sunday Sep 5 2027, 8 PM ET.
    expect(suggestedOpening(Date.UTC(2027, 8, 6, 0))).toBe(Date.UTC(2027, 8, 6, 13));
  });
});

describe("eliminatedTeams", () => {
  const teams = ["a", "b", "c", "d", "e", "f"];
  const game = (x: string | null, y: string | null, winner: string | null = null) => ({
    entrants: [{ teamId: x }, { teamId: y }],
    winnerTeamId: winner,
  });
  const picture = (
    phase: PlayoffPicture["phase"],
    rounds: ReturnType<typeof game>[][],
  ): PlayoffPicture => ({
    hasPlayoffs: true,
    phase,
    tournaments: [
      { kind: "consolation", rounds: [{ games: [game("e", "f", "e")] }] },
      { kind: "championship", rounds: rounds.map((games) => ({ games })) },
    ],
  });

  it("is nobody during the regular season or without playoffs", () => {
    expect(eliminatedTeams(picture("regular", [[game("a", "b")]]), teams)).toEqual([]);
    expect(
      eliminatedTeams({ hasPlayoffs: false, phase: "playoffs", tournaments: [] }, teams),
    ).toEqual([]);
  });

  it("is the teams outside the bracket and the losers inside it", () => {
    const p = picture("playoffs", [[game("a", "b", "a"), game("c", "d")]]);
    expect(eliminatedTeams(p, teams)).toEqual(["b", "e", "f"]);
  });

  it("is nobody when the bracket has no teams yet", () => {
    expect(eliminatedTeams(picture("playoffs", [[game(null, null)]]), teams)).toEqual([]);
  });
});

describe("platformSeasonEndsAt (story 279's default stop)", () => {
  // The 2026 season's week 17 ends Tuesday Jan 5 2027, 3 AM ET (08:00 UTC),
  // after its Monday Jan 4 game.
  const week17Ends = Date.UTC(2027, 0, 5, 8);

  it("ends with the platform's last week, playoffs included", () => {
    expect(nflWeekEndsAt(2026, 17)).toBe(week17Ends);
    expect(platformSeasonEndsAt(2026, 17, undefined)).toBe(week17Ends);
  });

  it("takes the later of the last week and the day after the last day", () => {
    // Yahoo's last day is that week's Monday: the same end.
    expect(platformSeasonEndsAt(2026, 17, "2027-01-04")).toBe(week17Ends);
    expect(platformSeasonEndsAt(2026, undefined, "2027-01-04")).toBe(week17Ends);
    // A last day after week 17 wins.
    expect(platformSeasonEndsAt(2026, 17, "2027-01-11")).toBe(Date.UTC(2027, 0, 12, 8));
    // A last week after the last day wins.
    expect(platformSeasonEndsAt(2026, 18, "2027-01-04")).toBe(nflWeekEndsAt(2026, 18));
  });

  it("is no stop when the platform didn't say, or said something unreadable", () => {
    expect(platformSeasonEndsAt(2026, undefined, undefined)).toBeUndefined();
    expect(platformSeasonEndsAt(2026, 0, "not a date")).toBeUndefined();
    expect(platformSeasonEndsAt(2026, 25, "2026-02-30")).toBeUndefined();
  });
});
