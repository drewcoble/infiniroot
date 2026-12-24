import { createFileRoute, redirect } from "@tanstack/react-router";

// Story 493: the old post-draft Season view is gone (it only held league
// settings, which live in Options now). Old links land on the league's
// Draft tab, which shows the report card once the draft is over.
export const Route = createFileRoute("/season/$leagueId")({
  beforeLoad: ({ params }) => {
    throw redirect({
      to: "/league/$leagueId/draft",
      params: { leagueId: params.leagueId },
      replace: true,
    });
  },
});
