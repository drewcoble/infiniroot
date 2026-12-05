import { useEffect, useMemo, useRef, useState } from "react";
import { currentInput } from "./engineInput";
import type { OddsRequest, OddsResult } from "./odds";
import { useSeasonData } from "./seasonData";

const RUNS = 3000;

// Finished results by request, across every page that asks - switching
// tabs with the same data shows them at once instead of rerunning. The
// last few only: live scores make a new request every refresh.
const cache = new Map<string, OddsResult>();
const CACHE_SIZE = 4;

function remember(key: string, odds: OddsResult) {
  cache.delete(key);
  cache.set(key, odds);
  if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
}

// Playoff odds (and the key group games) for the request, recomputed in a
// worker whenever it changes (new scores, a draft pick, a rules edit) -
// unless it's been run already. Keeps showing the last result while a new
// one runs.
export function useOdds(request: Omit<OddsRequest, "runs"> | null): OddsResult | undefined {
  const key = useMemo(() => (request ? JSON.stringify(request) : null), [request]);
  const workerRef = useRef<Worker | null>(null);
  const latestId = useRef(0);
  const pendingKey = useRef<string | null>(null);
  const [odds, setOdds] = useState<OddsResult | undefined>(() =>
    key !== null ? cache.get(key) : undefined,
  );

  useEffect(() => {
    const worker = new Worker(new URL("./odds.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (event: MessageEvent<{ id: number; odds: OddsResult }>) => {
      if (event.data.id !== latestId.current) return;
      if (pendingKey.current !== null) remember(pendingKey.current, event.data.odds);
      setOdds(event.data.odds);
    };
    workerRef.current = worker;
    return () => worker.terminate();
  }, []);

  useEffect(() => {
    if (!request || key === null || !workerRef.current) return;
    latestId.current += 1;
    const cached = cache.get(key);
    if (cached) {
      setOdds(cached);
      return;
    }
    pendingKey.current = key;
    workerRef.current.postMessage({ id: latestId.current, request: { ...request, runs: RUNS } });
  }, [request, key]);

  return odds;
}

// The league's key group games (see odds.ts's keyGameId) - empty without a
// group stage, and while the odds run.
export function useKeyGames(): ReadonlySet<string> {
  const { data, rules, format } = useSeasonData();
  const request = useMemo(
    () =>
      data && format && format.stages.some((stage) => stage.kind === "groups")
        ? { format, input: currentInput(data, format, rules), projected: data.projected }
        : null,
    [data, format, rules],
  );
  const odds = useOdds(request);
  return useMemo(() => new Set(odds?.keyGames), [odds]);
}
