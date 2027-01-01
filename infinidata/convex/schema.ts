import { recapSectionsValidator } from "./infinidraft/gemini/reportStory";
import { authTables } from "@convex-dev/auth/server";
import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { positionValidator } from "./positions";
import { scoringValidator, teScoringValidator } from "./scoring";
import { injuryAssessmentValidator } from "./jev/validators";
import { liveGameValidator } from "./lib/liveGames";
import { draftTypeValidator } from "./draftType";
import { leagueTypeValidator } from "./leagueType";
import { leagueShapeFieldsValidator } from "./lib/leagueShape";
import { emailEventTypeValidator, emailSuppressionReasonValidator } from "./lib/emailSuppressions";
import { waiverProviderValidator, waiverReadingsValidator } from "./lib/waiverSettingsCheck";
import {
  alertChannelValidator,
  alertKindValidator,
  alertLinkValidator,
} from "./lib/alertKinds";

// Shared by seasons/drafts below.
const rosterSlotsValidator = v.object({
  QB: v.number(),
  RB: v.number(),
  WR: v.number(),
  TE: v.number(),
  DST: v.number(),
  K: v.number(),
  FLEX: v.number(),
  SUPERFLEX: v.number(),
  BENCH: v.number(),
});

// Round-denominated counterpart to the dollar formula below - used when
// keeperRulesValidator's costMode is "round" (SNAKE_DRAFT.md §8). Move a
// kept player up this many rounds per consecutive year kept (e.g. drafted/
// kept in round 8 last year, roundsEarlier: 2 -> costs round 6 this year),
// floored at minimumRound (typically 1 - can't draft earlier than round 1).
// undraftedRound is the round-mode counterpart to the dollar formula's
// undraftedCost - the round a player who wasn't drafted/kept last season
// (no prior round on record at all) costs to keep, since roundsEarlier has
// nothing to subtract from in that case. Leagues commonly have their own
// rule for this (last round, last round minus one, a fixed round, etc.) -
// same "explicitly configurable, not hardcoded" reasoning as undraftedCost.
const keeperRoundFormulaValidator = v.object({
  roundsEarlier: v.number(),
  minimumRound: v.optional(v.number()),
  undraftedRound: v.optional(v.number()),
});

// Shared by leagues/seasons below.
const keeperRulesValidator = v.object({
  // Absent means "dollar" - every row written before this field existed is
  // an auction league's keeper rules, which only ever meant the dollar
  // formula. "round" switches every cost computation in src/lib/
  // keeperCost.ts over to the *RoundFormula fields below instead - the two
  // modes are mutually exclusive per season, not blendable.
  costMode: v.optional(v.union(v.literal("dollar"), v.literal("round"))),
  defaultFormula: v.object({
    multiplier: v.number(),
    flatAdd: v.number(),
    minimumCost: v.optional(v.number()),
    undraftedCost: v.optional(v.number()),
  }),
  // Only meaningful when costMode is "round" - kept optional (not required
  // alongside defaultFormula) since every existing row predates this and
  // is dollar-only.
  defaultRoundFormula: v.optional(keeperRoundFormulaValidator),
  tiers: v.array(
    v.object({
      id: v.string(),
      name: v.string(),
      maxSize: v.optional(v.number()),
      formula: v.object({
        multiplier: v.number(),
        flatAdd: v.number(),
        minimumCost: v.optional(v.number()),
      }),
      // Round-formula counterpart to `formula` above, same "only meaningful
      // when costMode is round" relationship as defaultRoundFormula.
      roundFormula: v.optional(keeperRoundFormulaValidator),
      fpids: v.array(v.number()),
      // Whole positions this rule also applies to, in addition to fpids -
      // optional so existing tiers written before this field existed still
      // validate; treat an absent value as "no positions" (see
      // formulaForFpid in src/lib/keeperCost.ts).
      positions: v.optional(v.array(positionValidator)),
    }),
  ),
  maxKeepersPerTeam: v.optional(v.number()),
  maxConsecutiveYears: v.optional(v.number()),
  // Dollar mode only (story 473's keeper rule builder): "each extra keeper
  // costs more". Entry i is the multiplier for a team's (i+1)th keeper,
  // REPLACING defaultFormula.multiplier for that keeper (Drew, Dec 23: they
  // replace the base, they don't stack). Keepers past the list's end use
  // the last entry. Absent or empty means every keeper uses the base
  // multiplier. A team's keepers count in the order they were added. See
  // src/lib/keeperCost.ts's formulaForKeeperNumber.
  keeperOrderMultipliers: v.optional(v.array(v.number())),
  // Dollar mode only: a cap on what any keeper costs, applied after the
  // minimum. Absent means no cap.
  maxCost: v.optional(v.number()),
  // Only meaningful when costMode is "round" (SNAKE_DRAFT.md §8) - two of a
  // team's keepers can independently compute to the SAME round (e.g. both
  // drafted round 7 last year, same roundsEarlier). Since a team only has
  // one slot per round, the second one has to move - this decides which
  // direction: "earlier" (a round closer to 1, i.e. a more expensive slot)
  // or "later" (a round further from 1, cheaper). Absent means "earlier" -
  // see convex/infinidraft/draft/picks.ts's walkKeeperRound, which walks in
  // this direction from the computed round until it finds one of this
  // team's open picks (only for a round worked out from the rules; a round
  // picked by hand asks earlier/later/cancel instead).
  roundConflictResolution: v.optional(
    v.union(v.literal("earlier"), v.literal("later")),
  ),
  // No longer independently user-set - convex/infinidraft/draft/keeperRules.ts's
  // setKeeperRules derives and overwrites this on every save from whether
  // maxConsecutiveYears above is defined (an undefined/unlimited max means
  // the same thing this toggle being off used to mean), rather than trusting
  // whatever a client sends. Readers can keep using this field directly
  // (kept in sync on every save) or derive the same thing themselves from
  // maxConsecutiveYears.
  trackConsecutiveYears: v.optional(v.boolean()),
});

// Shared by rosVorShapeSnapshots and the LEGACY rosVorSnapshots below.
// One row per (shape, week, player) - a full weekly history of every
// rosterable player's value, rostered or free agent (unlike faabValues,
// which only ever surfaces free agents). Upserted daily by convex/rosVor.ts's
// refreshRosVor, keyed by week so a same-week rerun refreshes that week's
// numbers in place rather than piling up duplicates, and a new row only
// appears once the NFL week actually advances - "weekly snapshots" for
// free out of a daily cron, the same trick powerRankingSnapshots uses.
// Every past week's row stays (never deleted/overwritten across weeks),
// so this doubles as the full-season history next season's draft prep
// wants, not just a "current" cache the way draftValues is.
const rosVorBoardFields = {
  week: v.string(),
  fpid: v.number(),
  position: positionValidator,
  // Snapshotted from players at compute time, same reasoning as
  // projections.name/team - renders a full weekly board without an extra
  // lookup per row.
  name: v.string(),
  team: v.union(v.string(), v.null()),
  // Forward-looking: rest-of-season value (recency/volume-adjusted
  // momentum on top of projections, see convex/lib/playerValue.ts) above
  // this position's replacement level among the current free-agent pool -
  // same VOR concept convex/draftValues.ts's pre-draft process uses,
  // genuinely unclamped (can go negative) for the same reason that field
  // is. rosRank is the display-facing int derived from it (1 = best,
  // global across every position) - UI should show rosRank, not raw
  // rosVor, per the product call on how this should read.
  rosVor: v.number(),
  rosRank: v.number(),
  // Raw rest-of-season value (same momentum-adjusted number rosVor is
  // computed from) - stored alongside rosVor so a
  // consumer like convex/lib/faab.ts can read a ready-made per-player
  // value straight off this cache instead of recomputing convex/lib/
  // playerValue.ts's momentum machinery on every live query.
  // Optional since rows written before this field existed predate it -
  // convex/lib/faab.ts treats a missing value as a cache miss for that
  // row (see its own comment).
  rosValue: v.optional(v.number()),
  // Injured-teammate note, when a same-position teammate was just ruled
  // Out or placed on IR (see playerValue.ts's findInjuredTeammateNotes) -
  // display only, not reflected in rosValue. Stored so a cache consumer
  // doesn't have to redo the detection. v.null() rather than v.optional():
  // this row gets patched in place week to week (see refreshRosVor's
  // upsert), and a note that applied last week can legitimately stop
  // applying this week - patch only touches keys it's given, so an *absent*
  // key would leave a stale reason in place forever, while an explicit null
  // always overwrites it.
  boostReason: v.union(v.string(), v.null()),
  // Backward-looking: this season's actual points scored so far
  // (playerSeasonStats.totalPoints for this league's exact scoring
  // combo) above the same free-agent-pool replacement level, computed
  // off actual totals instead of rosValue - "who has actually delivered
  // value this season," independent of projections entirely. Same
  // display convention as rosVor/rosRank above.
  actualVor: v.number(),
  actualRank: v.number(),
  // Display-facing per-game rates, computed once at write time rather
  // than derived later from rosValue/actualVor - remainingWeeks and
  // gamesPlayed are both specific to the week this row was computed for,
  // so dividing by "the current week's" values would be wrong for every
  // past week's row once the season moves on. Optional since rows
  // written before these fields existed predate them.
  rosPpg: v.optional(v.number()),
  actualPpg: v.optional(v.number()),
  // Forward-looking, but scoped to just THIS week's projection (momentum-
  // adjusted, no remainingWeeks multiplier) instead of rosVor's full
  // rest-of-season sum - "who's the best play this week specifically,"
  // distinct from both rosVor (rest of season) and actualVor (backward,
  // season-to-date). Replacement level is computed off this same
  // single-week pool, so weekVor isn't just rosVor/remainingWeeks - a
  // player can rank differently week-to-week vs. their ROS rank as
  // matchups/roles shift. Optional since rows written before this field
  // existed predate it.
  weekVor: v.optional(v.number()),
  weekRank: v.optional(v.number()),
  // The plain scoring-config projection (no momentum adjustment) -
  // weekVor/weekRank above are still momentum-adjusted for ranking
  // quality, but this is deliberately the same number convex/
  // infinileague/season/teamRoster.ts's projectedPoints shows for this
  // player/week, so the Players tab's "This Week" view and My Team never
  // disagree on what a player's projected for.
  weekPpg: v.optional(v.number()),
  // Usage score (lib/usageScore.ts) in this shape's scoring: the season's
  // average so far (playerSeasonStats.usageAverage), and this week's
  // projected score from the projection's stat line. Null for K/DST or no
  // data - null rather than absent so a patch clears a stale value (same
  // reason as boostReason). Optional for rows written before these existed.
  seasonUsage: v.optional(v.union(v.number(), v.null())),
  weekUsage: v.optional(v.union(v.number(), v.null())),
  computedAt: v.number(),
};

// Which web app a person was in when their account was created (users.
// createdApp below). Same four apps as yahooOAuthStates.app.
export const signInAppValidator = v.union(
  v.literal("infinidraft"),
  v.literal("infinileague"),
  v.literal("infinifaab"),
  v.literal("infiniyoffs"),
);

