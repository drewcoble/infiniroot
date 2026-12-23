// Build-time flags for features not ready to expose in production yet -
// read from Vite env vars (see DEPLOY.md). These only ever gate which UI
// entry points render.
//
// Snake/linear draft support (SNAKE_DRAFT.md) is mid-build and shouldn't be
// choosable in prod even by accident, so this defaults to OFF everywhere
// and only needs to be explicitly turned on (VITE_ENABLE_SNAKE_DRAFT=true)
// in your own .env.local and the "develop" Vercel environment while it's
// being built out. Gates the Draft Type selector in SettingsForm.tsx -
// the one entry point that can ever set a season's draftType away from
// "auction" - so hiding it there makes every downstream snake-specific
// code path (SnakeDraftTab, TeamsPanel's draft-order mode, etc.)
// unreachable in practice, the same "hide the entry point, not every
// consumer" approach. This
// is UI-only - convex/leagues.ts's createLeague mutation itself still
// accepts a non-auction draftType if called directly.
export const SNAKE_DRAFT_ENABLED =
  import.meta.env.VITE_ENABLE_SNAKE_DRAFT === "true";
