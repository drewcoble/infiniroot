import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { CSSProperties, PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { Box, Drawer, UnstyledButton } from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import type { Id } from "@infinidata/dataModel";
import {
  BOTTOM_NAV_BOTTOM_OFFSET,
  BOTTOM_NAV_HEIGHT,
} from "@shared/constants";
import glass from "@shared/glass/GlassMatchupCard.module.css";

// Shared chrome for the two mobile draft bottom sheets - auction's
// MobileNomination (nominate/bid/assign) and snake/linear's
// MobileSnakeDraft (pick a player). Both float a button above BottomNav's
// right end and drive a single swipe-dismissable bottom Drawer from it, so the
// FAB geometry, drawer z-index/blur treatment, drag-to-dismiss behavior,
// and team-chip row all live here once rather than being kept in sync by
// hand across two ~1000-line components.

// The FAB's own circle size.
const DRAFT_FAB_SIZE = 56;

// Bottom padding reserved inside the Drawer's own scrollable content - its
// background runs all the way to the screen's bottom edge (behind
// BottomNav, which stays reachable via its own higher z-index), but nothing
// scrollable should actually render underneath BottomNav's real tappable
// area, so the content stops that much earlier than its background does.
const DRAWER_CONTENT_BOTTOM_PADDING = `calc(var(--mantine-spacing-md) + ${BOTTOM_NAV_BOTTOM_OFFSET}px + ${BOTTOM_NAV_HEIGHT}px + env(safe-area-inset-bottom))`;

// Caps how tall the Drawer can grow (see BottomSheet's own size="auto"
// comment for why a cap is what actually controls its rendered height) -
// generous enough for the tallest body while leaving a sliver of the page
// visible/scrollable above it on tall viewports.
const DRAWER_MAX_HEIGHT = "90vh";

// How far down the drag handle has to travel before release counts as a
// swipe-to-dismiss rather than a tap or an aborted drag.
const DRAG_DISMISS_THRESHOLD = 80;

// Lets the small handle bar at the top of the Drawer double as a
// swipe-down-to-dismiss target, the native bottom-sheet convention. `dragY`
// tracks the pointer 1:1 (for the content below to visually follow the
// finger) and past DRAG_DISMISS_THRESHOLD on release, `onDismiss` fires -
// same as tapping the scrim or pressing Escape.
function useSwipeToDismiss(onDismiss: () => void) {
  const [dragY, setDragY] = useState(0);
  const draggingRef = useRef(false);
  const startYRef = useRef(0);

  const endDrag = () => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    if (dragY > DRAG_DISMISS_THRESHOLD) onDismiss();
    setDragY(0);
  };

  return {
    dragY,
    dragHandleProps: {
      onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => {
        draggingRef.current = true;
        startYRef.current = event.clientY;
        event.currentTarget.setPointerCapture(event.pointerId);
      },
      onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => {
        if (!draggingRef.current) return;
        setDragY(Math.max(0, event.clientY - startYRef.current));
      },
      onPointerUp: endDrag,
      onPointerCancel: endDrag,
    },
  };
}

interface DraftFabProps {
  icon: ReactNode;
  label: string;
  onClick: () => void;
  // Your turn: the button stretches into a pill that names the action
  // ("Nominate", "Pick") and, when a pick clock is running, its time.
  extended?: { text: string; clock?: string | null } | null;
}

// Gap between the top of BottomNav and the bottom of the button.
const DRAFT_FAB_GAP = 12;

// How far the button's top sits above the screen's bottom edge (before the
// safe area) - route.tsx's mobile bottom padding has to clear at least
// this so the last rows of a list can scroll out from under the button.
export const DRAFT_FAB_CLEARANCE =
  BOTTOM_NAV_BOTTOM_OFFSET + BOTTOM_NAV_HEIGHT + DRAFT_FAB_GAP + DRAFT_FAB_SIZE;

