import { useMediaQuery } from "@mantine/hooks";

// Desktop breakpoints for the league tabs (stories 103 and 104, design:
// story 100).
//
// DESKTOP_QUERY: the tabs switch from the phone layout (cards, bottom nav)
// to the desktop one (tables) - Mantine's `sm`, where the top tabs show.
export const DESKTOP_QUERY = "(min-width: 48em)";

// RAIL_QUERY: the FAAB rail docks on the left of every tab. The design
// shows it from 768px, but beside a 280px rail the Players table only gets
// about 430px there, so it starts at Mantine's `md` (992px) instead; under
// that the Bids tab carries the same FAAB and drop cards as on a phone.
export const RAIL_QUERY = "(min-width: 62em)";

// Results and the Dashboard put their summary cards in a column beside
// the table (beside the rail too, so it needs the room).
export const SIDE_COLUMN_QUERY = "(min-width: 75em)";
export const SIDE_COLUMN_WIDTH = 320;

// The bid sheet docks beside a table instead of opening as a pop-up.
export const DOCK_QUERY = "(min-width: 1440px)";

export const RAIL_WIDTH = 280;
export const DOCKED_PANEL_WIDTH = 400;

// Read on the first render (no flash of the phone layout on a desktop).
function useBreakpoint(query: string): boolean {
  return useMediaQuery(query, false, { getInitialValueInEffect: false }) ?? false;
}

export function useIsDesktop(): boolean {
  return useBreakpoint(DESKTOP_QUERY);
}

export function useShowRail(): boolean {
  return useBreakpoint(RAIL_QUERY);
}

export function useDocked(): boolean {
  return useBreakpoint(DOCK_QUERY);
}

export function useSideColumn(): boolean {
  return useBreakpoint(SIDE_COLUMN_QUERY);
}
