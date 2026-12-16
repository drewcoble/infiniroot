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

// How far InfiniFaab got reading the league's settings on its platform
// (story 307). Readings stay empty until the first read, and the scheduled
// syncs only read leagues whose auction is on, so setup reads the platform
// itself when step 2 or the review opens.
// - none: the league has no platform to read.
// - reading: the first read is on its way.
// - notRead: nothing read yet (the read failed, or hasn't started).
// - read: readings on file.
export type PlatformReadState = "none" | "reading" | "notRead" | "read";

export function platformReadState(
  check: { readAt: number | null } | null,
  checking: boolean,
): PlatformReadState {
  if (check === null) return "none";
  if (check.readAt !== null) return "read";
  return checking ? "reading" : "notRead";
}

// Whether a screen that reads the platform counts as reading: a read is on
// its way, the read on open hasn't started or come back yet, or a read went
// through but its readings haven't reached the screen (a Convex action
// comes back before the queries it changed do).
export function platformReadPending(read: {
  inFlight: boolean;
  readOnOpen: boolean;
  openReadDone: boolean;
  readOk: boolean;
  readAt: number | null | undefined;
}): boolean {
  if (read.inFlight) return true;
  if (read.readOnOpen && !read.openReadDone) return true;
  return read.readOk && read.readAt === null;
}

export interface PlatformSettingSummaryInput {
  key: string;
  label: string;
  status: "ok" | "needsChange" | "confirmByHand";
}

export interface ReviewSettingsSummary {
  value: string;
  warning: boolean;
  // fix and edit go back to step 2; check reads the platform again.
  action: "fix" | "edit" | "check";
}

// The review step's line for the platform settings. Until the platform
// has been read, every setting would show as "check by hand", which hides
// a setting that's wrong, so it says it hasn't been read instead.
export function reviewSettingsSummary(
  check: { readAt: number | null; settings: PlatformSettingSummaryInput[] } | null,
  handCheckKeys: readonly string[],
  platform: string,
  checking: boolean,
): ReviewSettingsSummary {
  const readState = platformReadState(check, checking);
  if (check === null || readState === "none") {
    return { value: "Nothing to line up", warning: false, action: "edit" };
  }
  if (readState === "reading") {
    return { value: `Reading your settings on ${platform}…`, warning: false, action: "edit" };
  }
  if (readState === "notRead") {
    return {
      value: `InfiniFaab hasn't read your settings on ${platform} yet`,
      warning: true,
      action: "check",
    };
  }
  const settings = check.settings.filter((s) => s.key !== BUDGET_CHECK_KEY);
  const toChange = settings.filter((s) => s.status === "needsChange");
  if (toChange.length === 1) {
    return {
      value: `${toChange[0]!.label} is still different on ${platform}`,
      warning: true,
      action: "fix",
    };
  }
  if (toChange.length > 1) {
    return {
      value: `${toChange.length} settings are still different on ${platform}`,
      warning: true,
      action: "fix",
    };
  }
  const byHandLeft = settings.filter(
    (s) => s.status === "confirmByHand" && !handCheckKeys.includes(s.key),
  ).length;
  if (byHandLeft > 0) {
    return { value: `${byHandLeft} to check by hand`, warning: false, action: "edit" };
  }
  return { value: "All set", warning: false, action: "edit" };
}

// The Settings page's Setup guide card when nothing needs a change. It
// says everything matches only once the platform has been read.
export function setupGuideStatusText(
  platform: string | null,
  readState: PlatformReadState,
): string {
  if (platform === null || readState === "none") {
    return "Go back through the league's setup any time.";
  }
  switch (readState) {
    case "reading":
      return `Reading your settings on ${platform}…`;
    case "notRead":
      return `InfiniFaab hasn't read your settings on ${platform} yet. Check again reads them now.`;
    case "read":
      return `Every ${platform} setting InfiniFaab can read matches.`;
  }
}
