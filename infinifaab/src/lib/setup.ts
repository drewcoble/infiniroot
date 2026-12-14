import type { TeamInviteRow } from "@shared-core/useTeamInvites";

// The commissioner setup flow (story 88): its steps, in order. Step 1,
// connecting the league, is done before setup opens (Add League), so the
// flow itself runs 2 to 6; "done" is the page after the auction goes on.

export const SETUP_STEP_COUNT = 6;
export const SETUP_DONE = 7;

export type SetupStepNumber = 2 | 3 | 4 | 5 | 6;

export function setupStepTitle(step: number, platform: string): string {
  switch (step) {
    case 1:
      return "Connect league";
    case 2:
      return `${platform} settings`;
    case 3:
      return "Schedule and bid rules";
    case 4:
      return "FAAB budget";
    case 5:
      return "Invite managers";
    case 6:
      return "Review and turn on";
    default:
      return "";
  }
}

// The text the commissioner posts for the league, so managers know claims
// happen on InfiniFaab now. `site` is this app's own address (for example
// bid.infinifantasy.com), read from the page so dev and prod each name
// their own.
export function leagueRuleText(platform: string, site: string): string {
  return (
    `Waiver claims happen on InfiniFaab now, not ${platform}. Bid on players on waivers at ` +
    `${site}, and I'll add the winners on ${platform}. Please don't put in waiver claims on ` +
    `${platform}; any that go through get reversed. Free agents are still yours to add on ` +
    `${platform} any time.`
  );
}

// The settings check's key for the league rule (convex/lib/
// waiverSettingsCheck.ts's NO_CLAIMS_RULE).
export const LEAGUE_RULE_KEY = "leagueRule";

// The FAAB budget has its own step (4), so the platform settings step
// leaves it out.
export const BUDGET_CHECK_KEY = "faabBudget";

// "Dec 14"
export function formatShortDate(at: number): string {
  return new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

// "9:41 PM"
export function formatClock(at: number): string {
  return new Date(at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}

// When bidding stops for the season (story 120's calendar; no kind is
// story 279's default), as setup's schedule and review steps show it.
export function biddingStopText(calendar: {
  biddingStopKind?: "regularSeason" | "playoffs" | "date" | "none";
  biddingStopWeek?: number;
  biddingStopsAt?: number;
}): string {
  switch (calendar.biddingStopKind) {
    case undefined:
      return "When the league's season ends, playoffs included";
    case "regularSeason":
      return calendar.biddingStopWeek !== undefined
        ? `End of the regular season (week ${calendar.biddingStopWeek})`
        : "End of the regular season";
    case "playoffs":
      return calendar.biddingStopWeek !== undefined
        ? `End of the playoffs (week ${calendar.biddingStopWeek})`
        : "End of the playoffs";
    case "date":
      return calendar.biddingStopsAt !== undefined
        ? `On ${new Date(calendar.biddingStopsAt).toLocaleDateString("en-US", {
            timeZone: "America/New_York",
            month: "short",
            day: "numeric",
          })}`
        : "On a date you chose";
    case "none":
      return "Doesn't stop";
  }
  return "";
}

// A team counts as joined once someone redeemed its link, and the
// commissioner's own team counts from the start.
export function inviteJoined(row: TeamInviteRow): boolean {
  return row.isSelf || row.members.length > 0;
}
