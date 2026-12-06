import { useCallback, useState } from "react";
import { defaultRangeExtractor, type Range } from "@tanstack/react-virtual";

// A virtualized glass list keeps the row whose long-press detail card is
// open mounted even once it scrolls out of the window - unmounting it would
// close the card mid-scroll (same as infinileague's Players board).
export function useOpenRowRange(fpids: number[]) {
  const [openFpid, setOpenFpid] = useState<number | null>(null);
  const openIndex = openFpid === null ? -1 : fpids.indexOf(openFpid);
  const rangeExtractor = useCallback(
    (range: Range) => {
      const indexes = defaultRangeExtractor(range);
      if (openIndex < 0 || indexes.includes(openIndex)) return indexes;
      return [...indexes, openIndex].sort((a, b) => a - b);
    },
    [openIndex],
  );
  const onExpandedChange = useCallback(
    (fpid: number) => (expanded: boolean) =>
      setOpenFpid((current) => (expanded ? fpid : current === fpid ? null : current)),
    [],
  );
  return { rangeExtractor, onExpandedChange };
}
