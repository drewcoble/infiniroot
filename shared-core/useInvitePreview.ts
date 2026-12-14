import { useQuery } from "convex/react";
import { api } from "@infinidata/api";

// Mirrors convex/infinileague/auction/invites.ts's InvitePreview.
export type InvitePreview =
  | { valid: true; leagueName: string; teamName: string }
  | { valid: false };

// The league and team an invite link is for, readable before sign-in
// (story 109) - the backend returns those two names and nothing else.
export function useInvitePreview(token: string | null): InvitePreview | undefined {
  return useQuery(
    api.infinileague.auction.invites.getInvitePreview,
    token ? { token } : "skip",
  );
}
