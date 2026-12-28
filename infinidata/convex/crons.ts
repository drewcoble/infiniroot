import { cronJobs } from 'convex/server'
import { internal } from './_generated/api'
import { SYNC_INTERVAL_MINUTES } from './infinileague/auction/platformSync'

const crons = cronJobs()

// Refetch draft projections + players/rankings/player-points (all Sleeper)
// once a day. No `week` arg - fetchAllInternal auto-detects the current NFL
// week via Sleeper's state endpoint on every run (cron args are static at
// deploy time, so a hardcoded value here would never update on its own).
// Injuries are NOT part of this anymore - see the dedicated cron below.
//
// Calls fetchAllInternal, NOT the public api.fetchAllData.fetchAll - a
// cron-triggered call has no signed-in user (ctx.auth.getUserIdentity() is
// always null here), so the public action's requireSuperAdmin gate would
// throw on every run. See fetchAllData.ts's comment on fetchAllInternal.
crons.cron(
  'fetch draft data',
  '0 12 * * *',
  internal.fetchAllData.fetchAllInternal,
  {},
)

// Tank01's depth charts, once a day - a separate cron entry rather than
// folded into fetchAllInternal above, so a Tank01-side failure (missing
// TANK01_API_KEY, rate limit) can never take down the existing Sleeper/ESPN
// refresh those other actions depend on. Same '0 12 * * *' cadence as
// fetchAllInternal - one bulk call/day is what the free-tier 1,000/month cap
// (see TANK01.md) is sized for; do not add per-player or more-frequent
// Tank01 calls without revisiting that budget.
crons.cron(
  'fetch tank01 depth charts',
  '0 12 * * *',
  internal.tank01.depthCharts.fetchDepthChartsInternal,
  {},
)

// Tank01's weekly game schedule - re-enabled (was parked): infinifaab's
// Sleeper bid-eligibility now directly gates on kickoff time (see
// convex/infinileague/auction/eligibility.ts and drops.ts's pin-to-weekly
// check), making fresh nflGames data
// a hard dependency rather than the abandoned drop-derived waiver-clear
// computation this used to only feed. Every 6h (not once/day like the
// depth-charts cron above) since staleness here now has real bidding
// consequences, not just a cosmetic "clears a bit late" - still well within
// Tank01's 1,000/month free-tier cap (see TANK01.md) alongside that daily
// depth-chart call. Each run also backfills/refreshes the remaining weeks'
// slates (infinileague's Matchup tab browses future weeks), but only weeks
// never synced or a week stale - see tank01/schedule.ts.
crons.cron(
  'fetch tank01 nfl schedule',
  '0 */6 * * *',
  internal.tank01.schedule.fetchScheduleInternal,
  {},
)

// Sleeper's injury_status et al, split out from the once-a-day fetch above
// into its own frequent cron - a stale "Questionable" tag has real fantasy
// consequences (start/sit, waiver claims) well before the next daily sync
// would catch it. Reuses the same Sleeper "projections" endpoint (no
// dedicated injury endpoint exists), but writes only the injury tables (see
// sleeper/injuries.ts), skipping the fetch above's much heavier players/
// projections/rankings/providerProjections writes. Payload is ~2MB/run
// regardless of cadence (one combined-position call, no per-player
// pagination), well within Sleeper's own informal rate-limit guidance (see
// sleeper/client.ts) even at this frequency. convex/injuries.ts's
// applyInjuryFetch writes nothing for a player whose Sleeper data hasn't
// changed, so a quiet run is write-free (no re-run of every query reading
// the injuries table) and this cadence doesn't inflate injurySnapshots
// history - it only shrinks how long a real change takes to be captured.
crons.interval(
  'fetch injury updates',
  { minutes: 15 },
  internal.sleeper.injuries.fetchInjuriesInternal,
  {},
)

// infinifaab's waiver-eligibility refresh - much more frequent than every
// other cron here on purpose: a stale read risks declaring an auction
// winner for a player someone already grabbed for real on the actual
// platform (see schema.ts's waiverPlayers comment). Yahoo-only now (see
// waiverSync.ts's own comment) - a no-op for every Sleeper-linked or
// disabled league.
crons.interval(
  'refresh waiver-eligible players',
  { minutes: 20 },
  internal.infinileague.auction.waiverSync.refreshAllSeasons,
  {},
)

// Detects dropped players on every provider and puts each in a later day's
// daily auction run (see convex/infinileague/auction/drops.ts). Same 20-min
// cadence as the refresh above, a no-op for every disabled league.
crons.interval(
  'detect player drops',
  { minutes: 20 },
  internal.infinileague.auction.drops.detectDropsAllSeasons,
  {},
)

// InfiniFaab's scheduled roster (and platform FAAB spent) sync for every
// auction-enabled league, so closes and the board never depend on someone
// opening InfiniLeague. Schedules one staggered sync per league - see
// convex/infinileague/auction/platformSync.ts. Every close also syncs
// right before it, on top of this. Every 30 minutes keeps a Yahoo league
// to a few calls per run (one rosters call plus standings and settings).
crons.interval(
  'sync auction rosters',
  { minutes: SYNC_INTERVAL_MINUTES },
  internal.infinileague.auction.platformSync.scheduleAuctionSyncs,
  {},
)

// Catches a dead commissioner Yahoo token between syncs: refreshes each
// auction commissioner's token and, if Yahoo refuses, raises the reconnect
// alert and emails the link (infinidraft/yahoo/alerts.ts).
crons.interval(
  'watch yahoo tokens',
  { hours: 1 },
  internal.infinidraft.yahoo.alerts.watchYahooTokens,
  {},
)

// Self-healing backstop for auction cycles - the precise close for each
// cycle is its own ctx.scheduler.runAt call (see convex/infinileague/
// auction/cycles.ts), this just makes sure a weekly cycle exists whenever
// one should (and self-heals any cycle type whose close job was somehow
// lost). Same 15-min-ish cadence as the waiver refresh above.
crons.interval(
  'ensure auction cycles',
  { minutes: 15 },
  internal.infinileague.auction.cycles.ensureAuctionCycles,
  {},
)

// Story 120: leagues that keep teams out of the playoffs from bidding
// re-read their bracket (convex/infinileague/auction/calendar.ts). Only
// those leagues are read, and Yahoo's bracket is cached for an hour.
crons.interval(
  'refresh auction playoff eliminations',
  { hours: 2 },
  internal.infinileague.auction.calendar.refreshPlayoffEliminations,
  {},
)

// InfiniFaab's alerts are kept 60 days (convex/infinileague/auction/
// alerts.ts's purgeOldAlerts deletes older ones a batch at a time).
crons.daily(
  'purge old InfiniFaab alerts',
  { hourUTC: 9, minuteUTC: 15 },
  internal.infinileague.auction.alerts.purgeOldAlerts,
  {},
)

// Resend's delivery events are kept 90 days (convex/emailEvents.ts's
// purgeOldEmailEvents deletes older ones 100 at a time). The do-not-send
// list itself (emailSuppressions) is never purged.
crons.daily(
  'purge old email events',
  { hourUTC: 9, minuteUTC: 30 },
  internal.emailEvents.purgeOldEmailEvents,
  {},
)

// Live in-game fantasy points for infinileague's Players tab (see
// convex/sleeper/livePoints.ts). Every run first checks nflGames for a game
// inside its kickoff window and returns immediately otherwise, so outside
// game time this is one tiny query per run - no Sleeper call, no write.
crons.interval(
  'poll live player points',
  { minutes: 2 },
  internal.sleeper.livePoints.pollLivePointsInternal,
  {},
)

export default crons
