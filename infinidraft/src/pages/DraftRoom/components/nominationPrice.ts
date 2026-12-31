import { useEffect, useRef, useState } from "react";

// Story 562: the price to record for the nominated player is what's in the
// price box - typed or not yet saved - never just the saved bid. Null while
// the box holds nothing usable (empty, $0, or not a whole dollar amount),
// so the assign buttons can't record a price nobody meant.
export function typedPrice(draft: number | string): number | null {
  const n = typeof draft === "number" ? draft : draft.trim() === "" ? NaN : Number(draft);
  return Number.isSafeInteger(n) && n >= 1 ? n : null;
}

// The price box's local draft, shared by the desktop panel and the phone
// drawer. Each mounts its body with key={activeNomination._id}, so a new
// player on the block always starts fresh from their own bid and one
// player's typed price never carries over.
//
// Keystrokes stay local (Convex pushes a fresh currentBid on every update,
// which would fight the typing); the typed price saves when the box loses
// focus or Enter is pressed. The box follows the saved bid whenever it
// changes (the +/- buttons, another device) unless it's being typed in. It
// doesn't snap back to the old bid when typing stops: the save is still on
// its way, and a press in that moment should use what was typed.
export function useBidDraft(
  nomination: { currentBid: number },
  onSetBid: (amount: number) => void,
  onBumpBid: (delta: number) => void,
) {
  const [bidDraft, setBidDraft] = useState<number | string>(nomination.currentBid);
  const editing = useRef(false);
  const price = typedPrice(bidDraft);
  // The latest price, for a held +/- that repeats between renders.
  const latestPrice = useRef(price);
  latestPrice.current = price;

  useEffect(() => {
    if (!editing.current) setBidDraft(nomination.currentBid);
  }, [nomination.currentBid]);

  const commit = () => {
    editing.current = false;
    if (price === null) {
      setBidDraft(nomination.currentBid);
    } else if (price !== nomination.currentBid) {
      onSetBid(price);
    }
  };

  // + and −. While a price is being typed, they work from it and save the
  // result, rather than bumping the saved bid: on an iPhone, tapping a
  // button usually leaves the price box focused, so the typed price hasn't
  // saved yet.
  const bump = (delta: number) => {
    const typed = latestPrice.current;
    if (editing.current && typed !== null) {
      const next = Math.max(typed + delta, 1);
      setBidDraft(next);
      latestPrice.current = next;
      onSetBid(next);
      return;
    }
    onBumpBid(delta);
  };

  return {
    bidDraft,
    setBidDraft,
    // The price to record and show on the buttons, or null when the box
    // holds nothing usable.
    price,
    bump,
    inputProps: {
      // NumberInput (react-number-format) calls onFocus a tick after focus.
      onFocus: () => {
        editing.current = true;
      },
      onBlur: commit,
      onKeyDown: (event: { key: string; currentTarget: HTMLInputElement }) => {
        if (event.key === "Enter") event.currentTarget.blur();
      },
    },
  };
}
