import { describe, expect, it } from "vitest";
import { buildPollInput, parseYahooTransactions } from "./transactions";
import { transactionsResponse } from "./yahoo.fixtures";

function player(
  key: string,
  name: string,
  position: string,
  team: string,
  data: Record<string, string>,
) {
  return {
    player: [
      [
        { player_key: key },
        { name: { full: name } },
        { editorial_team_abbr: team },
        { display_position: position },
      ],
      { transaction_data: [data] },
    ],
  };
}

// Documented shape (not verified live - story 141): a FAB waiver claim
// with a drop, a free agent add, a pending claim and a trade.
const response = {
  fantasy_content: {
    league: [
      { league_key: "461.l.1" },
      {
        transactions: {
          "0": {
            transaction: [
              {
                transaction_key: "461.l.1.tr.9",
                type: "add/drop",
                status: "successful",
                timestamp: "1767225600",
                faab_bid: "13",
              },
              {
                players: {
                  "0": player("461.p.2", "Added Guy", "WR", "Dal", {
                    type: "add",
                    source_type: "waivers",
                    destination_type: "team",
                    destination_team_key: "461.l.1.t.1",
                    destination_team_name: "Team One",
                  }),
                  "1": player("461.p.1", "Dropped Guy", "RB", "Dal", {
                    type: "drop",
                    source_type: "team",
                    source_team_key: "461.l.1.t.1",
                    source_team_name: "Team One",
                    destination_type: "waivers",
                  }),
                  count: 2,
                },
              },
            ],
          },
          "1": {
            transaction: [
              { transaction_key: "461.l.1.tr.8", type: "add", status: "successful", timestamp: "1767220000" },
              {
                players: {
                  "0": player("461.p.3", "Free Guy", "TE", "Buf", {
                    type: "add",
                    source_type: "freeagents",
                    destination_type: "team",
                    destination_team_key: "461.l.1.t.2",
                  }),
                },
              },
            ],
          },
          "2": {
            transaction: [
              { transaction_key: "461.l.1.tr.10", type: "add", status: "pending", timestamp: "1767230000" },
              {
                players: {
                  "0": player("461.p.4", "Pending Guy", "QB", "Buf", {
                    type: "add",
                    source_type: "waivers",
                    destination_team_key: "461.l.1.t.3",
                  }),
                },
              },
            ],
          },
          "3": {
            transaction: [
              { transaction_key: "461.l.1.tr.6", type: "trade", status: "successful", timestamp: "1767200000" },
              {
                players: {
                  "0": player("461.p.5", "Traded Guy", "RB", "Buf", {
                    type: "trade",
                    source_team_key: "461.l.1.t.2",
                    destination_team_key: "461.l.1.t.3",
                  }),
                },
              },
            ],
          },
          count: 4,
        },
      },
    ],
  },
};

describe("parseYahooTransactions", () => {
  it("reads adds and drops with their source, team and FAB bid", () => {
    expect(parseYahooTransactions(response)).toEqual([
      {
        transactionId: "yahoo:461.l.1.tr.9",
        at: 1767225600 * 1000,
        faabBid: 13,
        players: [
          {
            name: "Added Guy",
            position: "WR",
            teamAbbr: "Dal",
            kind: "add",
            source: "waivers",
            teamKey: "461.l.1.t.1",
            teamName: "Team One",
          },
          {
            name: "Dropped Guy",
            position: "RB",
            teamAbbr: "Dal",
            kind: "drop",
            teamKey: "461.l.1.t.1",
            teamName: "Team One",
          },
        ],
      },
      {
        transactionId: "yahoo:461.l.1.tr.8",
        at: 1767220000 * 1000,
        players: [
          {
            name: "Free Guy",
            position: "TE",
            teamAbbr: "Buf",
            kind: "add",
            source: "freeagents",
            teamKey: "461.l.1.t.2",
          },
        ],
      },
    ]);
  });

  it("still reads the older fixture, with no source or team", () => {
    const [txn] = parseYahooTransactions(transactionsResponse);
    expect(txn?.players.map((p) => [p.kind, p.source ?? null])).toEqual([
      ["drop", null],
      ["add", "other"],
    ]);
  });
});

