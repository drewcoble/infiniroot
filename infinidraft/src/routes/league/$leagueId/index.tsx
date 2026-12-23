import { createFileRoute, redirect } from "@tanstack/react-router";

// The draft screen is the league's home (story 473 part 2); setup choices
// live in Options.
export const Route = createFileRoute("/league/$leagueId/")({
  beforeLoad: ({ params }) => {
    throw redirect({ to: "/league/$leagueId/draft", params });
  },
});
