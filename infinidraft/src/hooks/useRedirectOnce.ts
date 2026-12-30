import { useEffect, useRef } from "react";

// Runs `redirect` once for each new `key` (null means "don't redirect").
//
// Story 522: a page that redirected by rendering TanStack's <Navigate>
// froze the tab. <Navigate> navigates again whenever its props are a new
// object, and a layout that reads useLocation() redraws as soon as a
// navigation starts, before the old page unmounts, handing <Navigate> new
// props, which navigates again, and so on forever. Redirecting from an
// effect guarded by the key it last redirected for breaks that loop: a
// redraw with the same key does nothing.
export function useRedirectOnce(key: string | null, redirect: () => void) {
  const redirectedFor = useRef<string | null>(null);
  useEffect(() => {
    if (key === null || redirectedFor.current === key) return;
    redirectedFor.current = key;
    redirect();
  }, [key, redirect]);
}
