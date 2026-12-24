// Mirrors convex/leagues.ts's listSeasons SeasonWithLeagueName.draftStatus
// field exactly - shared between the dashboard's league cards
// (routes/index.tsx) and the league picker's per-item badge
// (AppHeader.tsx) so the two can't drift apart.
export type DraftStatus = "pre_draft" | "in_progress" | "complete";

export const DRAFT_STATUS_META: Record<
  DraftStatus,
  // color: a Mantine badge color (league picker); pillColor: the theme
  // color behind the glass status pill (dashboard cards).
  { label: string; color: string; pillColor: string }
> = {
  pre_draft: { label: "Pre-Draft", color: "gray", pillColor: "gray" },
  in_progress: { label: "Drafting", color: "saddlebrown.8", pillColor: "saddlebrown" },
  // No post-draft phase (story 493): a finished draft just reads as done.
  complete: { label: "Finished", color: "green.8", pillColor: "green" },
};
