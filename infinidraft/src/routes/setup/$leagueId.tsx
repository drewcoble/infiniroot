import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQuery } from "convex/react";
import { api } from "@infinidata/api";
import { useLoadingSplash } from "@shared/LoadingSplash";
import { PageContainer } from "@shared/PageContainer";
import { setStoredLeagueId } from "../../lib/leagueStorage";
import { SetupFlow } from "../../pages/Setup/SetupFlow";
import { isSetupStepId, type SetupStepId } from "../../pages/Setup/steps";

// Story 473's guided league setup. Its own page, outside the league's tab
// layout: one question per screen, with Save and exit back to the
// dashboard. /setup/new connects or creates the league first.
export const Route = createFileRoute("/setup/$leagueId")({
  validateSearch: (search: Record<string, unknown>): { step?: SetupStepId } =>
    isSetupStepId(search.step) ? { step: search.step } : {},
  component: SetupRoute,
});

function SetupRoute() {
  const { leagueId } = Route.useParams();
  const { step } = Route.useSearch();
  const navigate = useNavigate();
  const currentUser = useQuery(api.users.getCurrentUser);
  const seasons = useQuery(api.leagues.listSeasons, {});
  useLoadingSplash(seasons === undefined);

  return (
    <PageContainer pb={{ base: "calc(24px + env(safe-area-inset-bottom))", sm: "xl" }}>
      <SetupFlow
        leagueId={leagueId}
        requestedStep={step}
        onGoToStep={(next) =>
          void navigate({
            to: "/setup/$leagueId",
            params: { leagueId },
            search: { step: next },
          })
        }
        onConnected={(seasonId) => {
          if (currentUser) setStoredLeagueId(currentUser._id, seasonId);
          void navigate({
            to: "/setup/$leagueId",
            params: { leagueId: seasonId },
            search: { step: "type" },
            replace: true,
          });
        }}
        onExit={(inSetup) =>
          void (inSetup || leagueId === "new"
            ? navigate({ to: "/" })
            : navigate({
                to: "/league/$leagueId/settings",
                params: { leagueId },
              }))
        }
        onFinished={() =>
          void navigate({
            to: "/league/$leagueId/draft",
            params: { leagueId },
          })
        }
      />
    </PageContainer>
  );
}