// Story 473 part 2, design P2a/P2b (floating button, picked over an action
// bar): the pick/nominate button floats at the bottom right, just above
// BottomNav, instead of sitting in a notch in the middle of it, so the tabs
// stay evenly spaced. Round when there's nothing for you to do, a labeled
// pill on your turn.
//
// Lines up with the bar's right edge: the bar is inset 12px and capped at
// 480px wide (BottomNav.tsx), plus its own 4px side padding.
//
// Portaled straight to document.body rather than rendered inline - this is
// a pos="fixed" element (not one of Mantine's own Portal-backed overlays
// like Drawer/Modal, which already escape their ancestry by default), so
// wherever its caller happens to be mounted in the tree - the auction
// sidebar's Group column, some future wrapper, whatever - it always
// resolves `bottom`/`right` against the viewport instead of a positioned/
// transformed/filtered ancestor (WebKit/iOS floated BottomNav mid-page
// under a Group ancestor before).
export function DraftFab({ icon, label, onClick, extended }: DraftFabProps) {
  return createPortal(
    <Box
      hiddenFrom="sm"
      pos="fixed"
      style={{
        right: "max(16px, calc((100vw - 480px) / 2 + 4px))",
        bottom: `calc(${BOTTOM_NAV_BOTTOM_OFFSET + BOTTOM_NAV_HEIGHT + DRAFT_FAB_GAP}px + env(safe-area-inset-bottom))`,
        zIndex: 210,
      }}
    >
      <UnstyledButton
        aria-label={extended ? undefined : label}
        onClick={onClick}
        style={{
          height: DRAFT_FAB_SIZE,
          minWidth: DRAFT_FAB_SIZE,
          padding: extended ? "0 20px" : 0,
          borderRadius: 999,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          gap: 10,
          color: "white",
          fontFamily: '"Barlow", sans-serif',
          fontWeight: 600,
          fontSize: 16,
          whiteSpace: "nowrap",
          // A saddlebrown gradient (lighter shade 3 to darker shade 7),
          // each stop mixed with transparent so it stays translucent over
          // the page underneath.
          background:
            "linear-gradient(135deg, color-mix(in srgb, var(--mantine-color-saddlebrown-3) 85%, transparent), color-mix(in srgb, var(--mantine-color-saddlebrown-7) 85%, transparent))",
          backdropFilter: "blur(16px)",
          WebkitBackdropFilter: "blur(16px)",
          // Your turn adds a soft ring so the pill reads as the thing to do.
          boxShadow: extended
            ? "0 0 0 6px color-mix(in srgb, var(--mantine-color-saddlebrown-4) 22%, transparent), var(--mantine-shadow-lg)"
            : "var(--mantine-shadow-lg)",
        }}
      >
        {icon}
        {extended && (
          <>
            <span>{extended.text}</span>
            {extended.clock && (
              <span
                style={{
                  fontWeight: 700,
                  fontSize: 18,
                  fontVariantNumeric: "tabular-nums",
                }}
              >
                {extended.clock}
              </span>
            )}
          </>
        )}
      </UnstyledButton>
    </Box>,
    document.body,
  );
}

interface BottomSheetProps {
  opened: boolean;
  onDismiss: () => void;
  children: ReactNode;
}

