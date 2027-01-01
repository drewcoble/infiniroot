// Statuses that rule a player out of his next game. Same list as
// infinidata/convex/infinileague/injuryAssessment.ts's CANNOT_PLAY_STATUSES.
const CANNOT_PLAY_STATUSES = new Set(["IR", "OUT", "PUP", "SUSPENDED", "NON-FOOTBALL INJURY"]);

export function cannotPlay(status: string): boolean {
  return CANNOT_PLAY_STATUSES.has(status.toUpperCase());
}

// Extracted from infinidraft's src/lib/playerFormatting.ts (which also has
// formatStatKey, staying app-specific there) so both apps can import this
// one function without either owning the other's file.
export function injuryColor(status: string): string {
  const s = status.toUpperCase();
  if (cannotPlay(status) || s.includes("IR") || s.includes("OUT")) return "red";
  if (s.includes("DOUBTFUL")) return "orange";
  if (s.includes("QUESTIONABLE")) return "yellow";
  return "gray";
}