describe("buildPollInput", () => {
  it("splits matched players into drops and move-check transactions", () => {
    const txns = parseYahooTransactions(response);
    const flat = txns.flatMap((txn) => txn.players.map((player) => ({ txn, player })));
    // Free Guy (index 2) didn't match.
    const input = buildPollInput(txns, flat, [
      { index: 0, fpid: 20 },
      { index: 1, fpid: 10 },
    ]);
    expect(input.drops).toEqual([
      { transactionId: "yahoo:461.l.1.tr.9", fpid: 10, droppedAt: 1767225600 * 1000 },
    ]);
    expect(input.transactions).toEqual([
      {
        transactionId: "yahoo:461.l.1.tr.9",
        at: 1767225600 * 1000,
        faabBid: 13,
        moves: [
          {
            fpid: 20,
            kind: "add",
            source: "waivers",
            platformTeamKey: "461.l.1.t.1",
            platformTeamName: "Team One",
          },
          { fpid: 10, kind: "drop", platformTeamKey: "461.l.1.t.1", platformTeamName: "Team One" },
        ],
      },
      // Logged even with no matched player, flagged so its players are
      // matched again on later polls (story 201).
      {
        transactionId: "yahoo:461.l.1.tr.8",
        at: 1767220000 * 1000,
        unmatchedPlayers: true,
        moves: [],
      },
    ]);
    expect(input.resolvedUnmatched).toEqual([]);
  });

  it("flags a new transaction whose drop didn't match, keeping its matched add", () => {
    const txns = parseYahooTransactions(response);
    const flat = txns.flatMap((txn) => txn.players.map((player) => ({ txn, player })));
    // Dropped Guy (index 1) didn't match.
    const input = buildPollInput(txns, flat, [
      { index: 0, fpid: 20 },
      { index: 2, fpid: 30 },
    ]);
    expect(input.drops).toEqual([]);
    expect(input.transactions[0]).toMatchObject({
      transactionId: "yahoo:461.l.1.tr.9",
      unmatchedPlayers: true,
      moves: [{ fpid: 20, kind: "add" }],
    });
    expect(input.transactions[1]).not.toHaveProperty("unmatchedPlayers");
  });

  it("retries a read transaction for its drops only, resolved once all match", () => {
    const txns = parseYahooTransactions(response);
    const flat = txns.flatMap((txn) => txn.players.map((player) => ({ txn, player })));
    const retry = new Set(["yahoo:461.l.1.tr.9"]);

    // Dropped Guy still doesn't match: no drop, still retried.
    const still = buildPollInput(txns, flat, [{ index: 0, fpid: 20 }], retry);
    expect(still.drops).toEqual([]);
    expect(still.transactions.map((txn) => txn.transactionId)).toEqual(["yahoo:461.l.1.tr.8"]);
    expect(still.resolvedUnmatched).toEqual([]);

    // He matches: his drop goes to drop detection, the move check doesn't
    // read the transaction again, and it stops being retried.
    const matched = buildPollInput(
      txns,
      flat,
      [
        { index: 0, fpid: 20 },
        { index: 1, fpid: 10 },
      ],
      retry,
    );
    expect(matched.drops).toEqual([
      { transactionId: "yahoo:461.l.1.tr.9", fpid: 10, droppedAt: 1767225600 * 1000 },
    ]);
    expect(matched.transactions.map((txn) => txn.transactionId)).toEqual(["yahoo:461.l.1.tr.8"]);
    expect(matched.resolvedUnmatched).toEqual(["yahoo:461.l.1.tr.9"]);
  });
});