// The swipe-dismissable bottom Drawer both mobile draft sheets render into.
export function BottomSheet({ opened, onDismiss, children }: BottomSheetProps) {
  const { dragY, dragHandleProps } = useSwipeToDismiss(onDismiss);
  // hiddenFrom="sm" below only hides the Drawer visually - Mantine's Modal/
  // Drawer internals (body scroll lock, focus trap) still run whenever
  // `opened` is true regardless of that CSS class, which would lock page
  // scroll on desktop the whole time a sheet is "open" even though it's
  // never actually shown there. Gating `opened` itself on the same
  // breakpoint (matches route.tsx's Tabs visibleFrom="sm") keeps the Drawer
  // from ever truly opening on desktop.
  const isDesktop = useMediaQuery("(min-width: 48em)");

  return (
    <Drawer
      hiddenFrom="sm"
      opened={opened && !isDesktop}
      onClose={onDismiss}
      position="bottom"
      withCloseButton={false}
      // "auto" rather than a fixed fraction of the screen (e.g. "50%") -
      // Mantine's Drawer always renders at its styles.content maxHeight cap
      // regardless of the size prop (its internal scroll wrapper forces
      // near-viewport height, which "auto" then sizes to), so this and the
      // maxHeight below together give a tall-enough, capped sheet no matter
      // which body is showing.
      size="auto"
      // Below BottomNav's own 200 - so the nav bar renders on top of both the sheet and
      // its scrim instead of being covered by them, keeping in-app
      // navigation reachable while the sheet's open (the sheet's own
      // background runs behind BottomNav all the way to the screen's bottom
      // edge - see DRAWER_CONTENT_BOTTOM_PADDING for why its content
      // doesn't - so this is what keeps BottomNav paintable on top of that
      // background too). Above AppHeader's own 195 (see its zIndex comment)
      // so a tall sheet draws in front of the fixed header/stats-row instead
      // of behind them, without needing BottomNav to outrank those bars too.
      zIndex={197}
      // A slight blur on the scrim itself (not just the sheet's own
      // background), matching the frosted-glass treatment used everywhere
      // else in the app (BottomNav.tsx, AppHeader.tsx) - the rest of the
      // page behind it reads as softened, not just dimmed.
      overlayProps={{ blur: 2 }}
      styles={{
        // Left visually bare (no background/radius/shadow of its own) - see
        // the draggable div just below for why: Mantine's own open/close
        // Transition sets this exact node's `transform` on every render
        // (even once "entered"), so our own drag transform can't live here
        // without the two fighting each other every frame.
        content: {
          maxWidth: 480,
          maxHeight: DRAWER_MAX_HEIGHT,
          margin: "0 auto",
          background: "transparent",
          boxShadow: "none",
        },
        body: {
          height: "100%",
          padding: 0,
          display: "flex",
          flexDirection: "column",
        },
      }}
    >
      {/* Owns the sheet's actual background/radius/blur (not Content above)
          specifically so dragging moves the whole visible card - chrome
          included - together with the finger, rather than just the handle/
          content sliding inside a background that stays put. */}
      <div
        // Glass sheet surface (shared .sheet): the cards' sheen over a
        // mostly-opaque page color - a full sheet reading through to the
        // page looks murky over this much area, so it stays far less
        // translucent than the cards.
        className={glass.sheet}
        style={{
          display: "flex",
          flexDirection: "column",
          flex: 1,
          minHeight: 0,
          overflow: "hidden",
          transform: `translateY(${dragY}px)`,
          transition: dragY === 0 ? "transform 200ms ease" : "none",
        }}
      >
        <div
          {...dragHandleProps}
          aria-hidden
          style={{
            display: "flex",
            justifyContent: "center",
            padding: "10px 0 6px",
            flexShrink: 0,
            touchAction: "none",
            cursor: "grab",
          }}
        >
          <div className={glass.sheetHandle} />
        </div>
        <div
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: "auto",
            padding: `0 var(--mantine-spacing-md) ${DRAWER_CONTENT_BOTTOM_PADDING}`,
          }}
        >
          {children}
        </div>
      </div>
    </Drawer>
  );
}

interface TeamChipRowProps {
  teams: { id: Id<"seasonTeams"> | null; label: string }[];
  selectedId: Id<"seasonTeams"> | null;
  onSelect: (id: Id<"seasonTeams"> | null) => void;
}

// Wrapping row of team pills - tap a team directly rather than stepping
// through them or picking from a dropdown. Shared by auction's nominating/
// winning-team selectors and snake's "picking as" selector.
// Glass team chips - the position filter chips' glass, the selected team
// tinted saddlebrown (the app's "yours/chosen" color).
export function TeamChipRow({ teams, selectedId, onSelect }: TeamChipRowProps) {
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
      {teams.map((team) => {
        const active = team.id === selectedId;
        return (
          <button
            key={team.id ?? "__manual__"}
            type="button"
            className={`${glass.filterChip} ${active ? glass.filterChipSelected : ""}`}
            style={
              {
                fontFamily: "var(--app-font-body)",
                fontSize: 14,
                "--pill-tint": "var(--mantine-color-saddlebrown-5)",
              } as CSSProperties
            }
            aria-pressed={active}
            onClick={() => onSelect(team.id)}
          >
            {team.label}
          </button>
        );
      })}
    </div>
  );
}
