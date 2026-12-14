import { useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ActionIcon, Button, Group, SimpleGrid, Stack, Text } from "@mantine/core";
import { ChevronRight, Plus, Trash2 } from "lucide-react";
import { AppHeader } from "../components/AppHeader";
import { useLoadingSplash } from "@shared/LoadingSplash";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import { pillStyle } from "@shared/glass/pills";
import { TeamLogo } from "@shared/glass/TeamLogo";
import { PageContainer } from "@shared/PageContainer";
import { getErrorMessage } from "@shared/errors";
import { groupSeasonsByLeague } from "@shared/leagueGroups";
import { RemoveLeagueModal } from "@shared/RemoveLeagueModal";
import { useMyAuctionSeasons, type LinkedSeason } from "@shared-core/useMyAuctionSeasons";
import { useSetAuctionEnabled } from "@shared-core/useSetAuctionEnabled";
import { seasonPlace } from "../lib/leagueSeasons";
import type { GenericId as Id } from "convex/values";

export const Route = createFileRoute("/")({
  component: Dashboard,
});

// infinifaab's league picker - every season the signed-in user can run an
// auction for, whether they own it or were invited onto one of its teams
// (see api.leagues.listMyAuctionSeasons), grouped by leagueId same as the
// other two apps' own dashboards.
function Dashboard() {
  const seasonsList = useMyAuctionSeasons();
  const [removingSeason, setRemovingSeason] = useState<LinkedSeason | null>(null);

  const leagueGroups = groupSeasonsByLeague(seasonsList ?? []).sort((a, b) =>
    a.latest.name.localeCompare(b.latest.name),
  );

  useLoadingSplash(seasonsList === undefined);

  return (
    <PageContainer>
      <Stack gap="lg">
        <AppHeader />
        {seasonsList === undefined ? null : leagueGroups.length === 0 ? (
          <Stack gap="md" py="xl" align="center">
            <Text c="dimmed">No leagues yet.</Text>
            <Group>
              <Link to="/add-league">
                <Button
                  component="span"
                  leftSection={<Plus size={16} />}
                >
                  Add League
                </Button>
              </Link>
            </Group>
          </Stack>
        ) : (
          <>
            <Group justify="flex-end">
              <Link to="/add-league">
                <Button
                  component="span"
                  variant="default"
                  leftSection={<Plus size={16} />}
                >
                  Add League
                </Button>
              </Link>
            </Group>
            <SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }} spacing="sm">
              {leagueGroups.map(({ latest, seasons }) => (
                <LeagueCard
                  key={latest.leagueId}
                  season={latest}
                  previous={seasonPlace(seasons, latest._id).previous}
                  onRemove={() => setRemovingSeason(latest)}
                />
              ))}
            </SimpleGrid>
          </>
        )}
      </Stack>
      <RemoveLeagueModal season={removingSeason} onClose={() => setRemovingSeason(null)} />
    </PageContainer>
  );
}

// Glass league card, same logo/name/season shape as infinileague's and
// infiniyoffs' dashboards. A league whose weekly auction isn't enabled yet
// isn't navigable at all (the /league/$leagueId shell itself blocks entry -
// see route.tsx), so its card is the one place that action lives: owners
// get an inline Enable button, non-owners an "Off" pill. An owner's card
// also shows a "Check settings" pill while the league's platform waiver
// settings need a change (story 86). Only owners get the
// remove button - deleteLeague is owner-only, and an invited member removing
// it would wipe it for the whole league anyway.
// A league that just started a new season (story 114) keeps a link to last
// season's results while the new auction is off - the card itself isn't a
// link then. Once it's on, the Results tab links back instead.
function LeagueCard({
  season,
  previous,
  onRemove,
}: {
  season: LinkedSeason;
  previous: LinkedSeason | undefined;
  onRemove: () => void;
}) {
  const setAuctionEnabled = useSetAuctionEnabled();
  const [enabling, setEnabling] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleEnable = async () => {
    setEnabling(true);
    setError(null);
    try {
      await setAuctionEnabled({ seasonId: season._id as Id<"seasons">, enabled: true });
    } catch (err) {
      setError(getErrorMessage(err, "Failed to enable the auction."));
    } finally {
      setEnabling(false);
    }
  };

  const content = (
    <>
      <TeamLogo
        name={season.name}
        logoUrl={season.logoUrl}
        size={40}
        className={`${glass.teamCardLogo} ${glass.leagueLogo}`}
      />
      <div className={`${glass.wideName} ${glass.teamCardName}`}>
        <span className={glass.name}>{season.name}</span>
      </div>
      <div className={`${glass.wideDetail} ${glass.teamCardSecondary}`}>
        {error ? (
          <Text span size="xs" c="red" truncate>
            {error}
          </Text>
        ) : season.auctionEnabled || season.isOwner ? (
          `${season.year} · ${season.teamCount} teams · ${season.scoring}`
        ) : (
          "Ask your commissioner to enable the weekly auction."
        )}
      </div>
      <Group
        gap={6}
        wrap="nowrap"
        style={{ gridArea: "points", gridRowEnd: "span 2", justifySelf: "end" }}
      >
        {season.isOwner && season.auctionEnabled && season.settingsNeedChange > 0 && (
          // The league's waiver settings on its platform drifted from
          // InfiniFaab's recommendations (story 86) - Settings lists them.
          <span
            className={glass.pill}
            style={pillStyle("yellow")}
            title="Some of this league's waiver settings need a change. See Settings."
          >
            Check settings
          </span>
        )}
        {!season.auctionEnabled && previous && (
          <Link
            to="/league/$leagueId/results"
            params={{ leagueId: previous._id }}
            className={glass.pill}
            style={{ ...pillStyle("gray"), textDecoration: "none" }}
          >
            {previous.year} results
          </Link>
        )}
        {!season.auctionEnabled &&
          (season.isOwner ? (
            <Button
              size="compact-sm"
              variant="light"
              color="green"
              loading={enabling}
              onClick={() => void handleEnable()}
            >
              Enable
            </Button>
          ) : (
            <span className={glass.pill} style={pillStyle("gray")}>
              Off
            </span>
          ))}
        {season.isOwner && (
          // preventDefault/stopPropagation keep this click from also
          // following the card's Link (when the auction is on).
          <ActionIcon
            variant="subtle"
            color="gray"
            aria-label="Remove league"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onRemove();
            }}
          >
            <Trash2 size={16} />
          </ActionIcon>
        )}
      </Group>
    </>
  );

  if (!season.auctionEnabled) {
    return (
      <div className={`${glass.card} ${glass.wide} ${glass.teamCard}`} style={{ cursor: "default" }}>
        {content}
      </div>
    );
  }

  return (
    <Link
      to="/league/$leagueId"
      params={{ leagueId: season._id }}
      className={`${glass.card} ${glass.wide} ${glass.teamCard}`}
    >
      {content}
      <ChevronRight className={glass.teamCardChevron} size={18} strokeWidth={2.5} aria-hidden />
    </Link>
  );
}
