import { useMemo } from "react";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { Menu } from "@mantine/core";
import { Check, Database, Plus, ShieldCheck } from "lucide-react";
import { AppHeader as SharedAppHeader } from "@shared/AppHeader";
import { groupSeasonsByLeague } from "@shared/leagueGroups";
import { useCurrentUser } from "@shared-core/useCurrentUser";
import { useMyAuctionSeasons } from "@shared-core/useMyAuctionSeasons";
import { AlertsBanner } from "./alerts/AlertsBanner";
import { AlertsBell } from "./alerts/AlertsBell";

// Thin infinifaab-specific wrapper around @shared/AppHeader: backed by
// listMyAuctionSeasons instead of infinidraft's listSeasons so an invited
// team member sees the seasons they've been added to, not just ones they
// own, and its own "Add League" footer item instead of "New League".
export function AppHeader() {
  const navigate = useNavigate();
  const { leagueId } = useParams({ strict: false });
  const currentUser = useCurrentUser();
  const seasonsList = useMyAuctionSeasons();

  const selectedLeague = seasonsList?.find((s) => s._id === leagueId);
  const leagueGroups = useMemo(
    () => groupSeasonsByLeague(seasonsList ?? []),
    [seasonsList],
  );

  const handleLeagueChange = (seasonId: string) => {
    void navigate({ to: "/league/$leagueId", params: { leagueId: seasonId } });
  };

  return (
    <>
      <SharedAppHeader
        wordmark="faab"
        glass
        // The alerts bell (story 106) sits beside the league picker, in the
        // shared header's slot for app-specific controls.
        modeSwitchSlot={<AlertsBell />}
        selectedLeagueLabel={selectedLeague?.name}
        leagueMenuItems={
          <>
            {leagueGroups.map(({ latest, seasons }) => (
              <Menu.Item
                key={latest.leagueId}
                leftSection={
                  seasons.some((s) => s._id === leagueId) ? (
                    <Check size={16} />
                  ) : null
                }
                onClick={() => handleLeagueChange(latest._id)}
              >
                {latest.name}
              </Menu.Item>
            ))}
            <Menu.Divider />
            <Menu.Item
              leftSection={<Plus size={16} />}
              onClick={() => void navigate({ to: "/add-league" })}
            >
              Add League
            </Menu.Item>
          </>
        }
        adminMenuItems={
          currentUser?.role === "super-admin" && (
            <>
              <Link to="/admin" style={{ textDecoration: "none" }}>
                <Menu.Item component="span" leftSection={<ShieldCheck size={16} />}>
                  Admin
                </Menu.Item>
              </Link>
              <Link to="/admin-data" style={{ textDecoration: "none" }}>
                <Menu.Item component="span" leftSection={<Database size={16} />}>
                  Data
                </Menu.Item>
              </Link>
            </>
          )
        }
      />
      <AlertsBanner />
    </>
  );
}
