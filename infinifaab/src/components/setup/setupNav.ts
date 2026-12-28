// How a setup step (story 88) moves on: each step saves its own data
// first, then calls these, which save the step to pick up on and change
// the page. The setup route (routes/league/$leagueId/setup.tsx) makes them.
export interface SetupNav {
  // Saves the step after `from` as the one to pick up on and opens it.
  next: (from: number) => Promise<void>;
  // Opens a step without saving anything (Back, Edit, the desktop rail).
  goTo: (step: number) => void;
  // Back from step 2: the overview.
  overview: () => void;
  // Save and exit: saves `at` as the step to pick up on and leaves setup.
  exit: (at: number) => Promise<void>;
  saving: boolean;
}
