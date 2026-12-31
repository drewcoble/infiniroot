import { useEffect, useRef, useState } from "react";

// Story 562: the price to record for the nominated player is what's in the
// price box - typed or not yet saved - never just the saved bid. Null while
// the box holds nothing usable (empty, $0, or not a whole dollar amount),
// so the assign buttons can't record a price nobody meant.
export function typedPrice(draft: number | string): number | null {
  const n = typeof draft === "number" ? draft : draft.trim() === "" ? NaN : Number(draft);
  return Number.isInteger(n) && n >= 1 ? n : null;
}

// The price box's local draft, shared by the desktop panel and the phone
// drawer. Keystrokes stay local (Convex pushes a fresh currentBid on every
// update, which would fight the typing); the typed price saves when the box
// loses focus or Enter is pressed. The box follows the saved bid whenever
// it changes (the +/- buttons, another device) unless it's being typed in.
// It doesn't snap back to the old bid when typing stops: the save is still
// on its way, and a press in that moment should use what was typed.
export function useBidDraft(
  nomination: { _id: string; currentBid: number },
  onSetBid: (amount: number) => void,
) {
  const [bidDraft, setBidDraft] = useState<number | string>(nomination.currentBid);
  const editing = useRef(false);

  // A new player on the block always starts from their own bid, even if the
  // box still has focus, so one player's typed price never carries over.
  useEffect(() => {
    setBidDraft(nomination.currentBid);
    // Only on a new nomination; the bid itself is followed below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nomination._id]);
  useEffect(() => {
    if (!editing.current) setBidDraft(nomination.currentBid);
  }, [nomination.currentBid]);

  const price = typedPrice(bidDraft);

  const commit = () => {
    editing.current = false;
    if (price === null) {
      setBidDraft(nomination.currentBid);
    } else if (price !== nomination.currentBid) {
      onSetBid(price);
    }
  };

  return {
    bidDraft,
    setBidDraft,
    // The price to record and show on the buttons, or null when the box
    // holds nothing usable.
    price,
    inputProps: {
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