export default defineSchema({
  ...authTables,

  // Our users table is the source of truth for every user id (leagues,
  // billing, Yoffs members, auction bids, invites) under both sign-in
  // providers (epic 160). Redefined here over authTables.users with the
  // same fields and indexes Convex Auth expects, plus the Clerk link, so
  // when authTables goes away at the cutover (story 173) this definition
  // stays and no id changes. See convex/lib/currentUser.ts and
  // convex/lib/clerkUsers.ts.
  users: defineTable({
    // authTables.users (@convex-dev/auth 0.0.94) - keep in step with it
    // until the cutover.
    name: v.optional(v.string()),
    image: v.optional(v.string()),
    email: v.optional(v.string()),
    emailVerificationTime: v.optional(v.number()),
    phone: v.optional(v.string()),
    phoneVerificationTime: v.optional(v.number()),
    isAnonymous: v.optional(v.boolean()),
    // Clerk's user id ("user_..."), written once when a Clerk sign-in is
    // linked to this row (story 166).
    clerkUserId: v.optional(v.string()),
    // Set only on rows created for a new Clerk account - the "new account"
    // moment the welcome email (story 178) hooks into. createdApp is the
    // app they signed up in, when known (a row the Clerk webhook created
    // first gets it on their first sign-in).
    createdVia: v.optional(v.literal("clerk")),
    createdApp: v.optional(signInAppValidator),
    // When Clerk reported the account deleted (user.deleted webhook). The
    // row and everything that points at it stays; the Clerk sign-in just
    // stops resolving to it.
    deletedAt: v.optional(v.number()),
  })
    .index("email", ["email"])
    .index("phone", ["phone"])
    .index("by_clerk_user_id", ["clerkUserId"]),

  // Addresses internal.email.send never mails (convex/email.tsx), stored
  // lowercased (convex/lib/emailSuppressions.ts). convex/emailEvents.ts adds
  // a row on a hard bounce or a spam complaint (story 179); "manual" rows are
  // added by hand in the dashboard. Rows are kept until someone deletes one.
  emailSuppressions: defineTable({
    email: v.string(),
    reason: emailSuppressionReasonValidator,
    createdAt: v.number(),
  }).index("by_email", ["email"]),

  // Resend's delivered, bounced and complained events for mail sent through
  // internal.email.send (story 179, convex/emailEvents.ts), one row each,
  // kept EMAIL_EVENT_RETENTION_MS (90 days) and purged by a daily cron.
  emailEvents: defineTable({
    email: v.string(),
    type: emailEventTypeValidator,
    // Resend's bounce.type / bounce.subType, e.g. "Permanent" / "General".
    bounce: v.optional(v.object({ type: v.string(), subType: v.string() })),
    // Resend's id for the email the event is about.
    resendId: v.string(),
    createdAt: v.number(),
  })
    .index("by_email", ["email"])
    .index("by_created", ["createdAt"]),

  userProfiles: defineTable({
    // Optional + still indexed during migration away from tokenIdentifier;
    // see convex/users.ts for the legacy-lookup/self-heal path.
    userId: v.optional(v.id("users")),
    tokenIdentifier: v.string(),
    name: v.string(),
    email: v.union(v.string(), v.null()),
    role: v.union(v.literal("super-admin"), v.literal("user")),
    createdAt: v.number(),
  })
    .index("by_user_id", ["userId"])
    .index("by_token_identifier", ["tokenIdentifier"])
    .index("by_email", ["email"]),

  // One row per user (upserted, never duplicated) - mirrors yahooOAuthTokens'
  // shape below. Source of truth for Pro plan access; see
  // convex/lib/entitlements.ts's hasProAccess. Kept separate from
  // userProfiles (rather than adding fields there) so login-time profile
  // patches (convex/users.ts's ensureCurrentUser) and webhook-driven billing
  // writes never touch the same document - they run on independent
  // schedules and would otherwise risk OCC conflicts against each other.
  subscriptions: defineTable({
    userId: v.id("users"),
    stripeCustomerId: v.optional(v.string()),
    stripeSubscriptionId: v.optional(v.string()),
    priceId: v.optional(v.string()),
    status: v.union(
      v.literal("none"),
      v.literal("active"),
      v.literal("past_due"),
      v.literal("canceled"),
      v.literal("incomplete"),
      v.literal("incomplete_expired"),
      v.literal("unpaid"),
    ),
    currentPeriodEnd: v.optional(v.number()),
    cancelAtPeriodEnd: v.optional(v.boolean()),
    // Manual super-admin override - independent of and coexists with a real
    // Stripe subscription (see hasProAccess: either alone is sufficient).
    comped: v.boolean(),
    compedBy: v.optional(v.id("userProfiles")),
    compedAt: v.optional(v.number()),
    compedNote: v.optional(v.string()),
    updatedAt: v.number(),
  })
    .index("by_user", ["userId"])
    .index("by_stripe_customer", ["stripeCustomerId"])
    .index("by_stripe_subscription", ["stripeSubscriptionId"]),

  // Idempotency guard for the Stripe webhook handler (convex/billing/
  // webhookHandler.ts) - Stripe delivers webhooks at-least-once, so every
  // event id is claimed here before it's acted on.
  stripeWebhookEvents: defineTable({
    stripeEventId: v.string(),
    type: v.string(),
    processedAt: v.number(),
  }).index("by_event_id", ["stripeEventId"]),

  // Cached Stripe Price lookup for the Pro plan's price (unit amount,
  // currency, billing interval) - see convex/billing/pricing.ts. Fetched
  // from Stripe's API on demand and cached here rather than live-fetched on
  // every "Go Pro" callout/Billing page view, same reasoning as
  // draftValues/valueGaps caching elsewhere. Keyed by priceId (rather than
  // being a hardcoded single row) so a STRIPE_PRO_PRICE_ID rotation is
  // self-healing - a changed price id just misses the cache once and
  // refetches, instead of showing a stale amount forever.
  proPricingCache: defineTable({
    priceId: v.string(),
    unitAmount: v.number(),
    currency: v.string(),
    interval: v.string(),
    fetchedAt: v.number(),
  }).index("by_price_id", ["priceId"]),

  // Player identity, derived as a side effect of the Sleeper projections
  // fetch (see convex/sleeper/projections.ts) - Sleeper's player_id is the
  // fpid used everywhere except DST, which has no numeric id upstream (see
  // DEF_TEAM_FPIDS in convex/sleeper/client.ts). The single source of truth
  // for name/team/position - projections/rankings/injuries all
  // reference players by fpid rather than duplicating identity.
  players: defineTable({
    fpid: v.number(),
    name: v.string(),
    position: positionValidator,
    team: v.union(v.string(), v.null()),
    // From Sleeper's player.years_exp (0 = rookie season). Absent for DST
    // (synthetic team-defense fpids have no underlying Sleeper player
    // object) and for any player fetched before this field existed.
    yearsExp: v.optional(v.number()),
    // Cross-platform ids, backfilled from Sleeper's full player list (see
    // convex/sleeper/playerLinks.ts - NOT the trimmed per-player object
    // nested in the projections/stats endpoints this table is otherwise
    // populated from, which omits both). Confirmed live that ESPN's own
    // numeric player id equals Sleeper's espn_id, so this is an exact join
    // key for convex/espn/rankings.ts rather than a fuzzy name match.
    // Absent for DST (synthetic fpids have no underlying Sleeper player
    // object to source these from) and for any player never matched.
    espnId: v.optional(v.number()),
    // Unlike espnId above, NOT confirmed live that this equals Yahoo's own
    // player_key numeric suffix - see convex/infinidraft/yahoo/draftSync.ts's
    // resolveFpidsByYahooId, the first real user of this field/index, and
    // YAHOO.md for what to check if it doesn't line up.
    yahooId: v.optional(v.number()),
    // Name keys from playerNameMatch.ts's playerMatchFields, so the Yahoo
    // syncs' name match (convex/infinidraft/yahoo/league.ts's
    // matchPlayersToFpids) can look players up by index instead of reading
    // the whole table (story 146). Optional only until players.ts's
    // backfillPlayerMatchKeys has reached every older row; every write of
    // a player's name sets them.
    yahooNameKey: v.optional(v.string()),
    matchName: v.optional(v.string()),
    matchLastName: v.optional(v.string()),
    updatedAt: v.number(),
  })
    .index("by_fpid", ["fpid"])
    .index("by_espn_id", ["espnId"])
    .index("by_yahoo_id", ["yahooId"])
    .index("by_yahoo_name_position", ["yahooNameKey", "position"])
    .index("by_match_name_team", ["matchName", "team"])
    .index("by_match_last_name", ["matchLastName", "position", "team"])
    // Rookies only (yearsExp === 0), for players.ts's getRookieFpids and the
    // draft-room player set's rookie flags, so neither reads every player
    // (story 456).
    .index("by_years_exp", ["yearsExp"]),

  // A platform's own position for a player, only where it differs from
  // players.position (Sleeper's) - ESPN lists Velus Jones Jr. at RB, Sleeper
  // at WR. Recorded by the ESPN rankings sync and the ESPN/Yahoo roster
  // syncs (see players.ts's recordPlatformPositions); read per league by
  // lib/platformPosition.ts so that league's rosters, lineup slots and
  // position labels follow its platform. Valuation (VOR boards, trade
  // values, power rankings) deliberately stays on players.position - the
  // boards are shared across every league of a shape.
  platformPositions: defineTable({
    fpid: v.number(),
    platform: v.union(v.literal("espn"), v.literal("yahoo")),
    position: positionValidator,
    updatedAt: v.number(),
  }).index("by_platform_fpid", ["platform", "fpid"]),

  // Short-lived cache of Yahoo reads that barely change but were refetched on
  // every page load / live refresh (see convex/infinidraft/yahoo/cache.ts's
  // cachedYahoo): "dst:<leagueKey>" - the league's DST scoring, mapped from
  // its settings (lib/dstScoring.ts's DstScoring); "opponent:<teamKey>:<week>"
  // - that week's opponent's team key, or null. `data` is v.any() since each
  // key's shape belongs to its one caller.
  yahooCache: defineTable({
    key: v.string(),
    data: v.any(),
    fetchedAt: v.number(),
  }).index("by_key", ["key"]),

  // External platforms' own player values/rankings, for comparing against
  // this app's own draft values rather than replacing them - see convex/
  // espn/rankings.ts for the first source (ESPN's draft-kit ranks).
  // platform/format are kept as growable literal unions (rather than
  // free-form strings) so a bad source name fails at the schema instead of
  // silently fragmenting rows; add a literal here when a new platform or
  // format (e.g. Yahoo) is wired up. format is confirmed against ESPN's own
  // draftRanksByRankType values - it has no half-PPR variant, and its
  // fourth type (ELIMINATION) is a single-elimination survivor game mode,
  // not a redraft scoring format, so it's deliberately not one of these.
  // One row per (platform, format, season, fpid) - overwritten in place as
  // a season's rankings move rather than kept as history, mirroring
  // proPricingCache's refetch-and-overwrite approach above.
  standardValues: defineTable({
    platform: v.literal("espn"),
    format: v.union(
      v.literal("standard"),
      v.literal("ppr"),
      v.literal("superflex"),
    ),
    season: v.string(),
    fpid: v.number(),
    rank: v.number(),
    auctionValue: v.number(),
    fetchedAt: v.number(),
  })
    .index("by_platform_format_season_fpid", [
      "platform",
      "format",
      "season",
      "fpid",
    ])
    .index("by_fpid", ["fpid"]),

  // From Sleeper's projections endpoint (see convex/sleeper/projections.ts).
  // One row per (position, week, fpid); a single fetch returns all three
  // scoring variants at once.
  // For QB/RB/WR/TE, this table is now a derived cache: convex/
  // projectionBlending.ts writes it from providerProjections below (see that
  // table's comment), not directly from any one provider - pointsStd/Half/
  // Ppr are the average of every provider's own computeProjectedPoints
  // result (convex/scoring.ts), and stats is those providers' raw category
  // stats merged (averaged per shared category, else whichever provider has
  // it). K/DST bypass blending entirely and are still written directly from
  // Sleeper (see convex/sleeper/projections.ts) - K/DST scoring isn't
  // reproduced by computeProjectedPoints, so there's nothing to blend yet.
  projections: defineTable({
    fpid: v.number(),
    season: v.string(),
    week: v.string(),
    position: positionValidator,
    // Snapshotted from players at fetch time so the projections table page
    // can render without an extra lookup per row; players stays authoritative.
    name: v.string(),
    team: v.union(v.string(), v.null()),
    pointsStd: v.number(),
    pointsPpr: v.number(),
    pointsHalf: v.number(),
    // One-step lookback, stashed from the prior fetch's pointsX right before
    // upsertProjections overwrites this row (see that mutation) - lets
    // convex/lib/faab.ts detect a same-week projection spike (e.g. a
    // practice-squad promotion the projection system just caught up to)
    // without needing a full time-series history table. Absent on this
    // row's very first fetch, or if the row predates this field. previousFetchedAt
    // is this row's OWN fetchedAt from before that overwrite, so a consumer
    // can tell a same-day rerun (no real gap) from a genuine day-over-day
    // jump - both previous* fields are only ever set/read together.
    previousPointsStd: v.optional(v.number()),
    previousPointsPpr: v.optional(v.number()),
    previousPointsHalf: v.optional(v.number()),
    previousFetchedAt: v.optional(v.number()),
    // Flexible stat map since QB/RB/WR/TE/DST each expose different columns
    // (e.g. "rec_yd", "rush_td", "pass_att"). See convex/sleeper/projections.ts.
    stats: v.record(v.string(), v.number()),
    fetchedAt: v.number(),
  })
    .index("by_position_week_fpid", ["position", "week", "fpid"]),

  // Each external provider's own raw per-category projected stats, kept
  // separate per provider rather than blended in place - convex/
  // projectionBlending.ts reads every provider's row for a (position,
  // season, week) here and averages them into the projections cache above.
  // provider is a growable literal union (same reasoning as
  // standardValues.platform above) so a new source is "add a literal + a
  // fetch that translates its fields into this table's shared stat-category
  // vocabulary" (Sleeper's own naming - pass_yd, rush_td, rec, etc., see
  // sleeper/projections.ts's numericStats) without touching the blending
  // logic at all. QB/RB/WR/TE only, for the same reason as projections above.
  providerProjections: defineTable({
    provider: v.union(v.literal("sleeper"), v.literal("espn")),
    season: v.string(),
    week: v.string(),
    fpid: v.number(),
    position: positionValidator,
    stats: v.record(v.string(), v.number()),
    fetchedAt: v.number(),
  })
    .index("by_provider_season_week_fpid", [
      "provider",
      "season",
      "week",
      "fpid",
    ])
    .index("by_position_season_week", ["position", "season", "week"]),

  // From Sleeper's projections endpoint's adp_* fields - a season/week
  // snapshot like projections, so ADP movement over time is preserved rather
  // than only ever holding the latest value. Sleeper has no "expert
  // consensus rank" concept (that was FantasyPros-specific) - only ADP.
  rankings: defineTable({
    fpid: v.number(),
    season: v.string(),
    week: v.string(),
    position: positionValidator,
    adpStd: v.number(),
    adpPpr: v.number(),
    adpHalf: v.number(),
    fetchedAt: v.number(),
  })
    .index("by_position_week_fpid", ["position", "week", "fpid"]),

  // LEGACY - superseded by playerWeekPoints below (one row per player-week
  // instead of one per player-week-scoring, which tripled every read and
  // repeated the same `stats` blob three times). Nothing reads or writes
  // this anymore; once playerPoints.backfillPlayerWeekPoints has copied it
  // over and playerPoints.clearLegacyPlayerPoints has emptied it on every
  // deployment, this definition can be deleted.
  playerPoints: defineTable({
    fpid: v.number(),
    season: v.string(),
    week: v.string(),
    position: positionValidator,
    scoring: scoringValidator,
    points: v.number(),
    stats: v.optional(v.record(v.string(), v.number())),
    fetchedAt: v.number(),
  })
    // Still read by upsertPlayerPoints (convex/playerPoints.ts) for a
    // player-week playerWeekPoints doesn't have yet, so a sync landing
    // before the backfill finishes doesn't double-count playerSeasonStats.
    .index("by_season_week_fpid", ["season", "week", "fpid"]),

  // From Sleeper's weekly stats endpoint (see convex/sleeper/playerPoints.ts).
  // Actual (not projected) fantasy points, one row per player per week with
  // all three base scorings side by side - same wide shape `projections`
  // uses (pointsStd/Half/Ppr), read through scoring.ts's pointsForScoring.
  // The TE-premium / 6pt-passing-TD bonuses are derived at read time from
  // `stats`, never stored. Never pruned - old seasons are kept for history.
  playerWeekPoints: defineTable({
    fpid: v.number(),
    season: v.string(),
    week: v.string(),
    position: positionValidator,
    pointsStd: v.number(),
    pointsHalf: v.number(),
    pointsPpr: v.number(),
    // Per-category box score for that week (pass_yd, rush_td, rec, etc.) -
    // same shape as projections.stats.
    stats: v.record(v.string(), v.number()),
    // The NFL team he played for and against that week, from the same
    // Sleeper record - not players.team, which is only his current team and
    // goes wrong for anyone traded or signed mid-season. The same values
    // feed matchupGameWeeks. Absent on rows synced before these existed
    // until the next full-season sync, and on weeks he didn't play.
    team: v.optional(v.string()),
    opponent: v.optional(v.string()),
    fetchedAt: v.number(),
  })
    // The sync's upsert key, and convex/lib/weekPoints.ts's one-week read.
    .index("by_season_week_fpid", ["season", "week", "fpid"])
    // One player's whole season - the game log (getPlayerGameLog in
    // convex/playerPoints.ts), playerSeasonStats' downside-deviation pass,
    // and infinileague's injury assessment.
    .index("by_fpid_season", ["fpid", "season"])
    // convex/lib/playerValue.ts's gatherPlayerForms reads one position/
    // week's "recent form" rows scoped to the current season.
    .index("by_position_week_season", ["position", "week", "season"]),

  // Each player's weekly position rank by actual points, one doc per
  // (season, week, position, scoring setup) - the same ranking the Matchup
  // tab's getWeekPositionRanks computes live (same points formula, same
  // tie rule, ranked over every row that week), precomputed so a game log
  // reads one small doc per week instead of every player at the position.
  // Rebuilt by convex/weekPositionRanks.ts after each playerWeekPoints sync,
  // only for scoring setups some league actually uses, and only rewritten
  // when a rank actually changed. `ranks` only lists players who played
  // (stats.gp > 0) - nobody shows a rank for a week they sat out.
  weekPositionRankSets: defineTable({
    season: v.string(),
    week: v.string(),
    position: positionValidator,
    scoring: scoringValidator,
    teScoring: teScoringValidator,
    sixPointPassTds: v.boolean(),
    ranks: v.array(v.object({ fpid: v.number(), rank: v.number() })),
    updatedAt: v.number(),
  }).index("by_key", ["season", "position", "scoring", "teScoring", "sixPointPassTds", "week"]),

  // A sync's fingerprint of what it last wrote for one batch (lib/
  // syncHash.ts) - lets it skip a batch whose incoming data hashes the
  // same, without reading the rows it would otherwise compare against.
  // Written only after the batch's own writes succeed, so a failed run is
  // retried rather than skipped. Keys: "playerWeekPoints|<season>|<week>"
  // (the Sleeper stats sync, convex/sleeper/playerPoints.ts) and
  // "weekPositionRanks|<season>|<week>" (that week's rows plus the scoring
  // setups leagues use - a new setup rebuilds every week's ranks).
  syncHashes: defineTable({
    key: v.string(),
    hash: v.string(),
    updatedAt: v.number(),
  }).index("by_key", ["key"]),

  // One season-week's played QB/RB/WR/TE games, trimmed to what the matchup
  // difficulty rating needs (opponent + lib/matchupDifficulty.ts's
  // positionStatKeys) - so rebuilding defenseMatchupSets reads ~18 small
  // docs instead of every playerWeekPoints row of the season. Written by
  // the Sleeper stats sync from the rows it just parsed, only for weeks
  // whose data changed (convex/defenseMatchups.ts's saveWeekGames).
  matchupGameWeeks: defineTable({
    season: v.string(),
    week: v.number(),
    games: v.array(
      v.object({
        fpid: v.number(),
        position: positionValidator,
        opponent: v.string(),
        stats: v.record(v.string(), v.number()),
      }),
    ),
    updatedAt: v.number(),
  }).index("by_season_week", ["season", "week"]),

  // Each defense's record against each position (QB/RB/WR/TE) for the
  // matchup difficulty rating - the raw stats it allowed and what the same
  // players' own baselines expected, summed game by game (see
  // lib/matchupDifficulty.ts's buildDefenseMatchups). One doc per (season,
  // throughWeek): week W's matchups read the set through W - 1, so a
  // past week is graded on what was known before it. Raw stats rather than
  // points so each league's scoring is applied at read time. Rebuilt from
  // matchupGameWeeks by convex/defenseMatchups.ts when a sync changes one
  // of those weeks - only the sets from that week on, rewritten only when
  // a set changes; starts at MATCHUP_FIRST_WEEK - 1.
  defenseMatchupSets: defineTable({
    season: v.string(),
    throughWeek: v.number(),
    rows: v.array(
      v.object({
        defense: v.string(),
        position: positionValidator,
        games: v.number(),
        allowed: v.record(v.string(), v.number()),
        baseline: v.record(v.string(), v.number()),
      }),
    ),
    updatedAt: v.number(),
  }).index("by_season_week", ["season", "throughWeek"]),

  // Season-long digest of playerWeekPoints, maintained incrementally by
  // upsertPlayerPoints (see convex/playerPoints.ts) rather than recomputed at
  // read time. Exists solely so convex/valueGaps.ts can read one row per
  // (fpid, season, scoring) instead of scanning all 18 weeks - that
  // week-by-week scan across 4 positions was measured (via `npx convex
  // insights`) exceeding the 32k-documents-per-transaction limit. A 0-point
  // week is treated as "didn't play" here too (mirrors valueGaps.ts's old
  // in-query logic), so totalPoints/gamesPlayed already reflect that filter -
  // readers don't need to re-derive it.
  playerSeasonStats: defineTable({
    fpid: v.number(),
    season: v.string(),
    position: positionValidator,
    scoring: scoringValidator,
    // teScoring/sixPointPassTds extend the key alongside scoring so every
    // league-scoring combination (base PPR tier x TE-premium tier x passing-TD
    // value) gets its own row instead of one bonus-unaware row per base
    // scoring - see bonusPoints in convex/scoring.ts, which this table now
    // folds in rather than ignoring. A prior-season row's totals never change
    // once that season is over, so precomputing every combination here is
    // strictly cheaper than recomputing bonusPoints against raw playerPoints
    // rows on every read.
    teScoring: teScoringValidator,
    sixPointPassTds: v.boolean(),
    totalPoints: v.number(),
    gamesPlayed: v.number(),
    // Running sum of points^2 across counted games - not itself a consumer
    // field, but the sufficient statistic that lets variance/stdDeviation be
    // updated incrementally (each week's contribution is independently
    // additive) instead of recomputed from every game each write. Not yet
    // read anywhere - stored now so a future "consistency rating" feature
    // doesn't need a playerPoints rescan/backfill to get it.
    sumSquaredPoints: v.number(),
    // Population variance/stdDeviation of per-game points, derived from the
    // running sums above on every write (see applySeasonStatsDelta in
    // convex/playerPoints.ts).
    variance: v.number(),
    stdDeviation: v.number(),
    // Downside semi-deviation: same population-variance formula as
    // stdDeviation above, but only over games that fell below the season's
    // own PPG (games at or above the mean contribute 0). Unlike
    // stdDeviation, this can't be derived from a running sum-of-squares -
    // whether a given game counts as "below" depends on the season's final
    // mean, which shifts with every new game - so it's recomputed from
    // playerPoints on each write (see computeDownsideDeviation in
    // convex/playerPoints.ts). Consistency labels (src/lib/consistency.ts)
    // use this instead of stdDeviation so a player's occasional monster game
    // doesn't inflate their variance the same way a genuine bust week does.
    downsideDeviation: v.number(),
    // Average weekly usage score (lib/usageScore.ts) over the weeks he
    // played, in this row's scoring - QB/RB/WR/TE only, absent before his
    // first game. Recomputed from the season's rows on each write, like
    // downsideDeviation. Feeds the Players tab's season usage (rosVor.ts).
    usageAverage: v.optional(v.number()),
    updatedAt: v.number(),
  })
    // Read path: valueGaps.ts pulls every fpid for one
    // position/season/scoring-config combination.
    .index("by_position_season_scoring_teScoring_sixPointPassTds", [
      "position",
      "season",
      "scoring",
      "teScoring",
      "sixPointPassTds",
    ])
    // Write path: upsertPlayerPoints looks up (and updates) one player's row
    // per scoring-config combination as each week's points come in.
    .index("by_fpid_season_scoring_teScoring_sixPointPassTds", [
      "fpid",
      "season",
      "scoring",
      "teScoring",
      "sixPointPassTds",
    ]),

  // Sleeper's injury_status et al (see convex/sleeper/injuries.ts). Current-
  // status only - one row per currently-injured player, deleted when they
  // drop off Sleeper's list (recovered). Only ever written when the
  // Sleeper-sourced fields actually change (see convex/injuries.ts's
  // applyInjuryFetch): every query reading this table re-runs on any write,
  // and the 15-minute injury cron would otherwise touch every row each run.
  // updatedAt is when this row's Sleeper data last changed; fetchedAt is
  // when the player first appeared on the list for this stint. irWeeks,
  // probabilityOfPlaying and assessment are derived judgments, never Sleeper
  // data - reset to empty whenever the underlying injury changes so a stale
  // value never outlives the situation it described. probabilityOfPlaying
  // and assessment are written together by the injury cron's Jev pass (see
  // convex/infinileague/injuryAssessment.ts); probabilityOfPlaying is the
  // headline "plays next game" figure, assessment the rest of Jev's read.
  injuries: defineTable({
    fpid: v.number(),
    status: v.string(),
    statusShort: v.string(),
    injuryType: v.string(),
    comment: v.string(),
    irWeeks: v.array(v.number()),
    probabilityOfPlaying: v.union(v.number(), v.null()),
    assessment: v.optional(injuryAssessmentValidator),
    practice1: v.union(v.string(), v.null()),
    practice2: v.union(v.string(), v.null()),
    practice3: v.union(v.string(), v.null()),
    practiceReportInjuryType: v.union(v.string(), v.null()),
    updatedAt: v.number(),
    fetchedAt: v.number(),
  }).index("by_fpid", ["fpid"]),

  // The draft room's slice of `injuries` above: just the designation each
  // draft-room table shows. Kept in its own table because Convex re-runs
  // (and resends) a query whenever any document it read is written, and
  // `injuries` rows are also written by Jev's assessment pass - up to 40
  // patches a run, each one would otherwise resend the whole injury list
  // to every open draft tab. Written only by convex/injuries.ts's
  // syncInjuryStatuses (from applyInjuryFetch, in the same transaction),
  // and only when status/statusShort actually change, so comment, practice
  // and assessment updates never touch it. One row per currently-injured
  // player, same as `injuries`.
  injuryStatuses: defineTable({
    fpid: v.number(),
    status: v.string(),
    statusShort: v.string(),
  }).index("by_fpid", ["fpid"]),

  // Append-only injury-status history, captured going forward from whenever
  // this table was introduced - Sleeper's injury_status field (above) is a
  // "right now" value with no historical archive, so past seasons can never
  // be backfilled here. Written by convex/injuries.ts's applyInjuryFetch,
  // never one-row-per-fetch and never overwritten (a week spans every
  // team's Thursday/Sunday/Monday games, so overwriting by week could
  // silently clobber an earlier-in-the-week designation). See `kind` for
  // the three reasons a row gets appended.
  injurySnapshots: defineTable({
    fpid: v.number(),
    season: v.string(),
    // The week this change was captured during (Sleeper's state.week, or
    // "0" outside the regular season) - not necessarily the only status
    // change that occurred that week, just when this row was recorded.
    week: v.string(),
    status: v.string(),
    statusShort: v.string(),
    injuryType: v.string(),
    comment: v.string(),
    fetchedAt: v.number(),
    // "change": status/injuryType actually changed, or a new injury. Rows
    //   written before this field existed were all changes - treat absent
    //   as "change".
    // "carryForward": still on the list when a new week began, nothing
    //   changed - gives every injured week its own row, so "status in week
    //   N" is a direct lookup. NOT a new injury event: anything asking
    //   "when did this start?" (e.g. lib/playerValue.ts's injured-teammate
    //   freshness) must skip these.
    // "cleared": dropped off Sleeper's injured list (recovered) - status is
    //   "Active" and the injury fields are empty.
    kind: v.optional(
      v.union(
        v.literal("change"),
        v.literal("carryForward"),
        v.literal("cleared"),
      ),
    ),
  })
    // "Every change this player had during one season" - the game log's
    // read (src/components/PlayerSeasonGameLog.tsx), grouped by week
    // client-side since a week can have more than one row. Also "this
    // player's most-recently-stored snapshot(s)" via an fpid-only prefix
    // read, newest first (seasons sort ascending as strings).
    .index("by_fpid_season", ["fpid", "season"]),

  // Tank01's daily-updated depth chart (see convex/tank01/depthCharts.ts) -
  // explicit RB/WR/TE/QB/K pecking order per team, a signal neither Sleeper
  // nor ESPN expose (both only carry projected points, not depth-chart
  // slot). One row per (team, position, depthPosition) role - e.g.
  // ("BUF", "RB", "RB2") - overwritten in place on each fetch like
  // standardValues rather than kept as history, since depth-chart *history*
  // has no consumer yet; add a depthChartSnapshots table alongside this
  // (mirroring injurySnapshots above) if that changes. DST/LB/DL/DB are
  // never rows here - Tank01 does return defense despite calling this
  // endpoint "Offensive Depth Charts", but nothing fantasy-relevant reads
  // defensive depth order, and DST's synthetic fpids never carry an espnId
  // to join against Tank01's playerID anyway (see DEF_TEAM_FPIDS in
  // convex/sleeper/client.ts).
  depthCharts: defineTable({
    team: v.string(),
    position: positionValidator,
    // Tank01's own ordinal label ("RB1", "RB2", ...) kept verbatim rather
    // than parsed into a rank number - this app already treats other
    // providers' native labels as opaque strings (e.g. standardValues'
    // rankType), and parsing "RB1" -> 1 buys nothing a string sort
    // wouldn't already give a reader.
    depthPosition: v.string(),
    fpid: v.number(),
    updatedAt: v.number(),
  })
    // "This team's current WR order" - the sync's own per-(team, position)
    // upsert-with-prune (see convex/tank01/depthChartsData.ts). Also
    // "every fantasy-relevant position for this team, one query" via a
    // team-only prefix read - the Depth Charts tab's team-select read
    // (getTeamDepthChart), which wants QB/RB/WR/TE/K together.
    .index("by_team_position", ["team", "position"])
    // "Where does this fpid currently sit" - a player detail modal lookup.
    .index("by_fpid", ["fpid"]),

  // Single row: the season/week the injury cron last processed - how
  // applyInjuryFetch (convex/injuries.ts) notices a new week has begun and
  // writes that week's "carryForward" snapshots exactly once, instead of
  // re-checking every player's latest snapshot on every 15-minute run.
  injurySyncState: defineTable({
    season: v.string(),
    week: v.string(),
    updatedAt: v.number(),
  }),

  // Live NFL week/season snapshot, refreshed daily alongside the rest of
  // fetchAllData (see convex/sleeper/state.ts's fetchNflSeasonState and
  // convex/fetchAllData.ts). Exists because queries can't reach Sleeper
  // themselves - anything read-only that needs "what week is it right now"
  // (e.g. the in-season FAAB calculator) reads this table instead. Single
  // row, always upserted in place rather than keyed by season/week, since
  // only the current value is ever needed.
  nflState: defineTable({
    season: v.string(),
    week: v.string(),
    seasonType: v.union(
      v.literal("pre"),
      v.literal("regular"),
      v.literal("post"),
    ),
    updatedAt: v.number(),
  }),

  // Durable league identity - rarely written, one per real-world league
  // regardless of how many seasons/years it's played. A league's year-to-year
  // history is just seasons.by_league, ordered by year/createdAt - no
  // separate lineage-chain field needed.
  leagues: defineTable({
    ownerId: v.id("users"),
    name: v.string(),
    createdAt: v.number(),
  }).index("by_owner", ["ownerId"]),

  // Permanent, non-decrementing record of "this user used one of their
  // free-tier league slots for this calendar year". No longer written:
  // InfiniDraft dropped its league cap (sc-496). Kept with
  // lib/entitlements.ts for a future paid tier in InfiniLeague. Rows are never deleted, not even when the league they
  // were granted for is later deleted via deleteLeague - that's the whole
  // point: the free-tier gate counts grant rows here, not how many leagues
  // currently exist, so deleting a league and immediately creating a new
  // one doesn't refund the free slot. One row per free league creation (up
  // to FREE_LEAGUES_PER_YEAR per (userId, year) - see convex/billing/
  // entitlements.ts) - a Pro user never got a row written, so downgrading
  // back to free later started fresh based only on free-tier usage.
  freeLeagueGrants: defineTable({
    userId: v.id("users"),
    year: v.string(),
    createdAt: v.number(),
  }).index("by_user_year", ["userId", "year"]),

  // One per league per year - this season's actual format (roster shape,
  // scoring, cap, provider links). The unit most of the app's "league
  // settings" UI actually edits.
  seasons: defineTable({
    leagueId: v.id("leagues"),
    year: v.string(),
    teamCount: v.number(),
    // Absent means "auction" - see draftType.ts's resolveDraftType. Drives
    // which of the app's format-specific builds/subsystems apply to this
    // season (SNAKE_DRAFT.md §2/§5); locked once teams/picks exist, same as
    // scoring/rosterSlots below.
    draftType: v.optional(draftTypeValidator),
    // Weekly-elimination format, independent of draftType above - see
    // leagueType.ts's resolveLeagueType. Absent means "redraft", i.e.
    // exactly pre-feature behavior. Not locked once teams/picks exist (see
    // leagues.ts's setLeagueType) - unlike draftType/rosterSlots, nothing
    // about this field is tied to already-recorded pick data, and a
    // commissioner may need to correct a wrong Sleeper-import guess
    // mid-season, which is exactly when guillotine status matters most.
    leagueType: v.optional(leagueTypeValidator),
    // Taxi squad size for a dynasty league (story 477) - read from Sleeper's
    // settings.taxi_slots on every roster sync, or set by hand. Taxi spots
    // don't count against rosterSlots. Absent means 0 (no taxi squad).
    taxiSlots: v.optional(v.number()),
    salaryCap: v.number(),
    scoring: scoringValidator,
    // TE-only reception bonus / 6pt-passing-TD toggle - both v.optional since
    // existing seasons rows predate this feature. Absent means "NONE"/false,
    // i.e. exactly the pre-feature behavior - see scoring.ts's
    // scoringConfigFromSeason, which every reader should go through rather
    // than assuming presence.
    teScoring: v.optional(teScoringValidator),
    sixPointPassTds: v.optional(v.boolean()),
    rosterSlots: rosterSlotsValidator,
    flexPositions: v.array(positionValidator),
    superflexPositions: v.array(positionValidator),
    // Sleeper/Yahoo mint a new league id each year, so these are correctly
    // season-scoped rather than durable across every season of a league.
    sleeperLeagueId: v.optional(v.string()),
    yahooLeagueKey: v.optional(v.string()),
    // ESPN, unlike Sleeper/Yahoo, keeps the same league id across seasons -
    // the ESPN season is this row's own `year`, not part of the id (see
    // convex/espn/league.ts). Public leagues only for now (no espn_s2/SWID
    // cookie support), so this alone is enough to read the league.
    espnLeagueId: v.optional(v.string()),
    // The league's own image on its linked provider - Sleeper's league
    // avatar or Yahoo's commissioner-uploaded logo (ESPN has none). Synced
    // with the roster sync (rosterSync.ts's updateSeasonWaiverSettings);
    // absent = no image, and the dashboard shows the league's initials.
    logoUrl: v.optional(v.string()),
    faabBudget: v.optional(v.number()),
    // Which waiver system this league actually uses - determines whether
    // infinileague's standings page shows remaining FAAB $ or waiver order
    // (see convex/infinileague/season/standings.ts). Provider-agnostic values, not raw
    // Sleeper's numeric waiver_type - set/refreshed by convex/sleeper/
    // league.ts's syncLeagueRoster on every sync (not just at connect time),
    // so a season connected before this field existed self-heals on its
    // next sync, and a mid-season commissioner change doesn't go stale.
    waiverType: v.optional(v.union(v.literal("faab"), v.literal("priority"))),
    // Sleeper's own waiver-clearing config (verified live against
    // api.sleeper.app/v1/league/{id}). Currently DEAD for eligibility
    // purposes - these fed a drop-derived Sleeper waiver-clear computation
    // that convex/infinileague/auction/eligibility.ts's header comment
    // explains was abandoned (real-world testing showed it undercounted the
    // real waiver pool); nothing reads these anymore. Still synced on every
    // convex/sleeper/league.ts roster sync (see rosterSync.ts's
    // updateSeasonWaiverSettings) - left as a self-healing no-op rather than
    // ripped out, in case a future need (e.g. a priority-waiver league where
    // real clear timing matters more) brings this back. Absent for a season
    // that's never synced this or isn't Sleeper-linked at all.
    waiverDayOfWeek: v.optional(v.number()),
    waiverClearDays: v.optional(v.number()),
    dailyWaivers: v.optional(v.boolean()),
    dailyWaiversHour: v.optional(v.number()),
    useKeepers: v.optional(v.boolean()),
    keeperRules: v.optional(keeperRulesValidator),
    // InfiniDraft's guided league setup (story 473): the step the
    // commissioner last reached, so leaving and coming back resumes there,
    // and when they finished it. A season with neither (every league from
    // before setup existed) is treated as set up. See
    // convex/infinidraft/draft/setup.ts.
    draftSetupStep: v.optional(v.string()),
    draftSetupCompletedAt: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("by_league_year", ["leagueId", "year"]),

  // A draft within a season - a season can have many (mock drafts) but at
  // most one with kind "real" (enforced by convex/infinidraft/draft/history.ts's season
  // creation, which always creates exactly one "real" draft alongside the
  // season). Auction-session config defaults from the season at creation but
  // can diverge (e.g. a mock testing a different cap) - though today's UI
  // only ever creates the one real draft.
  drafts: defineTable({
    seasonId: v.id("seasons"),
    kind: v.union(v.literal("mock"), v.literal("real")),
    name: v.string(),
    // Overrides seasons.draftType for this draft only - same
    // override-the-season-default pattern as salaryCap/rosterSlots below.
    // Only useful for a mock draft testing a different format than the
    // season's real one; today's UI never creates a second draft, so in
    // practice this is always absent and resolveDraftType falls through to
    // the season's own draftType.
    draftType: v.optional(draftTypeValidator),
    // Story 495: the owner's snake/linear strategy preset (which position
    // each round leans toward, built client-side from the roster in
    // src/lib/snakePresets.ts). The snake counterpart of an auction's
    // budget plan; feeds pick suggestions (story 471), never autopick.
    // Absent means not picked.
    snakeStrategy: v.optional(
      v.union(
        v.literal("balanced"),
        v.literal("heroRb"),
        v.literal("zeroRb"),
        v.literal("onesies"),
        v.literal("superflexHeavy"),
      ),
    ),
    salaryCap: v.optional(v.number()),
    rosterSlots: v.optional(rosterSlotsValidator),
    flexPositions: v.optional(v.array(positionValidator)),
    superflexPositions: v.optional(v.array(positionValidator)),
    // Meaningless outside a live auction.
    nominationOrder: v.optional(v.array(v.id("seasonTeams"))),
    nominationOrderMode: v.optional(
      v.union(v.literal("linear"), v.literal("snake")),
    ),
    // A real snake/linear draft's round-1 pick order (SNAKE_DRAFT.md §3.1) -
    // the counterpart to nominationOrder above, kept as its own field rather
    // than reusing that one even though the underlying rotation math is
    // shared (convex/infinidraft/draft/pickOrder.ts's stepPickOrder): nominationOrder is
    // documented (see nominate() in picks.ts) as only ever a suggestion the
    // host can override anytime, whereas a snake draft's order is meant to
    // be closer to authoritative. "linear" here means a straight round-robin
    // with no direction bounce (see draftType.ts's DraftType) - distinct
    // from nominationOrderMode's own "linear", which is the same concept
    // applied to auction's nomination suggestion instead of a real pick
    // order. Seeded once, pre-draft (randomized or manually set - see
    // SNAKE_DRAFT.md §3.1's open question on a "randomize" action);
    // meaningless for an auction-type draft.
    draftOrder: v.optional(v.array(v.id("seasonTeams"))),
    // Rounds (1-indexed) where the natural snake bounce is additionally
    // reversed - {3} alone reproduces classic 3rd-round reversal
    // (SNAKE_DRAFT.md §10). Absent/empty means plain snake. Meaningless for
    // "linear" (no bounce to reverse) or auction drafts.
    reversalRounds: v.optional(v.array(v.number())),
    status: v.union(
      v.literal("pre_draft"),
      v.literal("in_progress"),
      v.literal("complete"),
    ),
    // When the draft started (story 490: its set start time, its first
    // non-keeper pick, or a live-synced platform's start - see
    // convex/infinidraft/draft/lifecycle.ts). `status` above is still derived (see
    // convex/infinidraft/draft/status.ts's syncDraftStatus) but now as a function of
    // this field plus roster fullness, NOT of raw pick count - a keeper
    // added before the draft starts must not flip status away from
    // "pre_draft", since keepers are just draftPicks rows with isKeeper: true.
    startedAt: v.optional(v.number()),
    // Story 492: the commissioner ended the draft early with empty spots
    // (End draft in Options). While set, status is "complete" whatever the
    // roster count. endedAtSequence is the highest pick sequence at the
    // end, so Reopen can tell whether a pick was added after (only a
    // live-synced platform pick can be; in-app picks are refused).
    endedAt: v.optional(v.number()),
    endedAtSequence: v.optional(v.number()),
    // What started it. A "first_pick" start goes back to not started if
    // that pick is taken back with no other real pick left (see
    // lifecycle.ts's revertFirstPickStartIfEmpty).
    startedBy: v.optional(
      v.union(
        v.literal("scheduled"),
        v.literal("first_pick"),
        v.literal("platform"),
      ),
    ),
    // The draft's set start time (setup or Options), and the scheduled job
    // that starts it then - see lifecycle.ts's setDraftStartTime. Absent
    // means no set time: the first non-keeper pick starts it. Kept after
    // the start as the record of the planned time; the job id is cleared.
    scheduledStartAt: v.optional(v.number()),
    scheduledStartJobId: v.optional(v.id("_scheduled_functions")),
    // How this draft's picks got into the database when they weren't run
    // through this app's own live auction - absent means a real in-app
    // draft (or a season with no history at all yet). Set by
    // convex/leagues.ts's importPreviousSeasonHistory ("sleeper"/"yahoo")
    // and convex/infinidraft/draft/manualHistory.ts's setManualPreviousSeasonResults
    // ("manual"). Distinguishes which historical seasons the manual-entry
    // edit UI is allowed to touch (only "manual" today - see
    // manualHistory.ts) from a real draft's history, which should never be
    // silently overwritten this way.
    historySource: v.optional(
      v.union(v.literal("sleeper"), v.literal("yahoo"), v.literal("manual")),
    ),
    // Live sync from an in-progress Sleeper auction draft (see convex/
    // sleeper/draftSync.ts) - distinct from historySource, which only ever
    // describes a past, already-completed import. sleeperDraftId is the
    // specific Sleeper draft this real draft is mirroring, resolved
    // automatically from seasons.sleeperLeagueId at link time rather than
    // pasted in by the user. sleeperSyncEnabled is the master on/off switch
    // the poller re-reads every hop; sleeperSyncGeneration is bumped on
    // every (re)enable so a stale poll chain (from a prior enable/disable
    // cycle) recognizes it's superseded and stops instead of running
    // alongside a fresh chain. sleeperLastSyncedAt/sleeperSyncError(Count)
    // drive the UI's live status readout and the auto-disable-after-
    // repeated-failures behavior. sleeperDraftScheduledAt (Sleeper's own
    // start_time) is cached independently of sleeperSyncEnabled -
    // fetchSleeperDraftSchedule refreshes it just from a Sleeper league
    // link, pre-draft, so the host can see the scheduled time on the
    // Dashboard/Settings/Draft tab without turning live sync on.
    sleeperDraftId: v.optional(v.string()),
    sleeperDraftScheduledAt: v.optional(v.number()),
    sleeperSyncEnabled: v.optional(v.boolean()),
    sleeperSyncGeneration: v.optional(v.number()),
    // Deprecated - superseded by the draftSyncStatus table below. Left
    // declared (rather than removed) so any doc that still carries a stale
    // value from before that split stays schema-valid; nothing writes these
    // three anymore. Do NOT resume writing to them - see draftSyncStatus's
    // comment for why they moved off this document.
    sleeperLastSyncedAt: v.optional(v.number()),
    sleeperSyncError: v.optional(v.string()),
    sleeperSyncErrorCount: v.optional(v.number()),
    // Yahoo counterpart to sleeperSyncEnabled/sleeperSyncGeneration above -
    // see convex/infinidraft/yahoo/draftSync.ts. No yahooDraftId/
    // yahooDraftScheduledAt equivalents: unlike Sleeper (which needs a
    // separate draft_id resolved from the league), Yahoo's draft resource is
    // addressed directly via seasons.yahooLeagueKey, and there's no
    // confirmed Yahoo field for a scheduled start time to cache (the
    // pre-emptive "auto-start ahead of scheduled time" feature Sleeper's
    // sync has isn't replicated for Yahoo - v1 starts reactively once
    // Yahoo's own draft_status leaves "predraft" instead).
    yahooSyncEnabled: v.optional(v.boolean()),
    yahooSyncGeneration: v.optional(v.number()),
    // Pick clock settings for a snake/linear draft (story 458) - absent
    // means the clock is off, which is also every draft's default. Edited
    // pre-draft only, like the rest of the draft settings. pickSeconds of 8
    // hours or more is a slow draft; the overnight pause (Eastern time,
    // minutes after midnight) only applies to a slow draft and is kept but
    // ignored on a shorter clock. The live countdown itself lives in
    // draftClocks below, not here. Auction drafts ignore this (their clock
    // is a separate story).
    pickClock: v.optional(
      v.object({
        enabled: v.boolean(),
        pickSeconds: v.number(),
        overnightPause: v.boolean(),
        pauseStartMinute: v.number(),
        pauseEndMinute: v.number(),
      }),
    ),
    createdAt: v.number(),
  })
    .index("by_season_kind", ["seasonId", "kind"])
    .index("by_season_status", ["seasonId", "status"]),

  // Live-sync heartbeat, split out of `drafts` itself: convex/sleeper/
  // draftSync.ts's poll chain writes lastSyncedAt/syncError every ~3s while
  // a live Sleeper sync is running, whether or not a new pick came in. That
  // used to patch the `drafts` document directly - since virtually every
  // Draft Room query (getDraftBoard, listDraftPicks, listSeasons, etc, via
  // requireDraftOwner/requireRealDraft) reads that same document, every
  // heartbeat write invalidated and forced a full recompute of ALL of them,
  // for every subscribed client, every 3 seconds - the actual cause of one
  // live-synced snake draft reading 2.42GB in a single session. Isolating
  // this high-churn heartbeat here (same pattern the Convex guidelines call
  // for: separate high-churn operational data from stable profile data)
  // means writing it only invalidates readers of THIS document - just
  // convex/sleeper/draftSync.ts's own getSyncStatus - leaving the expensive
  // queries to recompute only when something they actually depend on
  // (draftPicks, draftValues, drafts' own rarely-written fields) changes.
  draftSyncStatus: defineTable({
    draftId: v.id("drafts"),
    lastSyncedAt: v.optional(v.number()),
    syncError: v.optional(v.string()),
    syncErrorCount: v.optional(v.number()),
  }).index("by_draft", ["draftId"]),

  // The live snake/linear pick clock (story 458), at most one row per draft,
  // present only while a clock is actually running, paused or expired for
  // the team on the clock. Kept off `drafts` for the same reason as
  // draftSyncStatus above: it changes on every pick and at every overnight
  // pause edge, and almost every Draft Room query reads the drafts doc.
  // turnKey ("round:pickInRound") is the slot this clock is timing; a pick,
  // undo or correction that moves the next open slot starts a fresh clock.
  // generation is bumped on every write, and the one scheduled job
  // (scheduledJobId, due at nextTransitionAt) carries the generation it was
  // scheduled for, so a job left over from before a pick, pause or undo
  // sees it's stale and does nothing. Clients count down from
  // state.endsAt against server time - nothing writes once per second.
  draftClocks: defineTable({
    draftId: v.id("drafts"),
    turnKey: v.string(),
    pickMs: v.number(),
    generation: v.number(),
    state: v.union(
      v.object({
        status: v.literal("running"),
        runningSince: v.number(),
        endsAt: v.number(),
      }),
      v.object({
        status: v.literal("paused"),
        reason: v.literal("overnight"),
        remainingMs: v.number(),
        resumesAt: v.number(),
      }),
      v.object({
        status: v.literal("paused"),
        reason: v.literal("commissioner"),
        remainingMs: v.number(),
      }),
      v.object({
        status: v.literal("expired"),
        expiredAt: v.number(),
      }),
    ),
    nextTransitionAt: v.optional(v.number()),
    scheduledJobId: v.optional(v.id("_scheduled_functions")),
    // The team on the clock is on autopick (story 459): this turn runs a
    // short clock (pickClock.ts's AUTOPICK_TURN_MS) and autopicks when it
    // ends. Absent on clocks from before autopick, which means false.
    autopick: v.optional(v.boolean()),
    updatedAt: v.number(),
  }).index("by_draft", ["draftId"]),

  // Teams on autopick in a snake/linear draft (story 459), one row per
  // team that's on it - absence means off. A team goes on autopick when
  // its pick clock runs out ("missed") or when the host turns it on
  // ("host"), and stays on until the host turns it off or makes a pick for
  // it (the manager is back). Kept off `drafts` for the same reason as
  // draftClocks: it changes mid-draft and almost every Draft Room query
  // reads the drafts doc.
  draftAutopickTeams: defineTable({
    draftId: v.id("drafts"),
    teamId: v.id("seasonTeams"),
    reason: v.union(v.literal("missed"), v.literal("host")),
    since: v.number(),
  }).index("by_draft_team", ["draftId", "teamId"]),

  // The season's durable team roster - one table shared by every draft in
  // the season (mock or real), so mocks can't diverge in team count/shape.
  // Includes the owner's own team (isSelf: true) - keeping "me" as a real row
  // makes budget math and the League tab symmetric across every team instead
  // of special-casing one.
  seasonTeams: defineTable({
    seasonId: v.id("seasons"),
    name: v.string(),
    isSelf: v.boolean(),
    order: v.number(),
    createdAt: v.number(),
    // Overrides seasons.salaryCap for this team only - absent means this
    // team just uses the league default.
    salaryCapOverride: v.optional(v.number()),
    // Links this team to a real Sleeper roster/owner once seasons.
    // sleeperLeagueId is set - see convex/sleeper/league.ts's syncLeagueRoster
    // and the team-mapping step in Settings. Absent means unmapped.
    sleeperRosterId: v.optional(v.string()),
    sleeperOwnerId: v.optional(v.string()),
    // Yahoo equivalent of sleeperRosterId - see convex/infinidraft/yahoo/league.ts's
    // syncYahooLeagueRoster.
    yahooTeamKey: v.optional(v.string()),
    // ESPN equivalent - the team's numeric id within its ESPN league,
    // stringified (see convex/espn/league.ts's syncEspnLeagueRoster).
    espnTeamId: v.optional(v.string()),
    // The team's logo/avatar image URL on its linked provider, synced with
    // the roster (see rosterSync.ts's replaceRosterForTeam): Sleeper's custom
    // team avatar, else the owner's account avatar; ESPN's team logo (not
    // its own uploads, which need an ESPN sign-in to load); Yahoo's team
    // logo. Absent until the first sync, or when the provider has none -
    // infinileague then shows the team's initials.
    logoUrl: v.optional(v.string()),
    // In-season FAAB spent so far, synced from the linked provider roster -
    // defaults to 0 until the first sync. InfiniFaab reads it only when the
    // league mirrors FAAB on the platform (faAuctionSettings.faabMode).
    faabSpent: v.optional(v.number()),
    // Overrides seasons.faabBudget for this team only.
    faabBudgetOverride: v.optional(v.number()),
    // Current-season standings, synced from the linked provider for every
    // team in one write (rosterSync.ts's writeSeasonStandings) - powers
    // convex/infinileague/season/standings.ts. All absent
    // until the first sync, same as faabSpent. pointsFor/pointsAgainst are
    // real decimal totals (provider APIs commonly split whole/hundredths
    // internally - already combined by the time it lands here).
    wins: v.optional(v.number()),
    losses: v.optional(v.number()),
    ties: v.optional(v.number()),
    pointsFor: v.optional(v.number()),
    pointsAgainst: v.optional(v.number()),
    // The provider's waiver priority as of the last sync - lower means
    // higher priority (1 = first). Sleeper and Yahoo report it for every
    // league; ESPN only for a priority league.
    waiverPosition: v.optional(v.number()),
    // InfiniFaab's own waiver order (1 = first) - the spot a team applies to
    // a tied auction (convex/infinileague/auction/waiverOrder.ts). Seeded
    // from waiverPosition when the auction is turned on, then owned here:
    // later provider syncs never overwrite it, since on Yahoo nobody claims
    // waivers and the provider's order never moves. A win on an applied
    // waiver sends the winner to the bottom.
    auctionWaiverPosition: v.optional(v.number()),
  }).index("by_season", ["seasonId"]),

  // One team's currently-rostered players, synced from whichever provider
  // this season is linked to (convex/sleeper/league.ts's syncLeagueRoster,
  // convex/infinidraft/yahoo/league.ts's syncYahooLeagueRoster, or
  // convex/espn/league.ts's syncEspnLeagueRoster) - provider-agnostic by
  // design, since the only consumer (convex/lib/faab.ts) only ever
  // needs "which fpids does this team currently have," never which provider
  // synced them. Diffed per team on each sync (convex/rosterSync.ts's
  // replaceRosterForTeam): players gone from the team are deleted, new ones
  // inserted, a changed reserve flag patched, and unchanged rows left alone
  // - InfiniFaab syncs auction leagues every 30 minutes and before each
  // close (convex/infinileague/auction/platformSync.ts), and rewriting every
  // row re-ran every screen that reads rosters (story 145).
  // syncedAt: when this row was last written (inserted or patched), not
  // when the team last synced - an unchanged row keeps its old value. The
  // team's last sync time lives in rosterSyncs below.
  // reserve: the player sits in a slot that doesn't count against the
  // roster limit on the provider - Yahoo's IR/IR+/NA, Sleeper's IR and taxi,
  // ESPN's IR (the same slots each provider's settings mapping leaves out of
  // seasons.rosterSlots). Absent means an active spot, or a sync from before
  // the field existed. InfiniFaab's drop check (auction/dropList.ts) reads it.
  rosterPlayers: defineTable({
    seasonId: v.id("seasons"),
    teamId: v.id("seasonTeams"),
    fpid: v.number(),
    syncedAt: v.number(),
    reserve: v.optional(v.boolean()),
    // The reserve player sits on the taxi squad, not IR (Sleeper's
    // roster.taxi) - story 477's dynasty rosters tell the two apart.
    // Always set alongside reserve: true. Absent means not taxi.
    taxi: v.optional(v.boolean()),
  })
    .index("by_season", ["seasonId"])
    .index("by_team", ["teamId"])
    // One player's row in one season - InfiniFaab's "is he rostered" check
    // (auction/eligibility.ts's isFpidEligible), so a bid reads
    // one row instead of the whole league's rosters.
    .index("by_season_fpid", ["seasonId", "fpid"]),

  // When each team's roster last synced from its provider - one row per
  // team, written by every replaceRosterForTeam (convex/rosterSync.ts)
  // whether or not any player changed. infinileague's getRosterSyncStatus
  // reads it to decide when rosters are stale. Kept out of seasonTeams on
  // purpose: a write there every 30 minutes would re-run every screen that
  // reads the league's teams (story 145).
  rosterSyncs: defineTable({
    seasonId: v.id("seasons"),
    teamId: v.id("seasonTeams"),
    syncedAt: v.number(),
  })
    .index("by_season", ["seasonId"])
    .index("by_team", ["teamId"]),

  // A shareable link the commissioner hands to the real person who runs a
  // seasonTeam - infinifaab's whole onboarding mechanism (see convex/
  // infinileague/auction/invites.ts). Reusable (no maxUses): more than one
  // person can redeem the same link as co-owners of a team (see
  // leagueTeamMembers below). Regenerating an invite revokes the old row
  // (sets revokedAt) and inserts a fresh one rather than mutating token in
  // place, so an already-shared old link visibly stops working instead of
  // silently starting to point somewhere new.
  leagueTeamInvites: defineTable({
    seasonId: v.id("seasons"),
    teamId: v.id("seasonTeams"),
    token: v.string(),
    createdByUserId: v.id("users"),
    createdAt: v.number(),
    revokedAt: v.optional(v.number()),
  })
    .index("by_token", ["token"])
    .index("by_team", ["teamId"]),

  // One row per (real person, team) - the membership table that lets a
  // non-commissioner user access infinifaab at all. A team can have more
  // than one row (co-owners). seasonId is denormalized from teamId's own
  // seasonTeams row so requireSeasonParticipant (convex/lib/access.ts) can
  // look up "does this user belong to any team in this season" with a
  // single indexed query instead of joining through seasonTeams for every
  // row - same "duplicate a stable field for a cheap lookup" tradeoff
  // seasonTeams.sleeperOwnerId already makes.
  leagueTeamMembers: defineTable({
    seasonId: v.id("seasons"),
    teamId: v.id("seasonTeams"),
    userId: v.id("users"),
    joinedAt: v.number(),
  })
    .index("by_team_user", ["teamId", "userId"])
    .index("by_season_user", ["seasonId", "userId"])
    .index("by_user", ["userId"]),

  // infiniyoffs' one shareable link per season (convex/infiniyoffs/
  // members.ts): whoever opens it picks their team, or just watches. Same
  // regenerate-revokes-the-old-row convention as leagueTeamInvites.
  yoffsLeagueInvites: defineTable({
    seasonId: v.id("seasons"),
    token: v.string(),
    createdByUserId: v.id("users"),
    createdAt: v.number(),
    revokedAt: v.optional(v.number()),
  })
    .index("by_token", ["token"])
    .index("by_season", ["seasonId"]),

  // One row per (season, person) who joined infiniyoffs through the league
  // link - teamId absent = watching. infiniyoffs-only on purpose: unlike
  // leagueTeamMembers, a self-claimed team grants nothing in infinifaab.
  yoffsMembers: defineTable({
    seasonId: v.id("seasons"),
    userId: v.id("users"),
    teamId: v.optional(v.id("seasonTeams")),
    joinedAt: v.number(),
  })
    .index("by_season_user", ["seasonId", "userId"])
    .index("by_season", ["seasonId"])
    .index("by_user", ["userId"]),

  // A shareable link the league owner hands to a co-manager - infinidraft's
  // "invite a co-manager" feature (convex/infinidraft/sharing/invites.ts).
  // Whole-league in scope (unlike leagueTeamInvites above, which is scoped
  // to one team) - redeeming grants owner-equivalent access to every season
  // of this league, current and future (see leagueCollaborators below and
  // requireSeasonOwner in convex/lib/access.ts, which honors it the same as
  // ownerId). Same regenerate-revokes-the-old-row convention as
  // leagueTeamInvites, for the same reason.
  leagueInvites: defineTable({
    leagueId: v.id("leagues"),
    token: v.string(),
    createdByUserId: v.id("users"),
    createdAt: v.number(),
    revokedAt: v.optional(v.number()),
  })
    .index("by_token", ["token"])
    .index("by_league", ["leagueId"]),

  // One row per (league, co-manager) - grants that user the same access as
  // league.ownerId everywhere requireSeasonOwner (convex/lib/access.ts) is
  // the gate, i.e. full read/write on the league, not just one team (that
  // narrower per-team grant is leagueTeamMembers above, infinifaab-specific).
  // Only the real owner can create/revoke invites or remove a collaborator
  // (see requireLeagueOwner) - a collaborator can act as the owner
  // everywhere else, but can't grant that same access to someone new.
  leagueCollaborators: defineTable({
    leagueId: v.id("leagues"),
    userId: v.id("users"),
    invitedByUserId: v.id("users"),
    joinedAt: v.number(),
  })
    .index("by_league_user", ["leagueId", "userId"])
    .index("by_user", ["userId"]),

  // One row per real-world NFL game per week, synced from Tank01's weekly
  // schedule (convex/tank01/schedule.ts) - the one piece of "when does this
  // player's own game happen" context infinifaab's Sleeper bid-eligibility
  // now directly depends on: kickoffAt gates rule 1's always-open weekly
  // cycle and a dropped player's pin-to-weekly check (see convex/
  // infinileague/auction/eligibility.ts and drops.ts).
  // estimatedEndAt (kickoff + a fixed ~3.5h game-length approximation -
  // Tank01's schedule endpoint gives kickoff only, not a real final-whistle
  // timestamp) is otherwise unused today, kept from an earlier abandoned
  // approach (see eligibility.ts's header comment) in case a future need
  // for a real game-end signal brings it back. Replace-all-on-sync per
  // (season, week), same pattern rosterPlayers uses.
  nflGames: defineTable({
    season: v.string(),
    week: v.string(),
    homeTeam: v.string(),
    awayTeam: v.string(),
    kickoffAt: v.number(),
    estimatedEndAt: v.number(),
  }).index("by_season_week", ["season", "week"]),

  // Live in-game fantasy points for one (season, week) - a single wide
  // document, not a row per player, rewritten whole by the 2-minute poll
  // in convex/sleeper/livePoints.ts while any game is live (one write per
  // poll that changed anything, and one read for the Players tab's board).
  // Display-only: playerPoints/playerSeasonStats (daily sync) stay the
  // source of truth for everything else. `players` only holds players
  // who've actually played so far (Sleeper's gp > 0), and is an array
  // rather than an fpid-keyed object to stay clear of Convex's per-object
  // field limit. rec/passTd are the only stats bonusPoints needs (TE
  // premium, 6pt passing TDs); ptsAllow/ydsAllow (DST only) feed
  // infinileague's live DST projection. Pruned by the daily sync once the
  // NFL week moves on (see fetchAllData.ts).
  liveWeekPoints: defineTable({
    season: v.string(),
    week: v.string(),
    updatedAt: v.number(),
    players: v.array(
      v.object({
        fpid: v.number(),
        position: positionValidator,
        ptsStd: v.number(),
        ptsHalf: v.number(),
        ptsPpr: v.number(),
        rec: v.number(),
        passTd: v.number(),
        ptsAllow: v.optional(v.number()),
        ydsAllow: v.optional(v.number()),
        // QB/RB/WR/TE: NFL team and the week's opportunity stats so far
        // (sleeper/livePoints.ts's USAGE_STATS) - the Players tab's actual
        // usage score once the game is final.
        team: v.optional(v.string()),
        usageStats: v.optional(v.record(v.string(), v.number())),
      }),
    ),
    // Per-team game status from ESPN's scoreboard (see lib/liveGames.ts),
    // written by the same poll - powers infinileague's Matchup tab live
    // projections and game clocks. Optional: absent on documents written
    // before this field existed, or when ESPN's fetch failed on every poll
    // so far (game status is best-effort, points never wait on it).
    games: v.optional(v.array(liveGameValidator)),
  }).index("by_season_week", ["season", "week"]),

  // The eligibility source of truth for infinifaab's whole Players board on
  // a YAHOO-linked season only now - a row exists only while a player is
  // still on waivers there (convex/infinidraft/yahoo/waivers.ts polls
  // Yahoo's own status=W filter directly, which has no exposed clear-time
  // field to give us - "still returned by the most recent poll" IS the
  // eligibility signal). Sleeper eligibility is computed entirely
  // differently now (see convex/infinileague/auction/eligibility.ts) and
  // never writes here. clearsAt is consequently vestigial - it was only
  // ever populated by a now-deleted Sleeper drop-derived computation (see
  // that eligibility.ts file's header comment for why that approach was
  // abandoned) and Yahoo's own sync has never set it - left in place
  // (harmless, always undefined in practice) rather than migrating it out
  // for a field with no real cost to leaving alone. Refreshed on its own
  // frequent cron (see convex/crons.ts) - tighter than rosterPlayers'
  // cadence, since a stale read here risks declaring an
  // auction winner for a player someone already grabbed for real.
  waiverPlayers: defineTable({
    seasonId: v.id("seasons"),
    fpid: v.number(),
    clearsAt: v.optional(v.number()),
    syncedAt: v.number(),
  })
    .index("by_season_fpid", ["seasonId", "fpid"]),

  // Per-season auction configuration, set by the commissioner in
  // infinifaab's Settings tab (convex/infinileague/auction/*) - absent
  // entirely means the feature has never been turned on for this season.
  // tieBreakMode is the retired per-league tie setting, no longer read or
  // written: every league uses one tie rule now (first bid wins, with a
  // waiver option - convex/infinileague/auction/ranking.ts). Kept optional
  // only so existing rows still validate.
  // dropDelayDays: a player dropped on day N joins day N+dropDelayDays's
  // daily run (see convex/infinileague/auction/drops.ts) - optional, read
  // with a `?? 1` fallback (DEFAULT_SETTINGS). dropCycleDurationHours is
  // the retired per-player drop window's length, no longer read or written;
  // kept only so existing rows still validate.
  // faabMode: where a team's remaining FAAB comes from (convex/lib/
  // faabLedger.ts). "infinifaab" - InfiniFaab's ledger is the only record
  // (platform FAAB off, the Yahoo default); "mirrored" - the platform keeps
  // FAAB too, and the ledger only covers awards it hasn't caught up to yet.
  // Optional, read with a "infinifaab" fallback (DEFAULT_FAAB_MODE). Set by
  // the setup flow from the settings check.
  faAuctionSettings: defineTable({
    seasonId: v.id("seasons"),
    enabled: v.boolean(),
    closeWeekday: v.number(),
    closeHour: v.number(),
    closeMinute: v.number(),
    timeZone: v.string(),
    minIncrement: v.number(),
    startingBid: v.number(),
    antiSnipeMinutes: v.number(),
    tieBreakMode: v.optional(v.union(v.literal("earliest"), v.literal("waiverOrder"))),
    dropCycleDurationHours: v.optional(v.number()),
    dropDelayDays: v.optional(v.number()),
    faabMode: v.optional(v.union(v.literal("infinifaab"), v.literal("mirrored"))),
    // Whether the commissioner can record FAAB traded between teams
    // (infinileague/auction/faabTrades.ts). Unset reads as off.
    faabTradesAllowed: v.optional(v.boolean()),
    // When the commissioner last turned the auction on (settings.ts). Yahoo
    // waiver claims from before it are history, not claims to undo (story
    // 210, moveChecks.ts). Unset on leagues turned on before it existed.
    enabledAt: v.optional(v.number()),
    // Story 120, the season calendar (lib/seasonCalendar.ts). All optional:
    // a league that never set them runs from the moment the auction is on,
    // all season, with every team able to bid - exactly as before.
    // When bidding opens (no weekly run starts before it).
    biddingOpensAt: v.optional(v.number()),
    // When bidding stops: no run that would close after it starts, and
    // open runs are pulled in to close by it. Kind and week say how the
    // commissioner picked it (end of the regular season or the playoffs,
    // as the last NFL week counted, a date, or "none": doesn't stop).
    // No kind is the default (story 279): when the league's season ends on
    // the platform, playoffs included. calendar.ts's
    // applyPlatformSeasonEnd keeps biddingStopsAt in step with the
    // platform's end as each sync reads it, and leaves it unset (no stop)
    // until a read gives one.
    biddingStopsAt: v.optional(v.number()),
    biddingStopKind: v.optional(
      v.union(
        v.literal("regularSeason"),
        v.literal("playoffs"),
        v.literal("date"),
        v.literal("none"),
      ),
    ),
    biddingStopWeek: v.optional(v.number()),
    // Commissioner pause: no new runs start; open runs finish as scheduled.
    runsPaused: v.optional(v.boolean()),
    runsPausedAt: v.optional(v.number()),
    // Whether teams out of the playoffs can still bid (absent = they can).
    // eliminatedTeamIds is refreshed from the platform's playoff bracket
    // (calendar.ts's refreshPlayoffEliminations) only while this is false.
    eliminatedTeamsCanBid: v.optional(v.boolean()),
    eliminatedTeamIds: v.optional(v.array(v.id("seasonTeams"))),
    // Story 88, the commissioner setup flow (infinileague/auction/setup.ts).
    // Kept here so any device picks up where the commissioner stopped.
    // step: the step to pick up on (2-6; step 1, connecting the league, is
    // done before setup starts). handChecks: settings InfiniFaab can't read
    // that the commissioner confirmed by hand, by the settings check's key
    // (lib/waiverSettingsCheck.ts), with when. completedAt: when setup
    // turned the auction on.
    setup: v.optional(
      v.object({
        step: v.optional(v.number()),
        handChecks: v.optional(v.array(v.object({ key: v.string(), at: v.number() }))),
        completedAt: v.optional(v.number()),
      }),
    ),
  }).index("by_season", ["seasonId"]),

  // A bidding window scoped by `type`: "weekly" is the always-on recurring
  // cycle (one per season, membership computed dynamically by
  // eligibility.ts - never a fixed player list); "daily", "playerDrop" and
  // "manual" are dedicated cycles scoped to a fixed, explicit set of fpids
  // (see faAuctionFpidCycles below), created respectively by a detected
  // drop (infinileague/auction/drops.ts) or a
  // commissioner (cycles.ts's startManualAuctionCycle). Multiple cycles can
  // be open at once per season now (one weekly + any number of dedicated),
  // but a given fpid can only ever be scoped to one open cycle at a time -
  // enforced via faAuctionFpidCycles, not by anything on this table itself.
  // convex/infinileague/auction/cycles.ts's ensureAuctionCycles creates the
  // next weekly cycle whenever a season with faAuctionSettings.enabled has
  // no open, non-expired one. closeJobId is the convex/scheduler id for the
  // precise close call (internal.infinileague.auction.platformSync.
  // closeCycleWithSync, which syncs the platform and then runs cycles.ts's
  // closeCycle) -
  // stored so an anti-snipe extension (convex/infinileague/auction/bids.ts's
  // placeBid) can cancel and reschedule it at the new closesAt.
  //
  // "daily" is one day's run for every player dropped into it (see
  // convex/infinileague/auction/drops.ts) - `runDate` ("2026-12-11", the
  // run's day in the auction's time zone) identifies it, since anti-snipe
  // can move closesAt. "playerDrop" is the retired one-window-per-dropped-
  // player cycle, kept for existing rows.
  //
  // `type` is v.optional for existing rows predating this field - a one-off
  // migration mutation backfills every row to "weekly" (the only type that
  // existed before), after which this should be tightened to required.
  faAuctionCycles: defineTable({
    seasonId: v.id("seasons"),
    type: v.optional(
      v.union(
        v.literal("weekly"),
        v.literal("daily"),
        v.literal("playerDrop"),
        v.literal("manual"),
      ),
    ),
    runDate: v.optional(v.string()),
    opensAt: v.number(),
    closesAt: v.number(),
    status: v.union(v.literal("open"), v.literal("closed")),
    closeJobId: v.optional(v.id("_scheduled_functions")),
    // The run report's waiver order change (team ids, first to last), set
    // by closeCycle only when a win on waiver moved the order in this run.
    waiverOrderBefore: v.optional(v.array(v.id("seasonTeams"))),
    waiverOrderAfter: v.optional(v.array(v.id("seasonTeams"))),
    // Commissioner-only notes from closeCycle, e.g. a tie a team couldn't
    // answer with a waiver because it had no waiver position.
    warnings: v.optional(v.array(v.string())),
    // Set by closeCycle when the league is linked to a platform and the
    // sync right before close didn't work (faAuctionPlatformSync below) -
    // its results are "rosters not confirmed". Absent means confirmed, or
    // a league with no platform to confirm against.
    rostersUnconfirmed: v.optional(v.boolean()),
    // Story 89: the earliest resolvedFinishBy among this run's wins - when
    // the commissioner's first move on the platform is due. Set by
    // closeCycle; absent with no wins or no platform timing rules.
    finishBy: v.optional(v.number()),
  })
    .index("by_season_status", ["seasonId", "status"])
    .index("by_season_type_status", ["seasonId", "type", "status"]),

  // One row per auction season: how InfiniFaab's own platform sync is going
  // (convex/infinileague/auction/platformSync.ts) - the scheduled roster
  // sync and the sync right before every close. lastSyncedAt is the last
  // sync that worked (Settings shows it); failingSince is set by the first
  // failure after that and cleared by the next success (the commissioner's
  // Dashboard notice, and closeCycle's "rosters not confirmed").
  // lastError is the provider's message, kept for debugging and never
  // sent to the app.
  faAuctionPlatformSync: defineTable({
    seasonId: v.id("seasons"),
    lastSyncedAt: v.optional(v.number()),
    lastAttemptAt: v.number(),
    failingSince: v.optional(v.number()),
    lastError: v.optional(v.string()),
  }).index("by_season", ["seasonId"]),

  // One row per auction season: the league's waiver settings as last read
  // from its platform (story 86's settings check - lib/
  // waiverSettingsCheck.ts compares them to the recommendations on every
  // read). Written by InfiniFaab's platform sync and the settings-only read
  // when a run opens (infinileague/auction/settingsCheck.ts), and only when
  // a value changed - readAt is when they were first read as they are now,
  // not the last sync (faAuctionPlatformSync has that).
  faPlatformWaiverSettings: defineTable({
    seasonId: v.id("seasons"),
    provider: waiverProviderValidator,
    readings: waiverReadingsValidator,
    readAt: v.number(),
  }).index("by_season", ["seasonId"]),
  // One row per (auction season, scheduled job): how each of InfiniFaab's
  // background jobs last went for that league (story 112, convex/
  // infinileague/auction/jobHealth.ts). Jobs: "rosterSync" (platformSync.ts,
  // scheduled and pre-close), "close" (a run's scheduled close), "dropDetection"
  // (drops.ts), "waiverRefresh" (waiverSync.ts, Yahoo) and "cycleBackstop"
  // (cycles.ts's ensureAuctionCycles). failingSince is set by the first
  // failure after a success and cleared by the next success; only failing
  // rows sit in the failing indexes' range, so the admin view and the
  // commissioner's Dashboard read just those, and a routine success never
  // re-runs them. lastError is the raw message, for the admin view only -
  // commissioners get a plain sentence per job. cycleId: the run whose
  // close failed ("close" only).
  faAuctionJobHealth: defineTable({
    seasonId: v.id("seasons"),
    job: v.union(
      v.literal("rosterSync"),
      v.literal("close"),
      v.literal("dropDetection"),
      v.literal("waiverRefresh"),
      v.literal("cycleBackstop"),
    ),
    lastSuccessAt: v.optional(v.number()),
    lastErrorAt: v.optional(v.number()),
    lastError: v.optional(v.string()),
    failingSince: v.optional(v.number()),
    // Failures in a row since the last success (0 or absent when healthy).
    consecutiveFailures: v.optional(v.number()),
    cycleId: v.optional(v.id("faAuctionCycles")),
  })
    .index("by_season_job", ["seasonId", "job"])
    .index("by_season_failing", ["seasonId", "failingSince"])
    .index("by_failing", ["failingSince"]),

  // The exclusivity lock pinning an fpid to one open cycle: a row exists
  // here IF AND ONLY IF that fpid is currently scoped to a specific open
  // cycle - a daily run or manual cycle (fixed player lists), or the weekly
  // cycle for a dropped player pinned there (drops.ts - the weekly cycle's
  // own membership is otherwise dynamic, computed by eligibility.ts).
  // Inserted transactionally when the fpid is scoped and deleted
  // transactionally when that cycle closes (cycles.ts's closeCycleHandler),
  // whatever the outcome. This table is what lets eligibility.ts
  // and cycles.ts answer "is fpid X already locked to a cycle" (by_season_fpid),
  // "which fpids does cycle Y own" (by_cycle), and "every locked fpid this
  // season" (by_season) as single indexed lookups instead of scanning every
  // open cycle.
  // carriedOver: the player's win failed at close for lack of a drop and
  // he was moved into this run (closeCycle). On a league with a waiver
  // sync (Yahoo), he stays only while the platform still shows him on
  // waivers - replaceWaiverPlayersForSeason takes him out otherwise
  // (by_season_carried).
  faAuctionFpidCycles: defineTable({
    seasonId: v.id("seasons"),
    fpid: v.number(),
    cycleId: v.id("faAuctionCycles"),
    carriedOver: v.optional(v.boolean()),
    // When the platform shows the player dropped (drops.ts) - the start of
    // the player's waiver period there, for the run's finish-by time
    // (story 89). Absent on carried-over wins, manual runs and rows from
    // before it existed.
    droppedAt: v.optional(v.number()),
  })
    .index("by_season_fpid", ["seasonId", "fpid"])
    .index("by_cycle", ["cycleId"])
    .index("by_season_carried", ["seasonId", "carriedOver"]),

  // Idempotency log for infinileague/auction/drops.ts's drop detection (runs
  // every 20 min, re-fetching overlapping weeks of provider transactions
  // each time) - without this, the same drop would be reprocessed on every
  // poll. Dedup key is (seasonId, transactionId, fpid), NOT just fpid
  // - the same player can legitimately be dropped, auctioned, re-rostered,
  // and dropped again later in the same season, and each of those is a
  // distinct real transaction that must be processed on its own.
  faAuctionProcessedDrops: defineTable({
    seasonId: v.id("seasons"),
    // The provider's transaction id - "sleeper:", "espn:" or "yahoo:"
    // prefixed. Rows from before ESPN/Yahoo support carry the bare Sleeper
    // id in sleeperTransactionId instead.
    transactionId: v.optional(v.string()),
    sleeperTransactionId: v.optional(v.string()),
    fpid: v.number(),
    processedAt: v.number(),
    outcome: v.union(
      v.literal("dailyRun"),
      v.literal("pinnedToWeekly"),
      v.literal("skippedStale"),
      // Story 120: dropped while bidding wasn't running (before it opens,
      // paused, after it stops) or into a run that would close after the
      // stop - no run for him.
      v.literal("skippedNotRunning"),
      // The retired per-player drop window's outcomes.
      v.literal("cycleCreated"),
      v.literal("foldedIntoWeekly"),
      v.literal("skippedAlreadyCovered"),
      v.literal("skippedRerostered"),
    ),
    cycleId: v.optional(v.id("faAuctionCycles")),
  })
    .index("by_season_txn_fpid", ["seasonId", "sleeperTransactionId", "fpid"])
    .index("by_season_transaction_fpid", ["seasonId", "transactionId", "fpid"]),

  // A team's standing proxy ("max") bid on one player in one cycle - the
  // private half of the eBay analogy. Raise-only (see placeBid): a team's
  // maxBid for a given (cycle, fpid) only ever goes up. **Never read by any
  // query exposed to another team** - the only public-facing numbers are
  // faAuctionState's currentPrice/leadingTeamId below. by_season_team backs
  // placeBid's FAAB-cap check, which (now that several cycles can be open at
  // once for the same season) must sum a team's committed bids across every
  // currently-open cycle, not just the one cycle being bid in.
  faAuctionBids: defineTable({
    cycleId: v.id("faAuctionCycles"),
    seasonId: v.id("seasons"),
    fpid: v.number(),
    teamId: v.id("seasonTeams"),
    bidderUserId: v.id("users"),
    maxBid: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
    // When the current maxBid was placed - set on the first bid and every
    // raise. First-bid-wins ties compare this, not createdAt, so a team
    // that raises later to match the leader's max doesn't take the tie.
    // Optional for rows from before it existed (read `?? createdAt`).
    maxPlacedAt: v.optional(v.number()),
    // Set when the team applied its waiver spot to this auction (bids.ts's
    // applyWaiver): at an equal max, an applied waiver beats none, and the
    // better spot beats a worse one. Cleared the moment the bid stops
    // leading, which frees the team's one waiver (one winning auction at a
    // time, across every open run) for another player.
    waiverAppliedAt: v.optional(v.number()),
    // This bid's own drop list (story 301): fpids of the team's rostered
    // players, first choice first. A player can be on any number of bids'
    // lists, as long as the team's winning bids can each get a different
    // one (lib/dropList.ts). Private like maxBid. Absent only on bids from
    // before story 301, which read their order of the old team list until
    // backfillBidDropLists has run.
    dropFpids: v.optional(v.array(v.number())),
    // Before story 301: this bid's order of the team's list
    // (faAuctionDropLists). Read only for bids with no dropFpids; remove
    // once every deployment has run backfillBidDropLists.
    dropOrder: v.optional(v.array(v.number())),
    // Set while this bid leads but the assignment of drops leaves it
    // without one (dropList.ts's revalidateTeamDrops). The bid stays in
    // place, keeps leading and keeps its max held against the team's FAAB;
    // the win fails at close if it isn't fixed.
    shortDropAt: v.optional(v.number()),
  })
    .index("by_cycle_fpid_team", ["cycleId", "fpid", "teamId"])
    .index("by_cycle_team", ["cycleId", "teamId"])
    .index("by_season_team", ["seasonId", "teamId"]),

  // The public board for one player in one cycle - recomputed transactionally
  // inside placeBid every time a bid changes. currentPrice is the eBay-style
  // second-price (or startingBid with only one bidder), never a team's real
  // max. resolved* fields are written once by closeCycle and never change
  // again; absent resolvedWinnerTeamId (with resolvedAt set) means this
  // player's result was voided at close time because it cleared waivers
  // before the cycle actually closed (see cycles.ts's closeCycle).
  faAuctionState: defineTable({
    cycleId: v.id("faAuctionCycles"),
    seasonId: v.id("seasons"),
    fpid: v.number(),
    currentPrice: v.number(),
    leadingTeamId: v.optional(v.id("seasonTeams")),
    bidCount: v.number(),
    updatedAt: v.number(),
    resolvedWinnerTeamId: v.optional(v.id("seasonTeams")),
    resolvedPrice: v.optional(v.number()),
    resolvedAt: v.optional(v.number()),
    // The leader holds it with an applied waiver - shown as "On waiver" to
    // every team.
    leaderOnWaiver: v.optional(v.boolean()),
    // How a win was decided: resolvedByTie = equal maxes at the top;
    // resolvedOnWaiver = that tie went to the winner's applied waiver, at
    // spot resolvedWaiverPosition (only these wins move the waiver order).
    resolvedByTie: v.optional(v.boolean()),
    resolvedOnWaiver: v.optional(v.boolean()),
    resolvedWaiverPosition: v.optional(v.number()),
    // The leader is short a drop for this win (bids.ts's flag) - public,
    // since it only says the team is short, never which players it listed.
    leaderShortDrop: v.optional(v.boolean()),
    // The roster move a win used at close: resolvedDropFpid is the player
    // it drops, or resolvedOpenSpot when it filled an open spot. Public
    // once the run closes - the move happens on the platform anyway.
    resolvedDropFpid: v.optional(v.number()),
    resolvedOpenSpot: v.optional(v.boolean()),
    // A win that failed at close: no one gets the player and no FAAB is
    // charged. resolvedFailedTeamId is the team that had the top bid;
    // resolvedFailure says why. The player moves to the next run.
    resolvedFailedTeamId: v.optional(v.id("seasonTeams")),
    resolvedFailure: v.optional(v.literal("noDrop")),
    // Story 89, set by closeCycle on a platform with timing rules (Yahoo,
    // convex/lib/platformTiming.ts). resolvedFinishBy: when the
    // commissioner has to finish applying this win on the platform - the
    // player clears waivers there then (winners only, absent when unknown).
    // resolvedClearedEarly: the platform's waiver list no longer had the
    // player at close, so the player cleared waivers there before
    // InfiniFaab's run ended.
    resolvedFinishBy: v.optional(v.number()),
    resolvedClearedEarly: v.optional(v.boolean()),
    // Story 97: the commissioner voided this win after close
    // (corrections.ts). resolvedWinnerTeamId is cleared, so nothing treats
    // the player as won any more; resolvedVoidedTeamId keeps the team that
    // had won, and resolvedPrice stays for the record. No one gets the
    // player - never the runner-up - and he moves to the next run.
    resolvedVoidedTeamId: v.optional(v.id("seasonTeams")),
    resolvedVoidedAt: v.optional(v.number()),
  })
    .index("by_cycle_fpid", ["cycleId", "fpid"])
    // One player's boards across every run this season - corrections.ts
    // reads it to see whether a voided player was won again in a later
    // run (story 238). A handful of rows per player.
    .index("by_season_fpid", ["seasonId", "fpid"]),

  // Before story 301: one team's ordered drop list, shared by every bid.
  // Bids now keep their own list (faAuctionBids.dropFpids); this is read
  // only for bids from before then, until backfillBidDropLists has run,
  // and can be removed after that. Secret like a max bid.
  faAuctionDropLists: defineTable({
    seasonId: v.id("seasons"),
    teamId: v.id("seasonTeams"),
    fpids: v.array(v.number()),
    updatedAt: v.number(),
  }).index("by_season_team", ["seasonId", "teamId"]),

  // InfiniFaab's FAAB ledger - every change to a team's InfiniFaab balance,
  // one row each (convex/lib/faabLedger.ts does the math). `amount` is the
  // signed change to the team's remaining FAAB: an award is -price, an
  // adjustment either sign. Rows are never edited, apart from settling.
  // - "award": a win, written by closeCycle (cycles.ts) for the winning
  //   team at the price paid - never anyone's max. cycleType is the run it
  //   came from. platformStatus is set only on awards written while the
  //   league mirrors FAAB on the platform: "pending" until a platform sync
  //   shows its spend, then "settled" (settledAt), so it's never counted
  //   twice. Absent means the platform doesn't track it (InfiniFaab only).
  // - "adjustment": a commissioner change to the balance, with a note.
  // - "trade": FAAB traded between teams - reserved for the trades story,
  //   nothing writes it yet. The math already counts it.
  // - "awardVoid" (story 97): the commissioner voided a win. +price, for
  //   the same team, fpid and run as the award it reverses
  //   (reversesEntryId), so the win costs nothing. Voiding an award still
  //   pending on the platform marks that award "voided" (it never reaches
  //   the platform now) and the void itself never counts while mirrored.
  //   Voiding an award the platform already charged makes the void
  //   "pending": it counts while mirrored until a sync shows the platform's
  //   spent come down by its amount (the commissioner refunds it there),
  //   then "settled".
  // by_season_team serves a team's balance and history (oldest first, by
  // _creationTime) and, by its seasonId prefix, the whole league's.
  faAuctionLedger: defineTable({
    seasonId: v.id("seasons"),
    teamId: v.id("seasonTeams"),
    kind: v.union(
      v.literal("award"),
      v.literal("adjustment"),
      v.literal("trade"),
      v.literal("awardVoid"),
    ),
    amount: v.number(),
    createdAt: v.number(),
    fpid: v.optional(v.number()),
    cycleId: v.optional(v.id("faAuctionCycles")),
    cycleType: v.optional(
      v.union(
        v.literal("weekly"),
        v.literal("daily"),
        v.literal("playerDrop"),
        v.literal("manual"),
      ),
    ),
    platformStatus: v.optional(
      v.union(v.literal("pending"), v.literal("settled"), v.literal("voided")),
    ),
    settledAt: v.optional(v.number()),
    note: v.optional(v.string()),
    createdByUserId: v.optional(v.id("users")),
    // "awardVoid" only: the award it reverses.
    reversesEntryId: v.optional(v.id("faAuctionLedger")),
    // kind "trade": the trade this side belongs to and the other team in it.
    tradeId: v.optional(v.id("faAuctionFaabTrades")),
    counterpartyTeamId: v.optional(v.id("seasonTeams")),
  })
    .index("by_season_team", ["seasonId", "teamId"])
    // A team's recent entries only - the drop check (lib/dropList.ts) needs
    // just the last few days' awards, not the whole season.
    .index("by_season_team_created", ["seasonId", "teamId", "createdAt"]),

  // Story 97: every commissioner correction to results, for each run's
  // history (who and when) and the commissioner report (stories 94/95).
  // Written only by corrections.ts and ledger.ts's adjustFaab, never
  // edited. cycleId is the run it belongs to - a void's run, or the run an
  // adjustment was made from on the Results tab (absent for an adjustment
  // made from the ledger). Holds prices paid and FAAB amounts only - never
  // a max bid or a drop list.
  // - "voidAward": teamId lost its win on fpid at `amount` (the price);
  //   movedToCycleId / movedToRunDate: the run the player went into
  //   (absent when he was already in an open run, or there was none).
  // - "faabAdjustment": `amount` added to (or taken from) teamId's FAAB.
  faAuctionCorrections: defineTable({
    seasonId: v.id("seasons"),
    cycleId: v.optional(v.id("faAuctionCycles")),
    kind: v.union(v.literal("voidAward"), v.literal("faabAdjustment")),
    teamId: v.id("seasonTeams"),
    fpid: v.optional(v.number()),
    amount: v.number(),
    note: v.string(),
    // The ledger entry it wrote - absent only for a void of a win from
    // before the ledger existed, which had no award to reverse.
    ledgerEntryId: v.optional(v.id("faAuctionLedger")),
    movedToCycleId: v.optional(v.id("faAuctionCycles")),
    movedToRunDate: v.optional(v.string()),
    createdByUserId: v.id("users"),
    createdAt: v.number(),
  }).index("by_season_cycle", ["seasonId", "cycleId"]),
  // FAAB one team traded to another, recorded by the commissioner
  // (infinileague/auction/faabTrades.ts's recordFaabTrade) - one row per
  // trade, for the commissioner report. Each side also gets a "trade"
  // faAuctionLedger row (-amount for fromTeamId, +amount for toTeamId), so
  // remaining FAAB stays one ledger read per team.
  faAuctionFaabTrades: defineTable({
    seasonId: v.id("seasons"),
    fromTeamId: v.id("seasonTeams"),
    toTeamId: v.id("seasonTeams"),
    amount: v.number(),
    note: v.string(),
    createdAt: v.number(),
    createdByUserId: v.id("users"),
  }).index("by_season_created", ["seasonId", "createdAt"]),

  // A platform FAAB change InfiniFaab couldn't explain, for a league that
  // mirrors FAAB on the platform (convex/lib/faabLedger.ts's
  // reconcilePlatformSpend): the platform's spent moved by an amount that
  // isn't exactly some set of the team's pending awards, or went down.
  // Shown to the commissioner until dismissed. by_season_dismissed with
  // dismissedAt undefined lists the open ones.
  faAuctionFaabMismatches: defineTable({
    seasonId: v.id("seasons"),
    teamId: v.id("seasonTeams"),
    // "drop": the platform's spent went down. The stored spent is kept until
    // the commissioner accepts it; at most one open per team.
    kind: v.optional(v.literal("drop")),
    platformSpentBefore: v.number(),
    platformSpentAfter: v.number(),
    // The team's pending awards at the time, in dollars.
    pendingTotal: v.number(),
    createdAt: v.number(),
    dismissedAt: v.optional(v.number()),
  }).index("by_season_dismissed", ["seasonId", "dismissedAt"]),

  // One row per InfiniFaab win on a platform InfiniFaab can check moves on
  // (Yahoo for now): did the commissioner's move land on the platform the
  // way the result says (convex/infinileague/auction/moveChecks.ts, story
  // 96)? Written by closeCycle for each win, then updated by the 20-minute
  // transactions poll (drops.ts) and by the synced rosters, which back up a
  // transaction the poll missed. "waiting" until the add (and the drop, or
  // the open spot) shows on the platform - and, while the league mirrors
  // FAAB, until the award settles on the platform's FAAB - then "done";
  // "closed" when the commissioner handled it by hand.
  // addedAt / dropDoneAt: when the platform showed the add and the drop.
  // problems: what the commissioner needs to fix, newest state. otherTeam,
  // clearedWaivers, late and faabNotCharged are re-checked on every poll
  // while waiting; wrongDrop and priceDiffers stay once seen.
  // deadlineAt: when a move not done yet is flagged late.
  faAuctionMoveChecks: defineTable({
    seasonId: v.id("seasons"),
    cycleId: v.id("faAuctionCycles"),
    fpid: v.number(),
    teamId: v.id("seasonTeams"),
    price: v.number(),
    dropFpid: v.optional(v.number()),
    openSpot: v.optional(v.boolean()),
    ledgerEntryId: v.optional(v.id("faAuctionLedger")),
    closedAt: v.number(),
    deadlineAt: v.number(),
    status: v.union(v.literal("waiting"), v.literal("done"), v.literal("closed")),
    addedAt: v.optional(v.number()),
    addTransactionId: v.optional(v.string()),
    dropDoneAt: v.optional(v.number()),
    doneAt: v.optional(v.number()),
    problems: v.array(
      v.object({
        kind: v.union(
          v.literal("otherTeam"),
          v.literal("wrongDrop"),
          v.literal("priceDiffers"),
          v.literal("faabNotCharged"),
          v.literal("clearedWaivers"),
          v.literal("late"),
        ),
        at: v.number(),
        // otherTeam: the team that has him, or its platform name when it
        // isn't one of the league's teams; viaWaiverClaim when he got there
        // on a platform waiver claim.
        teamId: v.optional(v.id("seasonTeams")),
        platformTeamName: v.optional(v.string()),
        viaWaiverClaim: v.optional(v.boolean()),
        // wrongDrop: the player the move dropped instead.
        fpid: v.optional(v.number()),
        // priceDiffers: what the platform charged.
        platformPrice: v.optional(v.number()),
      }),
    ),
  })
    .index("by_season_status", ["seasonId", "status"])
    .index("by_season_fpid", ["seasonId", "fpid"])
    .index("by_cycle", ["cycleId"]),

  // A waiver claim made on the platform that no InfiniFaab result explains
  // (story 96) - the league rule is "no platform claims", so the
  // commissioner reverses it. Free agent adds never land here. Shown to the
  // commissioner until dismissed.
  faAuctionPlatformClaims: defineTable({
    seasonId: v.id("seasons"),
    transactionId: v.string(),
    fpid: v.number(),
    // The claiming team, or its platform name when it isn't mapped.
    teamId: v.optional(v.id("seasonTeams")),
    platformTeamName: v.optional(v.string()),
    claimedAt: v.number(),
    faabBid: v.optional(v.number()),
    createdAt: v.number(),
    dismissedAt: v.optional(v.number()),
  })
    .index("by_season_dismissed", ["seasonId", "dismissedAt"])
    .index("by_season_transaction_fpid", ["seasonId", "transactionId", "fpid"]),

  // Which platform transactions the move check has already read (story
  // 96), so the 20-minute poll only matches players and checks moves for
  // new ones. Provider-prefixed ids ("yahoo:...").
  faAuctionProcessedMoves: defineTable({
    seasonId: v.id("seasons"),
    transactionId: v.string(),
    processedAt: v.number(),
    // Story 201: some of the transaction's players didn't match an fpid
    // when it was read. Each poll matches its players again while Yahoo
    // still lists it, so a drop that matches later still starts its drop
    // auction (drops.ts) and the unmatched-players alert stays current.
    // Cleared once they all match or it leaves Yahoo's feed.
    unmatchedPlayers: v.optional(v.literal(true)),
  })
    .index("by_season_transaction", ["seasonId", "transactionId"])
    .index("by_season_unmatched", ["seasonId", "unmatchedPlayers"]),

  // One InfiniFaab alert for one user (story 106, convex/infinileague/
  // auction/alerts.ts): outbid, an invalid bid, a run closing soon, run
  // results, and the commissioner's run report, moves not done on the
  // platform and waiver dates to extend. Written by scheduled jobs, never
  // inside a bid's own transaction. title/body are written once, in the
  // league's time zone, so the same text can go out by email later
  // (channel). key de-duplicates: the same event never alerts a user twice
  // (an unread outbid alert on a player is updated instead). readAt absent =
  // unread. Deleted after ALERT_RETENTION_MS (purgeOldAlerts).
  faAlerts: defineTable({
    userId: v.id("users"),
    seasonId: v.id("seasons"),
    kind: alertKindValidator,
    channel: alertChannelValidator,
    title: v.string(),
    body: v.string(),
    // Shown as a banner while the app is open (outbid, invalid bid).
    urgent: v.boolean(),
    link: alertLinkValidator,
    key: v.string(),
    createdAt: v.number(),
    readAt: v.optional(v.number()),
  })
    // Unread count and the banner: unread only, newest first.
    .index("by_user_read_created", ["userId", "readAt", "createdAt"])
    // The alerts list: newest first.
    .index("by_user_created", ["userId", "createdAt"])
    .index("by_user_key_read", ["userId", "key", "readAt"])
    // Retention.
    .index("by_created", ["createdAt"])
    // Deleting a league clears its alerts (leagues.ts's purgeSeasonData,
    // story 264).
    .index("by_season", ["seasonId"]),

  // One row per user who turned an alert kind off (story 106) - no row
  // means every kind is on. Per channel, so email (story 117) gets its own
  // choices.
  faAlertPrefs: defineTable({
    userId: v.id("users"),
    off: v.array(v.object({ kind: alertKindValidator, channel: alertChannelValidator })),
    updatedAt: v.number(),
  }).index("by_user", ["userId"]),

  // One row per (season, NFL week) a power-rankings computation has been
  // run for - just the resulting rank order, not the points themselves
  // (those are cheap to recompute from live projections, but "what order
  // were teams in last week" isn't, once this week's projections have
  // overwritten last week's). Ordered teamIds only, index 0 = rank 1 - see
  // convex/infinileague/season/powerRankings.ts, which upserts this every
  // time it runs (so same-week reruns after a trade/waiver just refresh
  // this week's row) and reads the latest prior week's row to compute each
  // team's rank delta.
  powerRankingSnapshots: defineTable({
    seasonId: v.id("seasons"),
    week: v.string(),
    teamIds: v.array(v.id("seasonTeams")),
    computedAt: v.number(),
  }).index("by_season_week", ["seasonId", "week"]),

  // Same idea as powerRankingSnapshots above, for projected final standings
  // (convex/infinileague/season/projectedStandings.ts) - each week's
  // projected order, so the Projected tab can show how far a team's
  // projected finish moved since last week.
  projectedStandingsSnapshots: defineTable({
    seasonId: v.id("seasons"),
    week: v.string(),
    teamIds: v.array(v.id("seasonTeams")),
    computedAt: v.number(),
  }).index("by_season_week", ["seasonId", "week"]),

  // LEGACY - superseded by rosVorShapeSnapshots below (one board per
  // league shape instead of per season); nothing reads or writes this any
  // more. Kept defined until rosVor.backfillRosVorShapeSnapshots has copied
  // it over and rosVor.clearLegacyRosVorSnapshots has emptied it, then this
  // definition (and leagues.ts's purgeSeasonData batch for it) can go.
  rosVorSnapshots: defineTable({
    seasonId: v.id("seasons"),
    ...rosVorBoardFields,
  })
    .index("by_season_week", ["seasonId", "week"])
    .index("by_season_fpid", ["seasonId", "fpid"]),

  // One row per distinct combination of the season settings the rest-of-
  // season board is computed from (see lib/leagueShape.ts) - every league
  // with the same settings shares one shape and one board. Not tied to any
  // season: created on demand by the first refresh that needs it, and never
  // deleted, since its rosVorShapeSnapshots history may still back a league
  // that has since changed settings or been deleted. A shape no current
  // season uses simply stops being refreshed (the refresh walks seasons).
  leagueShapes: defineTable({
    // lib/leagueShape.ts's leagueShapeKey - the deterministic lookup string.
    key: v.string(),
    ...leagueShapeFieldsValidator.fields,
    createdAt: v.number(),
  }).index("by_key", ["key"]),

  // The rest-of-season board, one row per (shape, week, player) - see
  // rosVorBoardFields above for the row itself. Read through a season's
  // current shape (lib/leagueShape.ts's loadSeasonRosVorRows), so a league
  // whose settings match an existing shape has a board the moment it's
  // created.
  rosVorShapeSnapshots: defineTable({
    shapeId: v.id("leagueShapes"),
    ...rosVorBoardFields,
  })
    // Board reads (shapeId + week prefix) and the backfill's per-row
    // existence check (full key).
    .index("by_shape_week_fpid", ["shapeId", "week", "fpid"])
    // One player's weekly history (getPlayerRosVorHistory).
    .index("by_shape_fpid", ["shapeId", "fpid"]),

  // LEGACY - superseded by rosProjTotalSets below; nothing reads or
  // writes this any more. Kept defined only until its rows are cleared
  // (rosProjTotals.clearRosProjTotals), then this definition can be deleted.
  // Shared, league-independent cache of each player's summed rest-of-season
  // projection - one row per (position, scoring, teScoring, sixPointPassTds,
  // fpid), rebuilt daily by convex/rosProjTotals.ts's refreshRosProjTotals
  // from every remaining week's own `projections` row, the same "full
  // cross-product computed once, read cheaply by every league" split
  // valueGaps already uses (see that table's own comment) - convex/rosVor.ts
  // reads this instead of re-summing every remaining week per league. A bye
  // week naturally contributes nothing (no projections row exists for that
  // fpid/week), so weeksIncluded is bye-aware with no special-casing needed.
  // Entirely rebuilt (delete+reinsert) on each refresh, same as valueGaps -
  // there's no "history" concept here, only "current as of the last cron
  // run," unlike rosVorShapeSnapshots above which keeps one.
  rosProjTotals: defineTable({
    fpid: v.number(),
    position: positionValidator,
    scoring: scoringValidator,
    teScoring: teScoringValidator,
    sixPointPassTds: v.boolean(),
    // The week this sum starts from (inclusive) through week 18 -
    // bookkeeping only, not indexed on; refreshRosProjTotals always rebuilds
    // the whole cache from the current NFL week, so a stale value here means
    // the daily cron hasn't run since the week advanced.
    asOfWeek: v.string(),
    totalPoints: v.number(),
    weeksIncluded: v.number(),
    computedAt: v.number(),
  })
    // Read path: convex/rosVor.ts's gatherRosProjTotals looks up one
    // position/combo at a time, batched like playerValue.ts's
    // gatherPlayerForms. Also refreshRosProjTotals's own pruning pass uses
    // this indirectly via the plain table scan in pruneStaleRosProjTotals.
    .index("by_position_scoring_teScoring_sixPointPassTds", [
      "position",
      "scoring",
      "teScoring",
      "sixPointPassTds",
    ])
    // Write path: refreshRosProjTotals's applyRosProjTotalsChunk does one
    // point lookup per (fpid, position, combo) to patch-in-place rather
    // than duplicate a row on a rerun.
    .index("by_fpid_position_scoring_teScoring_sixPointPassTds", [
      "fpid",
      "position",
      "scoring",
      "teScoring",
      "sixPointPassTds",
    ]),

  // Shared, league-independent cache of each player's summed rest-of-season
  // projection, rebuilt daily by convex/rosProjTotals.ts's
  // refreshRosProjTotals from every remaining week's `projections` rows -
  // convex/rosVor.ts reads this instead of re-summing every remaining week
  // per league. One wide document per (position, scoring combo), since
  // that's exactly the unit gatherRosProjTotals reads and the refresh
  // rebuilds: ~108 documents in all, each rewritten only when its totals
  // actually changed, instead of a row per player per combo. A bye week
  // naturally contributes nothing (no projections row exists for that
  // fpid/week), so weeksIncluded is bye-aware with no special-casing.
  rosProjTotalSets: defineTable({
    position: positionValidator,
    scoring: scoringValidator,
    teScoring: teScoringValidator,
    sixPointPassTds: v.boolean(),
    // The week these sums start from (inclusive) through week 18 -
    // bookkeeping only; a stale value means the daily cron hasn't run
    // since the week advanced.
    asOfWeek: v.string(),
    totals: v.array(
      v.object({
        fpid: v.number(),
        totalPoints: v.number(),
        weeksIncluded: v.number(),
      }),
    ),
    computedAt: v.number(),
  }).index("by_position_scoring_teScoring_sixPointPassTds", [
    "position",
    "scoring",
    "teScoring",
    "sixPointPassTds",
  ]),

  // One row per app user (not per league) - connecting a Yahoo account is a
  // one-time action that then lets that user link any of their Yahoo leagues
  // to any of their infinidraft leagues, mirroring how leagues.ownerId already
  // scopes everything else per-user. See convex/infinidraft/yahoo/oauth.ts.
  yahooOAuthTokens: defineTable({
    userId: v.id("users"),
    accessToken: v.string(),
    refreshToken: v.string(),
    // Epoch ms - convex/infinidraft/yahoo/oauth.ts's withYahooToken refreshes proactively
    // a few minutes before this, rather than waiting for a 401.
    expiresAt: v.number(),
    updatedAt: v.number(),
  }).index("by_user", ["userId"]),

  // Short-lived nonce bridging Yahoo's OAuth redirect (an unauthenticated
  // browser navigation - no Convex auth session survives that trip) back to
  // "which app user, and optionally which season's Settings page, started
  // this." Generated by startYahooAuth right before redirecting to Yahoo,
  // consumed (looked up and deleted) exactly once by the /yahoo/callback
  // HTTP route in convex/http.ts. See convex/infinidraft/yahoo/oauth.ts.
  yahooOAuthState: defineTable({
    state: v.string(),
    userId: v.id("users"),
    seasonId: v.optional(v.id("seasons")),
    // Which frontend app started this OAuth round trip - resolves the
    // `/yahoo/callback` HTTP route's post-auth redirect target (see
    // convex/infinidraft/yahoo/client.ts's requireAppBaseUrl). Optional so
    // rows created before this field existed still validate; treated as
    // "infinidraft" wherever it's missing.
    app: v.optional(
      v.union(
        v.literal("infinidraft"),
        v.literal("infinileague"),
        v.literal("infinifaab"),
        v.literal("infiniyoffs"),
      ),
    ),
    createdAt: v.number(),
  }).index("by_state", ["state"]),

  // Problems with a commissioner's Yahoo connection that need a human:
  // "token_failed" (the refresh token stopped working - reconnect) and
  // "unmatched_players" (Yahoo players resolveFpidsByName couldn't match to
  // ours, so they'd silently be missing from rosters and the waiver board).
  // At most one open row per (ownerId, kind, seasonId, source): a repeat
  // sighting patches that row rather than adding another, and a clean sync or
  // a reconnect sets resolvedAt. by_owner_open lists what the commissioner
  // still has to look at (dismissedAt and resolvedAt both undefined).
  yahooAlerts: defineTable({
    ownerId: v.id("users"),
    kind: v.union(v.literal("token_failed"), v.literal("unmatched_players")),
    // Absent for token_failed - a token belongs to the user, not a season.
    seasonId: v.optional(v.id("seasons")),
    // Which sync saw it ("roster" | "waivers"), for unmatched_players.
    source: v.optional(v.string()),
    message: v.string(),
    // Reconnect page for token_failed.
    link: v.optional(v.string()),
    // unmatched_players: "Name (POS, TEAM)" strings, capped.
    players: v.optional(v.array(v.string())),
    createdAt: v.number(),
    updatedAt: v.number(),
    dismissedAt: v.optional(v.number()),
    resolvedAt: v.optional(v.number()),
  }).index("by_owner_open", ["ownerId", "dismissedAt", "resolvedAt"]),

  // A completed auction result - one row per player won. `sequence` is
  // monotonic per draft and is the sole source of truth for "last pick"
  // (undo) and "pick N of M"; nothing stores a running budget balance
  // anywhere, so REMAINING is always salaryCap - sum(picks.price) and undo
  // is a plain delete.
  draftPicks: defineTable({
    draftId: v.id("drafts"),
    sequence: v.number(),
    fpid: v.number(),
    position: positionValidator,
    teamId: v.id("seasonTeams"),
    // WIDENED from required (see SNAKE_DRAFT.md §3.2) - meaningless for a
    // snake/linear pick. Existing (auction) rows already have a real
    // number here, so this widening needs no backfill; every reader that
    // used to treat this as a definite number needs a null-check or an
    // upstream draftType branch instead.
    price: v.optional(v.number()),
    // Round/pick-in-round/overall-pick metadata - only ever set for a
    // snake/linear-format draft's picks (see resolveDraftType in
    // convex/draftType.ts). Stored explicitly rather than derived from
    // `sequence` + team count at read time: `sequence` is purely insertion/
    // display order (tolerates manual corrections, undo, out-of-order
    // entry) and isn't necessarily the canonical draft slot once traded/
    // forfeited picks (phase 2, SNAKE_DRAFT.md §9) mean "which slot is pick
    // #47" stops being a pure function of team count - a later trade
    // shouldn't retroactively rewrite an earlier pick's own round/slot.
    round: v.optional(v.number()),
    pickInRound: v.optional(v.number()),
    overallPick: v.optional(v.number()),
    // Which budget-plan slot this fills, e.g. "RB2" - only ever set (and only
    // ever read) for the self team, at pick time, to reconcile the live
    // auction price against that slot's pre-draft $ plan (see
    // convex/infinidraft/draft/budgetAutoAdjust.ts). Purely a budget bucket tag now, not
    // a lineup/starter assignment - which roster slot a player is actually
    // starting in is always computed fresh from current points (see
    // src/lib/slotAssignment.ts's optimalAssignPicksToSlots), for every team,
    // with no manual override.
    planSlotKey: v.optional(v.string()),
    // What this pick's budget auto-adjust (budgetAutoAdjust.ts) changed in
    // draftLiveBudgetOverrides, so removing or undoing the pick can put the
    // plan back (story 570). One entry per slot: `from` is the slot's
    // amount before (`hadOverride` false means it was mirroring the
    // pre-draft plan), `to` is what the pick wrote. Only on self-team
    // auction picks that changed the plan.
    planAdjustment: v.optional(
      v.array(
        v.object({
          slotKey: v.string(),
          from: v.number(),
          to: v.number(),
          hadOverride: v.boolean(),
        }),
      ),
    ),
    // True for a pre-draft keeper assignment (see convex/infinidraft/draft/picks.ts's
    // addKeeper), absent/false for a normal auction result. Optional rather
    // than required so existing rows need no backfill - `eq("isKeeper",
    // true)` never matches a row where the field is absent either way.
    isKeeper: v.optional(v.boolean()),
    // Consecutive seasons (including this one) this player has been kept,
    // by any team - only meaningful when isKeeper is true. Auto-suggested
    // by addKeeper's computeKeeperStreak (see convex/infinidraft/draft/picks.ts) from
    // the immediately-prior season's value when this fpid was also a
    // keeper then, and always overridable afterward via setKeeperStreak
    // (e.g. to backfill real-world keeper history from before this app
    // tracked it) - next season's suggestion chains off whatever value
    // ends up here. Optional rather than required so existing rows need no
    // backfill; treated as 1 wherever read.
    keeperStreak: v.optional(v.number()),
    // True when `teamId` is known to be correct as of end of season, not
    // just wherever this player was drafted/imported to - only ever set by
    // convex/infinidraft/draft/manualHistory.ts's setManualPreviousSeasonResults, where
    // the user is directly asserting current team. A pick imported from a
    // provider's draft-day data (see importPreviousSeasonHistory) leaves
    // this absent, since trades/waiver moves after the draft mean the
    // drafting team isn't reliably who ended up with the player - see
    // convex/infinidraft/draft/history.ts's getPlayerPriceHistory, which only surfaces
    // a team name to callers (e.g. Recommended Keepers) when this is true.
    teamAssignmentConfirmed: v.optional(v.boolean()),
    // Made by autopick when the team's pick clock ran out or the team was
    // on autopick (story 459) - the board marks these. Absent means a pick
    // someone entered.
    isAutopick: v.optional(v.boolean()),
    createdAt: v.number(),
  })
    .index("by_draft_sequence", ["draftId", "sequence"])
    .index("by_draft_fpid", ["draftId", "fpid"])
    // Scoped to isKeeper===true so draftValues.ts can read "just the
    // keepers" without its query being invalidated by every live auction
    // pick - see the comment on that read in convex/draftValues.ts.
    .index("by_draft_keeper", ["draftId", "isKeeper"]),

  // One row per (draftId, round, original-owner) slot whose ownership has
  // actually been touched - traded away, forfeited, or claimed by a
  // round-based keeper (SNAKE_DRAFT.md §8/§9). Lazily created, NOT one row
  // per round x team up front: absence of a row for a given (draftId,
  // round, originalTeamId) means "untouched - still owned by
  // originalTeamId, still open for a live pick," so a league with zero
  // trades/forfeits/keepers never writes to this table at all (same
  // "invisible until touched" convention as draftLiveBudgetOverrides).
  // Only meaningful for a snake/linear-format draft - auction has no slot
  // concept to trade or forfeit.
  draftPickSlots: defineTable({
    draftId: v.id("drafts"),
    round: v.number(),
    // Stable identity for the slot across trades - baseOrder[P] from
    // drafts.draftOrder, i.e. whichever team originally held this round's
    // Pth slot before any trade.
    originalTeamId: v.id("seasonTeams"),
    // null = forfeited (no one picks this slot - see isDraftComplete's
    // comment on the roster-fullness implication). A non-null value other
    // than originalTeamId means the slot was traded.
    currentTeamId: v.union(v.id("seasonTeams"), v.null()),
    // Set when a round-based keeper (see draftPicks.isKeeper) claims this
    // slot pre-draft, rather than it being traded/forfeited - the slot is
    // filled (not available for a live pick) but currentTeamId still
    // reflects who owns/owned it, for display consistency with the trade
    // case. draftPicks is the source of truth for which player/keeper
    // actually filled it; this just marks the slot itself as spoken for.
    claimedByKeeper: v.optional(v.boolean()),
    // Optional provenance for display ("via trade with Team X") - not
    // load-bearing for draft mechanics, purely informational.
    note: v.optional(v.string()),
    updatedAt: v.number(),
  })
    .index("by_draft_round", ["draftId", "round"])
    .index("by_draft_original_team", ["draftId", "originalTeamId"]),

  // The single live "on the block" nomination for a draft, if any. Kept as
  // its own table rather than a field on drafts so that fast-changing
  // bid-stepper clicks don't re-render every subscriber of the drafts row.
  // At most one row per draftId.
  draftNominations: defineTable({
    draftId: v.id("drafts"),
    fpid: v.number(),
    position: positionValidator,
    nominatingTeamId: v.optional(v.id("seasonTeams")),
    currentBid: v.number(),
    createdAt: v.number(),
  }).index("by_draft", ["draftId"]),

  // The self team's PRE-DRAFT planned $ allocation per roster slot (keys
  // from expandRosterSlots, e.g. "RB1"/"FLEX"/"BN3") - one row per draft,
  // edited from the Setup app's Budget tab, before entering the Draft Room.
  // This is the baseline a new season's draft carries forward from the prior
  // one - draftLiveBudgetOverrides (below) deliberately isn't, since it's
  // specific to how one draft actually played out.
  draftBudgetPlans: defineTable({
    draftId: v.id("drafts"),
    amounts: v.record(v.string(), v.number()),
    overspendBehavior: v.union(
      v.literal("bench"),
      v.literal("spread"),
      v.literal("ask"),
    ),
    updatedAt: v.number(),
  }).index("by_draft", ["draftId"]),

  // Live, in-draft overrides to the pre-draft plan above - only the slots
  // the user has explicitly reallocated during THIS draft are stored here;
  // every other slot keeps mirroring draftBudgetPlans.amounts live, so an
  // edit to the pre-draft plan after the draft has started still flows
  // through for any slot nobody has touched yet. The effective live amount
  // for a slot is `overrides[key] ?? draftBudgetPlans.amounts[key] ?? 0` -
  // see convex/infinidraft/draft/plan.ts's getLiveBudgetPlan, which computes that merge
  // server-side so every consumer (matchPlanSlot, useTeamBudget, MyTeamTab)
  // reads one already-merged shape instead of re-deriving it. One row per
  // draft, absence means "fully mirroring the pre-draft plan, nothing
  // overridden yet".
  draftLiveBudgetOverrides: defineTable({
    draftId: v.id("drafts"),
    overrides: v.record(v.string(), v.number()),
    // Falls back to draftBudgetPlans.overspendBehavior when unset, same
    // mirror-until-touched relationship as `overrides` has with `amounts`.
    overspendBehavior: v.optional(
      v.union(v.literal("bench"), v.literal("spread"), v.literal("ask")),
    ),
    updatedAt: v.number(),
  }).index("by_draft", ["draftId"]),

  // A manual "target"/"avoid" annotation on a player, scoped to one draft -
  // pure user preference, not derived from anything, so (unlike tiers) this
  // genuinely needs to be stored rather than computed. One row per
  // (draftId, fpid); absence of a row means "no opinion".
  draftPlayerTags: defineTable({
    draftId: v.id("drafts"),
    fpid: v.number(),
    tag: v.union(v.literal("target"), v.literal("avoid")),
    // Dense 0..n-1 rank among this draft's "target" rows only - the
    // Shortlist tab's display/drag order (see reorderShortlist in
    // convex/infinidraft/draft/tags.ts). Assigned when a player is first tagged target
    // (appended to the end) and rewritten across the whole list on reorder;
    // meaningless/unset for "avoid" rows, which have no ordering UI.
    order: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index("by_draft_fpid", ["draftId", "fpid"]),

  // Live "whose turn is it" pointer - only meaningful when the draft's
  // nominationOrder (auction) or draftOrder (snake/linear, see drafts.
  // draftOrder below) is configured. At most one row per draft. Serves both
  // formats (SNAKE_DRAFT.md §3.1): for auction this is only ever a
  // suggestion the nominate UI defaults to (see setCurrentNominator -
  // always overridable, never enforced); for a real snake/linear draft
  // it's closer to authoritative, since there really is a single team "on
  // the clock." currentTeamId is null when the host has explicitly cleared
  // "whose turn" (e.g. running a pre-cycle top-X auction with no fixed
  // nominator before the regular rotation begins) - distinct from no row
  // existing yet, which just means the order was configured but the cycle
  // hasn't been started. direction only matters in "snake" mode (see
  // convex/infinidraft/draft/pickOrder.ts's stepPickOrder) - it's what lets the team at
  // each end of the order take two consecutive turns before reversing,
  // matching a standard snake draft's round-boundary behavior.
  draftNominationTurns: defineTable({
    draftId: v.id("drafts"),
    currentTeamId: v.union(v.id("seasonTeams"), v.null()),
    direction: v.union(v.literal(1), v.literal(-1)),
    updatedAt: v.number(),
  }).index("by_draft", ["draftId"]),

  // LEGACY - superseded by valueGapSets below; nothing reads or
  // writes this any more. Kept defined only until its rows are cleared
  // (valueGaps.clearValueGaps), then this definition can be deleted.
  // Precomputed cache of convex/valueGaps.ts's getAllValueGaps result, keyed
  // by the same (week, scoring, lastSeason) triple the query is called with.
  // That computation reads full projections/rankings/playerSeasonStats docs
  // (the `stats` blob included) across 4 positions on every call - cheap
  // once, but every open PlayersTable/PlayersLeftTab/PlayerDetailModal
  // subscription recomputing it from scratch was the single largest
  // contributor to this project's Convex database-bandwidth usage. Refreshed
  // once daily by refreshValueGaps, scheduled from fetchAllData right after
  // the underlying data changes - getAllValueGaps reads this table first and
  // only falls back to a live recompute on a cache miss (e.g. a
  // week/scoring/lastSeason combo the daily refresh hasn't covered yet).
  valueGaps: defineTable({
    week: v.string(),
    scoring: scoringValidator,
    // Part of this table's cache key (see convex/scoring.ts's ScoringConfig)
    // even though lastYearPpg itself stays base-scoring-only (playerSeasonStats
    // isn't bonus-aware, see that table's comment) - only this year's
    // projection-derived fields (points-based ranks/gaps) actually vary with
    // these two, but the whole row is still keyed by the full config since a
    // league only ever reads one combo at a time.
    teScoring: teScoringValidator,
    sixPointPassTds: v.boolean(),
    lastSeason: v.string(),
    fpid: v.number(),
    position: positionValidator,
    direction: v.union(
      v.literal("undervalued"),
      v.literal("overvalued"),
      v.literal("breakout"),
      v.literal("falloff"),
    ),
    gap: v.number(),
    lastYearPpg: v.number(),
    lastYearGames: v.number(),
    lastYearRank: v.number(),
    projRank: v.number(),
    adpRank: v.number(),
    poolSize: v.number(),
  }).index("by_week_scoring_teScoring_sixPointPassTds_lastSeason", [
    "week",
    "scoring",
    "teScoring",
    "sixPointPassTds",
    "lastSeason",
  ]),

  // Precomputed cache of convex/valueGaps.ts's getAllValueGaps result, one
  // document per (week, scoring combo, lastSeason) - the exact unit the
  // query reads and the daily refresh rebuilds, so a refresh is a single
  // write (skipped when nothing changed) rather than deleting and
  // re-inserting a row per flagged player. That computation reads full
  // projections/rankings/playerSeasonStats docs across 4 positions, which
  // every open PlayersTable/PlayersLeftTab/PlayerDetailModal subscription
  // used to redo from scratch - getAllValueGaps reads this first and only
  // falls back to a live recompute when the combo's document is missing.
  valueGapSets: defineTable({
    week: v.string(),
    scoring: scoringValidator,
    teScoring: teScoringValidator,
    sixPointPassTds: v.boolean(),
    lastSeason: v.string(),
    rows: v.array(
      v.object({
        fpid: v.number(),
        position: positionValidator,
        direction: v.union(
          v.literal("undervalued"),
          v.literal("overvalued"),
          v.literal("breakout"),
          v.literal("falloff"),
        ),
        gap: v.number(),
        lastYearPpg: v.number(),
        lastYearGames: v.number(),
        lastYearRank: v.number(),
        projRank: v.number(),
        adpRank: v.number(),
        poolSize: v.number(),
      }),
    ),
    computedAt: v.number(),
  }).index("by_week_scoring_teScoring_sixPointPassTds_lastSeason", [
    "week",
    "scoring",
    "teScoring",
    "sixPointPassTds",
    "lastSeason",
  ]),

  // LEGACY - superseded by draftValueSets below; nothing reads or
  // writes this any more. Kept defined only until its rows are cleared
  // (draftValues.clearDraftValues), then this definition can be deleted.
  // Precomputed cache of convex/draftValues.ts's getDraftValues result, keyed
  // by (draftId, week, scoring) - same reasoning as valueGaps above: that
  // computation reads every active position's full projections docs (the
  // unused `stats` blob included) plus keepers, and was recomputed from
  // scratch on every one of its 5+ call sites' subscriptions. Refreshed once
  // daily by refreshDraftValues (one call per real draft, at that league's
  // own scoring format - see fetchAllData.ts), and eagerly invalidated
  // whenever something that actually changes the computation happens off the
  // daily cycle (a keeper added/removed, or season settings edited - see
  // invalidateDraftValues, called from convex/infinidraft/draft/picks.ts and
  // convex/leagues.ts). getDraftValues reads this table first and only falls
  // back to a live recompute on a cache miss (a combo the daily refresh
  // hasn't covered yet, or one just invalidated).
  draftValues: defineTable({
    draftId: v.id("drafts"),
    week: v.string(),
    scoring: scoringValidator,
    teScoring: teScoringValidator,
    sixPointPassTds: v.boolean(),
    fpid: v.number(),
    name: v.string(),
    team: v.union(v.string(), v.null()),
    position: positionValidator,
    points: v.number(),
    positionRank: v.number(),
    replacementPoints: v.number(),
    usedFallback: v.boolean(),
    valueOverReplacement: v.number(),
    dollarValue: v.number(),
    // Read/write path (getDraftValues/refreshDraftValues) queries the full
    // key; the invalidation path (a keeper change or settings edit doesn't
    // know which week/scoring combos are cached) queries just the draftId
    // prefix to clear all of them at once - unaffected by teScoring/
    // sixPointPassTds joining the index, since that prefix-delete never adds
    // further .eq()s beyond draftId.
  }).index("by_draft_week_scoring_teScoring_sixPointPassTds", [
    "draftId",
    "week",
    "scoring",
    "teScoring",
    "sixPointPassTds",
  ]),

  // Precomputed cache of convex/draftValues.ts's getDraftValues result, one
  // document per (draftId, week, scoring combo) holding the whole board -
  // the exact unit every reader loads and the refresh rebuilds, so a daily
  // refresh is a single write (skipped when nothing changed) instead of
  // deleting and re-inserting a row per player. That computation reads
  // every active position's full projections docs plus keepers. Refreshed
  // once daily by refreshDraftValues (one call per real draft, at that
  // league's own scoring format - see fetchAllData.ts), and deleted
  // whenever something that changes the computation happens off the daily
  // cycle (a keeper added/removed, or season settings edited - see
  // invalidateDraftValues). getDraftValues reads this first and only falls
  // back to a live recompute when the document is missing.
  draftValueSets: defineTable({
    draftId: v.id("drafts"),
    week: v.string(),
    scoring: scoringValidator,
    teScoring: teScoringValidator,
    sixPointPassTds: v.boolean(),
    rows: v.array(
      v.object({
        fpid: v.number(),
        name: v.string(),
        team: v.union(v.string(), v.null()),
        position: positionValidator,
        points: v.number(),
        positionRank: v.number(),
        replacementPoints: v.number(),
        usedFallback: v.boolean(),
        valueOverReplacement: v.number(),
        dollarValue: v.number(),
        // Dynasty leagues only - see draftValues.ts's DraftValueRow.
        redraftDollarValue: v.optional(v.number()),
        redraftValueOverReplacement: v.optional(v.number()),
        redraftPositionRank: v.optional(v.number()),
        dynastyValue: v.optional(v.union(v.number(), v.null())),
      }),
    ),
    computedAt: v.number(),
  }).index("by_draft_week_scoring_teScoring_sixPointPassTds", [
    "draftId",
    "week",
    "scoring",
    "teScoring",
    "sixPointPassTds",
  ]),

  // The draft room's player list for one week, as one document (story
  // 456): every draft-relevant player's name, team, position, the three
  // scoring formats' points, the two stats the TE-premium and six-point
  // passing TD bonuses need, and a rookie flag; plus Sleeper ADP for every
  // player with a real ADP in any format. Replaces the draft room's
  // subscriptions to the whole projections, rankings and players tables,
  // which shipped every row (stats blobs included) to every open tab.
  // "Draft-relevant" is a superset of every league's filterRelevantPlayers
  // result (shared/relevantPlayers.ts): skill players under the ADP ceiling
  // in any scoring format, every DST, and every K projected above 0 in any
  // format. Players outside it that a draft still needs (a deep pick or
  // keeper, or a custom player) come from infinidraft/draft/roomPlayers.ts's
  // two small indexed reads instead. Rebuilt by refreshDraftRoomPlayers
  // after each projections fetch for the week, skipping the write when
  // nothing changed; getDraftRoomPlayers computes it live if it's missing.
  draftRoomPlayerSets: defineTable({
    week: v.string(),
    players: v.array(
      v.object({
        fpid: v.number(),
        name: v.string(),
        team: v.union(v.string(), v.null()),
        position: positionValidator,
        pointsStd: v.number(),
        pointsHalf: v.number(),
        pointsPpr: v.number(),
        // Only rec and pass_td, and only when the projection has them -
        // the inputs to the scoring bonuses (scoring.ts's bonusPoints).
        stats: v.record(v.string(), v.number()),
        isRookie: v.boolean(),
      }),
    ),
    adp: v.array(
      v.object({
        fpid: v.number(),
        adpStd: v.number(),
        adpHalf: v.number(),
        adpPpr: v.number(),
      }),
    ),
    computedAt: v.number(),
  }).index("by_week", ["week"]),

  // AI-written (Gemini) narrative recap for one completed real draft's
  // Report Card - see convex/infinidraft/gemini/reportSummary.ts's generateReportSummary
  // action, scheduled once by convex/infinidraft/draft/status.ts's syncDraftStatus the
  // moment a real draft transitions into status "complete". Generate-once,
  // best-effort, and is never regenerated even if picks are corrected
  // after the draft is marked complete (same known gap as
  // draftReportCardSnapshots below - see its comment). Generated from -
  // and only ever consistent with - the frozen draftReportCardSnapshots row
  // for the same (draftId, week, scoring), not whatever draftValues would
  // compute live today. convex/infinidraft/draft/reportCard.ts's getDraftReportCardPublic
  // reads this table and falls back to a free templated recap
  // (src/lib/reportCardSummary.ts) when no row exists yet.
  draftReportSummaries: defineTable({
    draftId: v.id("drafts"),
    week: v.string(),
    scoring: scoringValidator,
    summary: v.string(),
    // The league recap's sections (story 519): a short intro and a few
    // titled groups of bullet points, which the Report Card lays out.
    // `summary` holds the same recap as text. Absent on recaps from before
    // sections, which show as paragraphs.
    recap: v.optional(recapSectionsValidator),
    // Per-team blurbs from the same Gemini call as `summary` - optional
    // because rows generated before this field existed won't have it; the
    // Report Card just falls back to the templated per-team summary
    // (src/lib/reportCardSummary.ts) whenever a team has no entry here.
    teamSummaries: v.optional(
      v.array(v.object({ teamId: v.id("seasonTeams"), summary: v.string() })),
    ),
    model: v.string(),
    generatedAt: v.number(),
  }).index("by_draft_week_scoring", ["draftId", "week", "scoring"]),

  // Freezes convex/infinidraft/draft/reportCard.ts's computeReportCardData output the
  // first time it's computed for a (draftId, week, scoring) - see that
  // file's ensureReportCardSnapshot. Exists because every number on the
  // Report Card (dollar value, surplus, VOR, grade, every rank) is derived
  // from draftValues, which is NOT stable over time: convex/crons.ts
  // refetches projections daily, so re-running the computation later can
  // produce different numbers than what was true right after the draft.
  // Without this, the numeric stat rows (always recomputed live) and the
  // cached AI recap (generated once, see draftReportSummaries above) would
  // silently drift apart within a day or two.
  //
  // `data` is the verbatim return value of computeReportCardData - stored
  // as v.any() rather than a full mirrored validator because that shape is
  // large, nested, and owned entirely by reportCard.ts; the only reader is
  // that same file, which casts it back on the way out.
  //
  // A commissioner correcting a pick after the draft is already "complete"
  // doesn't automatically invalidate an existing row here, so the
  // snapshot (and any AI recap built from it) can go stale relative to
  // the actual roster - the Report Card's "Regenerate" button
  // (regenerateReportSummary) is the manual fix: it clears this row too,
  // not just the AI text, and lets it recompute fresh.
  draftReportCardSnapshots: defineTable({
    draftId: v.id("drafts"),
    week: v.string(),
    scoring: scoringValidator,
    data: v.any(),
    generatedAt: v.number(),
  }).index("by_draft_week_scoring", ["draftId", "week", "scoring"]),

  // AI-written pre-draft strategy takeaways - see convex/
  // gemini/preDraftInsights.ts's generatePreDraftInsights and convex/infinidraft/draft/
  // insights.ts's getPreDraftInsights. Keyed on seasonId rather than
  // draftId (unlike draftReportSummaries above): this runs before a draft
  // exists to grade, off the season's live pre-draft state instead of a
  // frozen post-draft snapshot.
  preDraftInsights: defineTable({
    seasonId: v.id("seasons"),
    week: v.string(),
    scoring: scoringValidator,
    insights: v.array(v.object({ headline: v.string(), body: v.string() })),
    // JSON snapshot of the user-controlled inputs (scoring config, roster
    // shape, keeper rules, which fpids are kept) present at generation time -
    // deliberately excludes the daily-refreshed projections/ADP/$ data,
    // which changes constantly and would make every row "stale" within a
    // day. getPreDraftInsights recomputes this same fingerprint on every
    // read and flags a mismatch as stale in the UI, without auto-clearing
    // this cache - same manual-only invalidation convention as
    // draftReportSummaries.
    inputsFingerprint: v.string(),
    model: v.string(),
    generatedAt: v.number(),
  }).index("by_season_week_scoring", ["seasonId", "week", "scoring"]),

  // Points at the one system-owned league/season/draft that used to serve
  // every free-tier user the exact same draftValues - see
  // convex/genericLeague.ts's ensureGenericSeason (idempotent - creates this
  // once). InfiniDraft no longer reads it (sc-496); removing it is a
  // follow-up. Single row, always exactly one -
  // nothing after ensureGenericSeason's first run ever inserts a second.
  // That system league is a real row in leagues/seasons/drafts (kind:
  // "real") owned by a dedicated placeholder users row, not any real
  // person's account, so it flows through the exact same computeDraftValues/
  // refreshDraftValues path (and the nightly refreshCachedComputations loop
  // over listAllSeasons) as any other league, and never appears in any real
  // user's own league list (leagues.by_owner is keyed by the signed-in
  // user's id, which this placeholder owner never is).
  genericLeagueConfig: defineTable({
    seasonId: v.id("seasons"),
  }),

  // FantasyCalc's redraft trade values (api.fantasycalc.com), cached per
  // league-settings combination - `key` is "teams:qbs:ppr", e.g. "12:1:1",
  // or "d:teams:qbs:ppr" for a dynasty league's draft values (story 477,
  // lib/dynastyValues.ts's fantasyCalcKey) -
  // so the Trade tab's player values don't call out to FantasyCalc on every
  // page load. Refreshed when older than tradeValues.ts's CACHE_MS. fpid is
  // the Sleeper player id (FantasyCalc's sleeperId), which is our fpid.
  fantasyCalcValues: defineTable({
    key: v.string(),
    fetchedAt: v.number(),
    values: v.array(v.object({ fpid: v.number(), value: v.number() })),
  }).index("by_key", ["key"]),

  // infiniyoffs' per-season settings. format is a PlayoffFormat (convex/lib/
  // playoffRules/format.ts) - stored as v.any() since it's a deep tagged
  // union, checked by convex/infiniyoffs/rules.ts's setFormat instead.
  // Absent format = the platform's own playoffs. refreshStartedAt throttles
  // member-triggered roster syncs (convex/infiniyoffs/refresh.ts).
  playoffSettings: defineTable({
    seasonId: v.id("seasons"),
    // Whether the commissioner put this league on infiniyoffs (its home
    // screen lists only these). Absent = on if it has custom rules.
    inYoffs: v.optional(v.boolean()),
    // The setup flow (convex/infiniyoffs/setup.ts): the commissioner's
    // choices so far, kept between steps and devices until Review saves
    // them, and when that happened. A league put on infiniyoffs with no
    // rules and no setupCompletedAt still needs setting up.
    setupDraft: v.optional(v.any()),
    setupCompletedAt: v.optional(v.number()),
    // The commissioner's seeds, best first, in place of the standings -
    // final once set (convex/infiniyoffs/rules.ts's setSeedOrder).
    seedOrder: v.optional(v.array(v.id("seasonTeams"))),
    format: v.optional(v.any()),
    formatUpdatedAt: v.optional(v.number()),
    refreshStartedAt: v.optional(v.number()),
    // The commissioner made it viewable by anyone with a link to it, no
    // sign-in needed (lib/access.ts's requireSeasonViewer).
    isPublic: v.optional(v.boolean()),
  }).index("by_season", ["seasonId"]),

  // A group stage's matchup draft (convex/infiniyoffs/draft.ts): draft
  // slots, then (opponent, week) picks, then rematch picks - team ids are
  // seasonTeams ids. One row per (season, stage), created once the regular
  // season is final.
  playoffDrafts: defineTable({
    seasonId: v.id("seasons"),
    stageId: v.string(),
    // Fixed when the regular season goes final: the drafter tier's teams in
    // seed order, and every other entrant (the draft pool).
    drafterIds: v.array(v.id("seasonTeams")),
    poolIds: v.array(v.id("seasonTeams")),
    slots: v.array(v.object({ drafterId: v.id("seasonTeams"), slot: v.number() })),
    picks: v.array(
      v.object({
        drafterId: v.id("seasonTeams"),
        opponentId: v.id("seasonTeams"),
        week: v.number(),
        pickedByUserId: v.id("users"),
        pickedAt: v.number(),
      }),
    ),
    rematches: v.array(
      v.object({
        drafterId: v.id("seasonTeams"),
        opponentId: v.id("seasonTeams"),
        week: v.number(),
        pickedByUserId: v.id("users"),
        pickedAt: v.number(),
      }),
    ),
  }).index("by_season_stage", ["seasonId", "stageId"]),

  // A group stage's groups and weekly games set by hand by the commissioner
  // (convex/infiniyoffs/rules.ts's setManualGroups), in place of the
  // stage's formation - team ids are seasonTeams ids, the first team in a
  // group heads it, and each pair is two ids. One row per (season, stage);
  // cleared with the rest when the format changes.
  playoffManualGroups: defineTable({
    seasonId: v.id("seasons"),
    stageId: v.string(),
    groups: v.array(
      v.object({
        teamIds: v.array(v.id("seasonTeams")),
        pairs: v.array(v.object({ week: v.number(), teamIds: v.array(v.id("seasonTeams")) })),
      }),
    ),
    updatedByUserId: v.id("users"),
    updatedAt: v.number(),
  }).index("by_season_stage", ["seasonId", "stageId"]),
});
