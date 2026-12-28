// Hand-built from Yahoo's documented Fantasy API JSON shapes (NOT captured
// from a live league - see the story 115 PR). Multi-dot filename on purpose:
// the Convex CLI skips it, so it never deploys.

export interface FixturePlayer {
  key: string;
  name: string;
  position: string;
  team: string;
}

// A `players` collection page as `/league/{key}/players;status=W` returns it:
// numeric-string keys plus "count", each player a field-list array.
export function playersPage(players: FixturePlayer[]) {
  const collection: Record<string, unknown> = { count: players.length };
  players.forEach((p, i) => {
    collection[String(i)] = {
      player: [
        [
          { player_key: p.key },
          { player_id: p.key.split(".").pop() },
          { name: { full: p.name, first: p.name.split(" ")[0], last: p.name.split(" ").pop() } },
          { editorial_team_abbr: p.team },
          { display_position: p.position },
        ],
        { ownership: { ownership_type: "waivers" } },
      ],
    };
  });
  return {
    fantasy_content: {
      "xml:lang": "en-US",
      league: [{ league_key: "461.l.1", name: "Fixture League" }, { players: collection }],
    },
  };
}

export function fixturePlayers(count: number, offset = 0): FixturePlayer[] {
  return Array.from({ length: count }, (_, i) => ({
    key: `461.p.${10000 + offset + i}`,
    name: `Player Number${offset + i}`,
    position: "WR",
    team: "Buf",
  }));
}

// A `/league/{key}/transactions` response: one add/drop, one plain add.
export const transactionsResponse = {
  fantasy_content: {
    league: [
      { league_key: "461.l.1" },
      {
        transactions: {
          "0": {
            transaction: [
              { transaction_key: "461.l.1.tr.7", type: "add/drop", status: "successful", timestamp: "1767225600" },
              {
                players: {
                  "0": {
                    player: [
                      [
                        { player_key: "461.p.1" },
                        { name: { full: "Dropped Guy" } },
                        { editorial_team_abbr: "Dal" },
                        { display_position: "RB" },
                      ],
                      { transaction_data: [{ type: "drop", source_type: "team" }] },
                    ],
                  },
                  "1": {
                    player: [
                      [
                        { player_key: "461.p.2" },
                        { name: { full: "Added Guy" } },
                        { editorial_team_abbr: "Dal" },
                        { display_position: "WR" },
                      ],
                      { transaction_data: [{ type: "add", destination_type: "team" }] },
                    ],
                  },
                  count: 2,
                },
              },
            ],
          },
          count: 1,
        },
      },
    ],
  },
};
