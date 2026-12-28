import { createFileRoute } from "@tanstack/react-router";
import type { Id } from "@infinidata/dataModel";
import { OptionsPage } from "../../../pages/Options/OptionsPage";

export const Route = createFileRoute("/league/$leagueId/options")({
  component: OptionsRoute,
});

// Story 473 part 2: the league's setup choices, editable after setup.
function OptionsRoute() {
  const { leagueId } = Route.useParams();
  return <OptionsPage seasonId={leagueId as Id<"seasons">} />;
}
