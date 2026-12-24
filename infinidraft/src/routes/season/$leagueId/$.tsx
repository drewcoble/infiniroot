import { createFileRoute } from "@tanstack/react-router";

// Catches the old Season sub-pages (/season/:id/settings and the like) so
// the parent route's redirect covers them too (story 493).
export const Route = createFileRoute("/season/$leagueId/$")({});
