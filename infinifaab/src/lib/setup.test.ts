import { test } from "node:test";
import assert from "node:assert/strict";
import {
  platformReadPending,
  platformReadState,
  reviewSettingsSummary,
  setupGuideStatusText,
  type PlatformSettingSummaryInput,
} from "./setup.ts";

const setting = (
  key: string,
  status: PlatformSettingSummaryInput["status"],
  label = key,
): PlatformSettingSummaryInput => ({ key, label, status });

// A league just connected (story 307): nothing read yet, so every setting
// comes back as "check by hand".
const unread = {
  readAt: null,
  settings: [
    setting("usesFaab", "confirmByHand"),
    setting("waiverRule", "confirmByHand"),
    setting("waiverDays", "confirmByHand"),
    setting("faabBudget", "confirmByHand"),
    setting("leagueRule", "confirmByHand"),
  ],
};

test("read state: no platform, first read on its way, not read, read", () => {
  assert.equal(platformReadState(null, false), "none");
  assert.equal(platformReadState(null, true), "none");
  assert.equal(platformReadState({ readAt: null }, true), "reading");
  assert.equal(platformReadState({ readAt: null }, false), "notRead");
  assert.equal(platformReadState({ readAt: 1 }, false), "read");
  // A re-read of a league already read keeps its readings on screen.
  assert.equal(platformReadState({ readAt: 1 }, true), "read");
});

test("review doesn't call unread settings 'to check by hand'", () => {
  assert.deepEqual(reviewSettingsSummary(unread, [], "Yahoo", true), {
    value: "Reading your settings on Yahoo…",
    warning: false,
    action: "edit",
  });
  assert.deepEqual(reviewSettingsSummary(unread, [], "Yahoo", false), {
    value: "InfiniFaab hasn't read your settings on Yahoo yet",
    warning: true,
    action: "check",
  });
});

test("review warns about settings still different once read", () => {
  const read = {
    readAt: 1,
    settings: [
      setting("usesFaab", "needsChange", "Determine Waiver Priority By"),
      setting("waiverDays", "ok"),
      setting("leagueRule", "confirmByHand"),
    ],
  };
  assert.deepEqual(reviewSettingsSummary(read, [], "Yahoo", false), {
    value: "Determine Waiver Priority By is still different on Yahoo",
    warning: true,
    action: "fix",
  });
  const two = {
    ...read,
    settings: [...read.settings, setting("waiverRule", "needsChange")],
  };
  assert.deepEqual(reviewSettingsSummary(two, [], "Yahoo", false), {
    value: "2 settings are still different on Yahoo",
    warning: true,
    action: "fix",
  });
  // A re-read under way keeps showing what was read.
  assert.equal(reviewSettingsSummary(two, [], "Yahoo", true).action, "fix");
});

test("review counts hand checks left, leaving out the budget", () => {
  const read = {
    readAt: 1,
    settings: [
      setting("usesFaab", "ok"),
      setting("faabBudget", "confirmByHand"),
      setting("lockTeams", "confirmByHand"),
      setting("leagueRule", "confirmByHand"),
    ],
  };
  assert.equal(reviewSettingsSummary(read, [], "Yahoo", false).value, "2 to check by hand");
  assert.equal(
    reviewSettingsSummary(read, ["lockTeams"], "Yahoo", false).value,
    "1 to check by hand",
  );
  assert.deepEqual(reviewSettingsSummary(read, ["lockTeams", "leagueRule"], "Yahoo", false), {
    value: "All set",
    warning: false,
    action: "edit",
  });
});

test("review with no platform has nothing to line up", () => {
  assert.equal(reviewSettingsSummary(null, [], "Yahoo", false).value, "Nothing to line up");
});

test("Settings card claims a match only after a read", () => {
  assert.equal(
    setupGuideStatusText("Yahoo", "read"),
    "Every Yahoo setting InfiniFaab can read matches.",
  );
  assert.equal(setupGuideStatusText("Yahoo", "reading"), "Reading your settings on Yahoo…");
  assert.match(setupGuideStatusText("Yahoo", "notRead"), /hasn't read your settings on Yahoo yet/);
  assert.equal(setupGuideStatusText(null, "none"), "Go back through the league's setup any time.");
});

test("a first read counts as on its way until its readings show up", () => {
  const base = { inFlight: false, readOnOpen: true, openReadDone: true, readOk: false };
  // Before the effect starts the read on open.
  assert.equal(platformReadPending({ ...base, openReadDone: false, readAt: null }), true);
  assert.equal(platformReadPending({ ...base, inFlight: true, readAt: null }), true);
  // The action came back, the check query hasn't caught up yet.
  assert.equal(platformReadPending({ ...base, readOk: true, readAt: null }), true);
  assert.equal(platformReadPending({ ...base, readOk: true, readAt: 5 }), false);
  // A failed read: nothing on its way, so "not read yet" can show.
  assert.equal(platformReadPending({ ...base, readAt: null }), false);
  // No read on open, check still loading.
  assert.equal(
    platformReadPending({ ...base, readOnOpen: false, openReadDone: false, readAt: undefined }),
    false,
  );
});
