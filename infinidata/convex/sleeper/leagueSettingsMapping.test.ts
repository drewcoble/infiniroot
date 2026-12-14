import { describe, expect, it } from "vitest";
import { mapSleeperSeasonWaiverFields } from "./leagueSettingsMapping";

describe("mapSleeperSeasonWaiverFields (story 236)", () => {
  it("passes every waiver field Sleeper sends as a number", () => {
    expect(
      mapSleeperSeasonWaiverFields({
        waiver_budget: 200,
        waiver_day_of_week: 3,
        waiver_clear_days: 2,
        daily_waivers: 1,
        daily_waivers_hour: 10,
      }),
    ).toEqual({
      faabBudget: 200,
      waiverDayOfWeek: 3,
      waiverClearDays: 2,
      dailyWaivers: true,
      dailyWaiversHour: 10,
    });
    expect(mapSleeperSeasonWaiverFields({ daily_waivers: 0 })).toEqual({ dailyWaivers: false });
  });

  it("leaves out null, missing and wrong-type values", () => {
    expect(
      mapSleeperSeasonWaiverFields({
        waiver_budget: null,
        waiver_day_of_week: null,
        waiver_clear_days: null,
        daily_waivers: null,
        daily_waivers_hour: null,
      }),
    ).toEqual({});
    expect(mapSleeperSeasonWaiverFields(undefined)).toEqual({});
    // As if the platform sent a string where a number belongs.
    const loose = { waiver_budget: "100", waiver_clear_days: 2 } as unknown as {
      waiver_budget: number;
    };
    expect(mapSleeperSeasonWaiverFields(loose)).toEqual({ waiverClearDays: 2 });
  });
});
