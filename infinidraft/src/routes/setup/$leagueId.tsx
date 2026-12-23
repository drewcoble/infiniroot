import { createFileRoute, useCanGoBack, useNavigate, useRouter } from "@tanstack/react-router";
import { useQuery } from "convex/react";
import { api } from "@infinidata/api";
import { useLoadingSplash } from "@shared/LoadingSplash";
import { PageContainer } from "@shared/PageContainer";
import { setStoredLeagueId } from "../../lib/leagueStorage";
import { SetupFlow } from "../../pages/Setup/SetupFlow";
import { isSetupStepId, type SetupStepId } from "../../pages/Setup/steps";

// Story 473's guided league setup. Its own page, outside the league's tab
// layout: one question per screen, with Save and exit back to the
// dashboard. /setup/new connects or creates the league first. With
// from=options, one step opens to change that choice and goes back to
// Options when saved (story 473 part 2).
export const Route = createFileRoute("/setup/$leagueId")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { step?: SetupStepId; from?: "options" } => ({
    ...(isSetupStepId(search.step) ? { step: search.step } : {}),
    ...(search.from === "options" ? { from: "options" as const } : {}),
  }),
  component: SetupRoute,
});

function SetupRoute() {
  const { leagueId } = Route.useParams();
  const { step, from } = Route.useSearch();
  const fromOptions = from === "options" && leagueId !== "new";
  const navigate = useNavigate();
  const router = useRouter();
  const canGoBack = useCanGoBack();
  const currentUser = useQuery(api.users.getCurrentUser);
  const seasons = useQuery(api.leagues.listSeasons, {});
  useLoadingSplash(seasons === undefined);

  return (
    <PageContainer pb={{ base: "calc(24px + env(safe-area-inset-bottom))", sm: "xl" }}>
      <SetupFlow
        leagueId={leagueId}
        requestedStep={step}
        editing={fromOptions}
        onGoToStep={(next) =>
          void navigate({
            to: "/setup/$leagueId",
            params: { leagueId },
            search: { step: next, ...(fromOptions ? { from: "options" as const } : {}) },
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
        onExit={(inSetup) => {
          // Opened from Options: step back to it, so the browser's Back
          // doesn't reopen the step or land on Options twice.
          if (fromOptions && canGoBack) {
            router.history.back();
            return;
          }
          void (fromOptions || (!inSetup && leagueId !== "new")
            ? navigate({ to: "/league/$leagueId/options", params: { leagueId } })
            : navigate({ to: "/" }));
        }}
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
