/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as auth from "../auth.js";
import type * as authPasswordReset from "../authPasswordReset.js";
import type * as crons from "../crons.js";
import type * as defenseMatchups from "../defenseMatchups.js";
import type * as draftType from "../draftType.js";
import type * as draftValues from "../draftValues.js";
import type * as espn_client from "../espn/client.js";
import type * as espn_league from "../espn/league.js";
import type * as espn_leagueSettingsMapping from "../espn/leagueSettingsMapping.js";
import type * as espn_rankings from "../espn/rankings.js";
import type * as espn_scoreboard from "../espn/scoreboard.js";
import type * as espn_transactions from "../espn/transactions.js";
import type * as fetchAllData from "../fetchAllData.js";
import type * as genericLeague from "../genericLeague.js";
import type * as http from "../http.js";
import type * as infinidraft_billing_actions from "../infinidraft/billing/actions.js";
import type * as infinidraft_billing_mutations from "../infinidraft/billing/mutations.js";
import type * as infinidraft_billing_pricing from "../infinidraft/billing/pricing.js";
import type * as infinidraft_billing_queries from "../infinidraft/billing/queries.js";
import type * as infinidraft_billing_stripeClient from "../infinidraft/billing/stripeClient.js";
import type * as infinidraft_billing_webhookHandler from "../infinidraft/billing/webhookHandler.js";
import type * as infinidraft_draft_board from "../infinidraft/draft/board.js";
import type * as infinidraft_draft_budgetAutoAdjust from "../infinidraft/draft/budgetAutoAdjust.js";
import type * as infinidraft_draft_consistency from "../infinidraft/draft/consistency.js";
import type * as infinidraft_draft_customPlayers from "../infinidraft/draft/customPlayers.js";
import type * as infinidraft_draft_draftOrder from "../infinidraft/draft/draftOrder.js";
import type * as infinidraft_draft_draftSyncShared from "../infinidraft/draft/draftSyncShared.js";
import type * as infinidraft_draft_fetchHelpers from "../infinidraft/draft/fetchHelpers.js";
import type * as infinidraft_draft_history from "../infinidraft/draft/history.js";
import type * as infinidraft_draft_insights from "../infinidraft/draft/insights.js";
import type * as infinidraft_draft_keeperRules from "../infinidraft/draft/keeperRules.js";
import type * as infinidraft_draft_lifecycle from "../infinidraft/draft/lifecycle.js";
import type * as infinidraft_draft_lineupOptimizer from "../infinidraft/draft/lineupOptimizer.js";
import type * as infinidraft_draft_manualHistory from "../infinidraft/draft/manualHistory.js";
import type * as infinidraft_draft_nominationOrder from "../infinidraft/draft/nominationOrder.js";
import type * as infinidraft_draft_pickOrder from "../infinidraft/draft/pickOrder.js";
import type * as infinidraft_draft_pickSlots from "../infinidraft/draft/pickSlots.js";
import type * as infinidraft_draft_picks from "../infinidraft/draft/picks.js";
import type * as infinidraft_draft_plan from "../infinidraft/draft/plan.js";
import type * as infinidraft_draft_playerDetail from "../infinidraft/draft/playerDetail.js";
import type * as infinidraft_draft_reportCard from "../infinidraft/draft/reportCard.js";
import type * as infinidraft_draft_status from "../infinidraft/draft/status.js";
import type * as infinidraft_draft_tags from "../infinidraft/draft/tags.js";
import type * as infinidraft_draft_teams from "../infinidraft/draft/teams.js";
import type * as infinidraft_draft_tiers from "../infinidraft/draft/tiers.js";
import type * as infinidraft_gemini_client from "../infinidraft/gemini/client.js";
import type * as infinidraft_gemini_preDraftInsights from "../infinidraft/gemini/preDraftInsights.js";
import type * as infinidraft_gemini_reportSummary from "../infinidraft/gemini/reportSummary.js";
import type * as infinidraft_sharing_invites from "../infinidraft/sharing/invites.js";
import type * as infinidraft_yahoo_alerts from "../infinidraft/yahoo/alerts.js";
import type * as infinidraft_yahoo_cache from "../infinidraft/yahoo/cache.js";
import type * as infinidraft_yahoo_client from "../infinidraft/yahoo/client.js";
import type * as infinidraft_yahoo_draftSync from "../infinidraft/yahoo/draftSync.js";
import type * as infinidraft_yahoo_league from "../infinidraft/yahoo/league.js";
import type * as infinidraft_yahoo_leagueSettingsMapping from "../infinidraft/yahoo/leagueSettingsMapping.js";
import type * as infinidraft_yahoo_oauth from "../infinidraft/yahoo/oauth.js";
import type * as infinidraft_yahoo_transactions from "../infinidraft/yahoo/transactions.js";
import type * as infinidraft_yahoo_waivers from "../infinidraft/yahoo/waivers.js";
import type * as infinileague_auction_bids from "../infinileague/auction/bids.js";
import type * as infinileague_auction_cycleScope from "../infinileague/auction/cycleScope.js";
import type * as infinileague_auction_cycles from "../infinileague/auction/cycles.js";
import type * as infinileague_auction_dropList from "../infinileague/auction/dropList.js";
import type * as infinileague_auction_drops from "../infinileague/auction/drops.js";
import type * as infinileague_auction_eligibility from "../infinileague/auction/eligibility.js";
import type * as infinileague_auction_invites from "../infinileague/auction/invites.js";
import type * as infinileague_auction_ledger from "../infinileague/auction/ledger.js";
import type * as infinileague_auction_participant from "../infinileague/auction/participant.js";
import type * as infinileague_auction_platformSync from "../infinileague/auction/platformSync.js";
import type * as infinileague_auction_players from "../infinileague/auction/players.js";
import type * as infinileague_auction_ranking from "../infinileague/auction/ranking.js";
import type * as infinileague_auction_settings from "../infinileague/auction/settings.js";
import type * as infinileague_auction_settingsCheck from "../infinileague/auction/settingsCheck.js";
import type * as infinileague_auction_waiverOrder from "../infinileague/auction/waiverOrder.js";
import type * as infinileague_auction_waiverPlayersData from "../infinileague/auction/waiverPlayersData.js";
import type * as infinileague_auction_waiverSync from "../infinileague/auction/waiverSync.js";
import type * as infinileague_injuryAssessment from "../infinileague/injuryAssessment.js";
import type * as infinileague_season_eliminationWatch from "../infinileague/season/eliminationWatch.js";
import type * as infinileague_season_faabValues from "../infinileague/season/faabValues.js";
import type * as infinileague_season_gameLog from "../infinileague/season/gameLog.js";
import type * as infinileague_season_matchup from "../infinileague/season/matchup.js";
import type * as infinileague_season_matchupDifficulty from "../infinileague/season/matchupDifficulty.js";
import type * as infinileague_season_playoffs from "../infinileague/season/playoffs.js";
import type * as infinileague_season_powerRankings from "../infinileague/season/powerRankings.js";
import type * as infinileague_season_projectedStandings from "../infinileague/season/projectedStandings.js";
import type * as infinileague_season_rankHistory from "../infinileague/season/rankHistory.js";
import type * as infinileague_season_rosterPlayers from "../infinileague/season/rosterPlayers.js";
import type * as infinileague_season_schedule from "../infinileague/season/schedule.js";
import type * as infinileague_season_standings from "../infinileague/season/standings.js";
import type * as infinileague_season_teamRoster from "../infinileague/season/teamRoster.js";
import type * as infinileague_season_teams from "../infinileague/season/teams.js";
import type * as infinileague_season_tournaments from "../infinileague/season/tournaments.js";
import type * as infinileague_season_tradeSuggestions from "../infinileague/season/tradeSuggestions.js";
import type * as infinileague_season_tradeValues from "../infinileague/season/tradeValues.js";
import type * as infinileague_season_usage from "../infinileague/season/usage.js";
import type * as infinileague_season_weekInjuries from "../infinileague/season/weekInjuries.js";
import type * as infiniyoffs_access from "../infiniyoffs/access.js";
import type * as infiniyoffs_draft from "../infiniyoffs/draft.js";
import type * as infiniyoffs_leagues from "../infiniyoffs/leagues.js";
import type * as infiniyoffs_members from "../infiniyoffs/members.js";
import type * as infiniyoffs_reads from "../infiniyoffs/reads.js";
import type * as infiniyoffs_refresh from "../infiniyoffs/refresh.js";
import type * as infiniyoffs_rules from "../infiniyoffs/rules.js";
import type * as infiniyoffs_scores from "../infiniyoffs/scores.js";
import type * as infiniyoffs_season from "../infiniyoffs/season.js";
import type * as infiniyoffs_setup from "../infiniyoffs/setup.js";
import type * as injuries from "../injuries.js";
import type * as injurySnapshots from "../injurySnapshots.js";
import type * as jev_client from "../jev/client.js";
import type * as jev_validators from "../jev/validators.js";
import type * as leagueType from "../leagueType.js";
import type * as leagues from "../leagues.js";
import type * as lib_access from "../lib/access.js";
import type * as lib_auctionClose from "../lib/auctionClose.js";
import type * as lib_dataFetch from "../lib/dataFetch.js";
import type * as lib_dropList from "../lib/dropList.js";
import type * as lib_dstScoring from "../lib/dstScoring.js";
import type * as lib_email from "../lib/email.js";
import type * as lib_entitlements from "../lib/entitlements.js";
import type * as lib_env from "../lib/env.js";
import type * as lib_faab from "../lib/faab.js";
import type * as lib_faabLedger from "../lib/faabLedger.js";
import type * as lib_leagueShape from "../lib/leagueShape.js";
import type * as lib_liveGames from "../lib/liveGames.js";
import type * as lib_matchupCalibration from "../lib/matchupCalibration.js";
import type * as lib_matchupDifficulty from "../lib/matchupDifficulty.js";
import type * as lib_platformPosition from "../lib/platformPosition.js";
import type * as lib_playerValue from "../lib/playerValue.js";
import type * as lib_playoffRules_bracketMath from "../lib/playoffRules/bracketMath.js";
import type * as lib_playoffRules_carryOver from "../lib/playoffRules/carryOver.js";
import type * as lib_playoffRules_doubleElim from "../lib/playoffRules/doubleElim.js";
import type * as lib_playoffRules_evaluate from "../lib/playoffRules/evaluate.js";
import type * as lib_playoffRules_format from "../lib/playoffRules/format.js";
import type * as lib_playoffRules_presets from "../lib/playoffRules/presets.js";
import type * as lib_playoffRules_serpentine from "../lib/playoffRules/serpentine.js";
import type * as lib_playoffRules_validate from "../lib/playoffRules/validate.js";
import type * as lib_rosterSlots from "../lib/rosterSlots.js";
import type * as lib_sameJson from "../lib/sameJson.js";
import type * as lib_seasonTeams from "../lib/seasonTeams.js";
import type * as lib_statsEqual from "../lib/statsEqual.js";
import type * as lib_syncHash from "../lib/syncHash.js";
import type * as lib_timezone from "../lib/timezone.js";
import type * as lib_usageCalibration from "../lib/usageCalibration.js";
import type * as lib_usageScore from "../lib/usageScore.js";
import type * as lib_waiverSettingsCheck from "../lib/waiverSettingsCheck.js";
import type * as lib_weekPoints from "../lib/weekPoints.js";
import type * as nflSchedule from "../nflSchedule.js";
import type * as nflState from "../nflState.js";
import type * as playerNameMatch from "../playerNameMatch.js";
import type * as playerPoints from "../playerPoints.js";
import type * as players from "../players.js";
import type * as positions from "../positions.js";
import type * as projectionBlending from "../projectionBlending.js";
import type * as projections from "../projections.js";
import type * as providerProjections from "../providerProjections.js";
import type * as rankings from "../rankings.js";
import type * as rosProjTotals from "../rosProjTotals.js";
import type * as rosVor from "../rosVor.js";
import type * as rosterSync from "../rosterSync.js";
import type * as scoring from "../scoring.js";
import type * as seasonTeams from "../seasonTeams.js";
import type * as sleeper_client from "../sleeper/client.js";
import type * as sleeper_draftSync from "../sleeper/draftSync.js";
import type * as sleeper_injuries from "../sleeper/injuries.js";
import type * as sleeper_league from "../sleeper/league.js";
import type * as sleeper_leagueSettingsMapping from "../sleeper/leagueSettingsMapping.js";
import type * as sleeper_livePoints from "../sleeper/livePoints.js";
import type * as sleeper_playerLinks from "../sleeper/playerLinks.js";
import type * as sleeper_playerPoints from "../sleeper/playerPoints.js";
import type * as sleeper_projections from "../sleeper/projections.js";
import type * as sleeper_state from "../sleeper/state.js";
import type * as sleeper_transactions from "../sleeper/transactions.js";
import type * as standardValues from "../standardValues.js";
import type * as syncHashes from "../syncHashes.js";
import type * as tank01_client from "../tank01/client.js";
import type * as tank01_depthCharts from "../tank01/depthCharts.js";
import type * as tank01_depthChartsData from "../tank01/depthChartsData.js";
import type * as tank01_schedule from "../tank01/schedule.js";
import type * as tank01_scheduleData from "../tank01/scheduleData.js";
import type * as users from "../users.js";
import type * as valueGaps from "../valueGaps.js";
import type * as weekPositionRanks from "../weekPositionRanks.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  auth: typeof auth;
  authPasswordReset: typeof authPasswordReset;
  crons: typeof crons;
  defenseMatchups: typeof defenseMatchups;
  draftType: typeof draftType;
  draftValues: typeof draftValues;
  "espn/client": typeof espn_client;
  "espn/league": typeof espn_league;
  "espn/leagueSettingsMapping": typeof espn_leagueSettingsMapping;
  "espn/rankings": typeof espn_rankings;
  "espn/scoreboard": typeof espn_scoreboard;
  "espn/transactions": typeof espn_transactions;
  fetchAllData: typeof fetchAllData;
  genericLeague: typeof genericLeague;
  http: typeof http;
  "infinidraft/billing/actions": typeof infinidraft_billing_actions;
  "infinidraft/billing/mutations": typeof infinidraft_billing_mutations;
  "infinidraft/billing/pricing": typeof infinidraft_billing_pricing;
  "infinidraft/billing/queries": typeof infinidraft_billing_queries;
  "infinidraft/billing/stripeClient": typeof infinidraft_billing_stripeClient;
  "infinidraft/billing/webhookHandler": typeof infinidraft_billing_webhookHandler;
  "infinidraft/draft/board": typeof infinidraft_draft_board;
  "infinidraft/draft/budgetAutoAdjust": typeof infinidraft_draft_budgetAutoAdjust;
  "infinidraft/draft/consistency": typeof infinidraft_draft_consistency;
  "infinidraft/draft/customPlayers": typeof infinidraft_draft_customPlayers;
  "infinidraft/draft/draftOrder": typeof infinidraft_draft_draftOrder;
  "infinidraft/draft/draftSyncShared": typeof infinidraft_draft_draftSyncShared;
  "infinidraft/draft/fetchHelpers": typeof infinidraft_draft_fetchHelpers;
  "infinidraft/draft/history": typeof infinidraft_draft_history;
  "infinidraft/draft/insights": typeof infinidraft_draft_insights;
  "infinidraft/draft/keeperRules": typeof infinidraft_draft_keeperRules;
  "infinidraft/draft/lifecycle": typeof infinidraft_draft_lifecycle;
  "infinidraft/draft/lineupOptimizer": typeof infinidraft_draft_lineupOptimizer;
  "infinidraft/draft/manualHistory": typeof infinidraft_draft_manualHistory;
  "infinidraft/draft/nominationOrder": typeof infinidraft_draft_nominationOrder;
  "infinidraft/draft/pickOrder": typeof infinidraft_draft_pickOrder;
  "infinidraft/draft/pickSlots": typeof infinidraft_draft_pickSlots;
  "infinidraft/draft/picks": typeof infinidraft_draft_picks;
  "infinidraft/draft/plan": typeof infinidraft_draft_plan;
  "infinidraft/draft/playerDetail": typeof infinidraft_draft_playerDetail;
  "infinidraft/draft/reportCard": typeof infinidraft_draft_reportCard;
  "infinidraft/draft/status": typeof infinidraft_draft_status;
  "infinidraft/draft/tags": typeof infinidraft_draft_tags;
  "infinidraft/draft/teams": typeof infinidraft_draft_teams;
  "infinidraft/draft/tiers": typeof infinidraft_draft_tiers;
  "infinidraft/gemini/client": typeof infinidraft_gemini_client;
  "infinidraft/gemini/preDraftInsights": typeof infinidraft_gemini_preDraftInsights;
  "infinidraft/gemini/reportSummary": typeof infinidraft_gemini_reportSummary;
  "infinidraft/sharing/invites": typeof infinidraft_sharing_invites;
  "infinidraft/yahoo/alerts": typeof infinidraft_yahoo_alerts;
  "infinidraft/yahoo/cache": typeof infinidraft_yahoo_cache;
  "infinidraft/yahoo/client": typeof infinidraft_yahoo_client;
  "infinidraft/yahoo/draftSync": typeof infinidraft_yahoo_draftSync;
  "infinidraft/yahoo/league": typeof infinidraft_yahoo_league;
  "infinidraft/yahoo/leagueSettingsMapping": typeof infinidraft_yahoo_leagueSettingsMapping;
  "infinidraft/yahoo/oauth": typeof infinidraft_yahoo_oauth;
  "infinidraft/yahoo/transactions": typeof infinidraft_yahoo_transactions;
  "infinidraft/yahoo/waivers": typeof infinidraft_yahoo_waivers;
  "infinileague/auction/bids": typeof infinileague_auction_bids;
  "infinileague/auction/cycleScope": typeof infinileague_auction_cycleScope;
  "infinileague/auction/cycles": typeof infinileague_auction_cycles;
  "infinileague/auction/dropList": typeof infinileague_auction_dropList;
  "infinileague/auction/drops": typeof infinileague_auction_drops;
  "infinileague/auction/eligibility": typeof infinileague_auction_eligibility;
  "infinileague/auction/invites": typeof infinileague_auction_invites;
  "infinileague/auction/ledger": typeof infinileague_auction_ledger;
  "infinileague/auction/participant": typeof infinileague_auction_participant;
  "infinileague/auction/platformSync": typeof infinileague_auction_platformSync;
  "infinileague/auction/players": typeof infinileague_auction_players;
  "infinileague/auction/ranking": typeof infinileague_auction_ranking;
  "infinileague/auction/settings": typeof infinileague_auction_settings;
  "infinileague/auction/settingsCheck": typeof infinileague_auction_settingsCheck;
  "infinileague/auction/waiverOrder": typeof infinileague_auction_waiverOrder;
  "infinileague/auction/waiverPlayersData": typeof infinileague_auction_waiverPlayersData;
  "infinileague/auction/waiverSync": typeof infinileague_auction_waiverSync;
  "infinileague/injuryAssessment": typeof infinileague_injuryAssessment;
  "infinileague/season/eliminationWatch": typeof infinileague_season_eliminationWatch;
  "infinileague/season/faabValues": typeof infinileague_season_faabValues;
  "infinileague/season/gameLog": typeof infinileague_season_gameLog;
  "infinileague/season/matchup": typeof infinileague_season_matchup;
  "infinileague/season/matchupDifficulty": typeof infinileague_season_matchupDifficulty;
  "infinileague/season/playoffs": typeof infinileague_season_playoffs;
  "infinileague/season/powerRankings": typeof infinileague_season_powerRankings;
  "infinileague/season/projectedStandings": typeof infinileague_season_projectedStandings;
  "infinileague/season/rankHistory": typeof infinileague_season_rankHistory;
  "infinileague/season/rosterPlayers": typeof infinileague_season_rosterPlayers;
  "infinileague/season/schedule": typeof infinileague_season_schedule;
  "infinileague/season/standings": typeof infinileague_season_standings;
  "infinileague/season/teamRoster": typeof infinileague_season_teamRoster;
  "infinileague/season/teams": typeof infinileague_season_teams;
  "infinileague/season/tournaments": typeof infinileague_season_tournaments;
  "infinileague/season/tradeSuggestions": typeof infinileague_season_tradeSuggestions;
  "infinileague/season/tradeValues": typeof infinileague_season_tradeValues;
  "infinileague/season/usage": typeof infinileague_season_usage;
  "infinileague/season/weekInjuries": typeof infinileague_season_weekInjuries;
  "infiniyoffs/access": typeof infiniyoffs_access;
  "infiniyoffs/draft": typeof infiniyoffs_draft;
  "infiniyoffs/leagues": typeof infiniyoffs_leagues;
  "infiniyoffs/members": typeof infiniyoffs_members;
  "infiniyoffs/reads": typeof infiniyoffs_reads;
  "infiniyoffs/refresh": typeof infiniyoffs_refresh;
  "infiniyoffs/rules": typeof infiniyoffs_rules;
  "infiniyoffs/scores": typeof infiniyoffs_scores;
  "infiniyoffs/season": typeof infiniyoffs_season;
  "infiniyoffs/setup": typeof infiniyoffs_setup;
  injuries: typeof injuries;
  injurySnapshots: typeof injurySnapshots;
  "jev/client": typeof jev_client;
  "jev/validators": typeof jev_validators;
  leagueType: typeof leagueType;
  leagues: typeof leagues;
  "lib/access": typeof lib_access;
  "lib/auctionClose": typeof lib_auctionClose;
  "lib/dataFetch": typeof lib_dataFetch;
  "lib/dropList": typeof lib_dropList;
  "lib/dstScoring": typeof lib_dstScoring;
  "lib/email": typeof lib_email;
  "lib/entitlements": typeof lib_entitlements;
  "lib/env": typeof lib_env;
  "lib/faab": typeof lib_faab;
  "lib/faabLedger": typeof lib_faabLedger;
  "lib/leagueShape": typeof lib_leagueShape;
  "lib/liveGames": typeof lib_liveGames;
  "lib/matchupCalibration": typeof lib_matchupCalibration;
  "lib/matchupDifficulty": typeof lib_matchupDifficulty;
  "lib/platformPosition": typeof lib_platformPosition;
  "lib/playerValue": typeof lib_playerValue;
  "lib/playoffRules/bracketMath": typeof lib_playoffRules_bracketMath;
  "lib/playoffRules/carryOver": typeof lib_playoffRules_carryOver;
  "lib/playoffRules/doubleElim": typeof lib_playoffRules_doubleElim;
  "lib/playoffRules/evaluate": typeof lib_playoffRules_evaluate;
  "lib/playoffRules/format": typeof lib_playoffRules_format;
  "lib/playoffRules/presets": typeof lib_playoffRules_presets;
  "lib/playoffRules/serpentine": typeof lib_playoffRules_serpentine;
  "lib/playoffRules/validate": typeof lib_playoffRules_validate;
  "lib/rosterSlots": typeof lib_rosterSlots;
  "lib/sameJson": typeof lib_sameJson;
  "lib/seasonTeams": typeof lib_seasonTeams;
  "lib/statsEqual": typeof lib_statsEqual;
  "lib/syncHash": typeof lib_syncHash;
  "lib/timezone": typeof lib_timezone;
  "lib/usageCalibration": typeof lib_usageCalibration;
  "lib/usageScore": typeof lib_usageScore;
  "lib/waiverSettingsCheck": typeof lib_waiverSettingsCheck;
  "lib/weekPoints": typeof lib_weekPoints;
  nflSchedule: typeof nflSchedule;
  nflState: typeof nflState;
  playerNameMatch: typeof playerNameMatch;
  playerPoints: typeof playerPoints;
  players: typeof players;
  positions: typeof positions;
  projectionBlending: typeof projectionBlending;
  projections: typeof projections;
  providerProjections: typeof providerProjections;
  rankings: typeof rankings;
  rosProjTotals: typeof rosProjTotals;
  rosVor: typeof rosVor;
  rosterSync: typeof rosterSync;
  scoring: typeof scoring;
  seasonTeams: typeof seasonTeams;
  "sleeper/client": typeof sleeper_client;
  "sleeper/draftSync": typeof sleeper_draftSync;
  "sleeper/injuries": typeof sleeper_injuries;
  "sleeper/league": typeof sleeper_league;
  "sleeper/leagueSettingsMapping": typeof sleeper_leagueSettingsMapping;
  "sleeper/livePoints": typeof sleeper_livePoints;
  "sleeper/playerLinks": typeof sleeper_playerLinks;
  "sleeper/playerPoints": typeof sleeper_playerPoints;
  "sleeper/projections": typeof sleeper_projections;
  "sleeper/state": typeof sleeper_state;
  "sleeper/transactions": typeof sleeper_transactions;
  standardValues: typeof standardValues;
  syncHashes: typeof syncHashes;
  "tank01/client": typeof tank01_client;
  "tank01/depthCharts": typeof tank01_depthCharts;
  "tank01/depthChartsData": typeof tank01_depthChartsData;
  "tank01/schedule": typeof tank01_schedule;
  "tank01/scheduleData": typeof tank01_scheduleData;
  users: typeof users;
  valueGaps: typeof valueGaps;
  weekPositionRanks: typeof weekPositionRanks;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
