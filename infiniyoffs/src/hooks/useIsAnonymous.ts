import { useConvexAuth, useQuery } from "convex/react";
import { api } from "@infinidata/api";

// An anonymous visitor from the public link - view-only, no account.
export function useIsAnonymous(): boolean {
  const { isAuthenticated } = useConvexAuth();
  const account = useQuery(api.infiniyoffs.leagues.getAccount, isAuthenticated ? {} : "skip");
  return account?.isAnonymous === true;
}
