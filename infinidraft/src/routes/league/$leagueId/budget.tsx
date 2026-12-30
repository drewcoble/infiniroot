import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQuery } from "convex/react";
import { api } from "@infinidata/api";
import { Text } from "@mantine/core";
import type { Id } from "@infinidata/dataModel";
import { BudgetTab } from "../../../components/BudgetTab";
import { useDraftPhase } from "../../../hooks/useDraftPhase";
import { useRedirectOnce } from "../../../hooks/useRedirectOnce";

export const Route = createFileRoute("/league/$leagueId/budget")({
  component: BudgetRoute,
});

// mode is phase-derived, not route-derived, now that pre-draft/live share
// one page - "predraft" edits draftBudgetPlans directly, "live" edits
// draftLiveBudgetOverrides on top of that plan (see BudgetTab.tsx). That
// plan-vs-override split is still worth keeping even on one page: it's what
// lets a commissioner deviate live without losing the original plan to
// compare against or reset back to.
function BudgetRoute() {
  const { leagueId } = Route.useParams();
  const isNew = leagueId === "new";
  const phase = useDraftPhase(isNew ? undefined : (leagueId as Id<"seasons">));
  const settings = useQuery(api.leagues.listSeasons, {})?.find(
    (s) => s._id === leagueId,
  );
  // Budget planning is auction-only. A league switched to snake/linear (or
  // one opened at this address) goes to the draft screen, where its tabs
  // have no Budget tab. Redirected once, the same way as the league
  // layout's setup redirect (story 522, see useRedirectOnce).
  const navigate = useNavigate();
  const notAuction = settings !== undefined && (settings.draftType ?? "auction") !== "auction";
  useRedirectOnce(notAuction ? leagueId : null, () => {
    void navigate({ to: "/league/$leagueId/draft", params: { leagueId }, replace: true });
  });
  if (notAuction) {
    return null;
  }
  if (isNew) {
    return (
      <Text c="dimmed" size="sm">
        Select a league first.
      </Text>
    );
  }
  return (
    <BudgetTab
      seasonId={leagueId as Id<"seasons">}
      mode={phase?.isStarted ? "live" : "predraft"}
    />
  );
}
