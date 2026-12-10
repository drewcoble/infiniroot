import type { CSSProperties } from "react";

// Each pill is a small glass pane tinted by its theme color (--pill-tint,
// see .pill). The pane carries the color; tintedTextColor below picks text
// that reads on it in either color scheme.
// Text color for a pane tinted with a theme color (glass pills, selected
// filter chips). Dark mode: near-white with a hint of the color, since a
// light shade over its own tint read too faintly. Light mode: the color's
// darkest shade - the tint is pale there, so white text would vanish.
export function tintedTextColor(color: string): string {
  return `light-dark(var(--mantine-color-${color}-9), color-mix(in srgb, var(--mantine-color-${color}-1) 30%, #fff))`;
}

// Rank badge on a team or player - glass gray, or saddlebrown when it's
// yours (your team, your players: the app's "yours" color, as on the My
// Team header's rank badge).
export function rankPillStyle(isMine: boolean): CSSProperties {
  return {
    color: isMine ? "color-mix(in srgb, #8b4513 15%, var(--glass-fg))" : "var(--glass-fg)",
    fontFamily: "var(--font-numeric)",
    "--pill-tint": isMine ? "#8b4513" : "var(--mantine-color-gray-5)",
  } as CSSProperties;
}

export function pillStyle(color: string) {
  return {
    color: tintedTextColor(color),
    "--pill-tint": `var(--mantine-color-${color}-4)`,
  } as CSSProperties;
}
