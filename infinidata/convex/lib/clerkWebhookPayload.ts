import type { ClerkUserFacts } from "./clerkUsers";

// Turns a verified Clerk webhook body into the event convex/clerkUsers.ts's
// applyClerkUserEvent takes, or null for an event we don't handle. Clerk's
// user object (https://clerk.com/docs/reference/backend/types/backend-user):
// email_addresses[] each with an id and verification.status, and
// primary_email_address_id pointing at one of them. user.deleted's data is
// just { id, deleted: true }.

export type ClerkUserEvent =
  | { type: "user.created" | "user.updated"; user: ClerkUserFacts & {
      externalId: string | null;
      email: string | null;
      name: string | null;
    } }
  | { type: "user.deleted"; clerkUserId: string };

type JsonObject = Record<string, unknown>;

function asObject(value: unknown): JsonObject | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonObject)
    : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

export function clerkUserEventFromPayload(payload: unknown): ClerkUserEvent | null {
  const body = asObject(payload);
  const type = asString(body?.type);
  const data = asObject(body?.data);
  const clerkUserId = asString(data?.id);
  if (!type || !data || !clerkUserId) return null;

  if (type === "user.deleted") return { type, clerkUserId };
  if (type !== "user.created" && type !== "user.updated") return null;

  const primaryId = asString(data.primary_email_address_id);
  const addresses = Array.isArray(data.email_addresses) ? data.email_addresses : [];
  const primary = addresses.map(asObject).find((address) => address && asString(address.id) === primaryId) ?? null;
  const verification = asObject(primary?.verification);

  const fullName = [asString(data.first_name), asString(data.last_name)]
    .filter((part): part is string => part !== null)
    .join(" ")
    .trim();

  return {
    type,
    user: {
      clerkUserId,
      externalId: asString(data.external_id),
      email: asString(primary?.email_address),
      emailVerified: asString(verification?.status) === "verified",
      name: fullName || asString(data.username),
    },
  };
}
