import type { EmailEvent } from "@convex-dev/resend";
import { v, type Infer } from "convex/values";

// Addresses are stored and compared lowercased and trimmed, so a bounce
// recorded for "Drew@Example.com" also stops mail to "drew@example.com".
export function normalizeEmailAddress(email: string): string {
  return email.trim().toLowerCase();
}

export const emailSuppressionReasonValidator = v.union(
  v.literal("bounced"),
  v.literal("complained"),
  v.literal("manual"),
);
export type EmailSuppressionReason = Infer<typeof emailSuppressionReasonValidator>;

export const emailEventTypeValidator = v.union(
  v.literal("delivered"),
  v.literal("bounced"),
  v.literal("complained"),
);
export type EmailEventType = Infer<typeof emailEventTypeValidator>;

// Why internal.email.send skipped an address, for its log line.
export function suppressionLogReason(reason: EmailSuppressionReason): string {
  switch (reason) {
    case "bounced":
      return "it hard-bounced before";
    case "complained":
      return "its owner marked our mail as spam";
    case "manual":
      return "it was added to the do-not-send list by hand";
  }
}

// Resend reports a hard bounce (the address doesn't exist or never will
// take our mail) as bounce.type "Permanent". "Transient" (mailbox full,
// server down) and "Undetermined" are recorded but don't stop mail.
const HARD_BOUNCE_TYPE = "permanent";

export type EmailEventOutcome = {
  email: string;
  type: EmailEventType;
  bounce?: { type: string; subType: string };
  resendId: string;
  // Set when the address should go on the do-not-send list.
  suppress?: Exclude<EmailSuppressionReason, "manual">;
};

// What to record for one Resend event: null for the event types we don't
// keep (sent, opened, clicked, delivery_delayed, failed) and for an event
// that isn't about exactly one address. internal.email.send only ever mails
// one address, so more than one means it isn't ours, and we couldn't tell
// which address bounced anyway.
export function emailEventOutcome(event: EmailEvent): EmailEventOutcome | null {
  if (
    event.type !== "email.delivered" &&
    event.type !== "email.bounced" &&
    event.type !== "email.complained"
  ) {
    return null;
  }
  const to = Array.isArray(event.data.to) ? event.data.to : [event.data.to];
  if (to.length !== 1 || !to[0]?.trim()) return null;
  const base = { email: normalizeEmailAddress(to[0]), resendId: event.data.email_id };

  switch (event.type) {
    case "email.delivered":
      return { ...base, type: "delivered" };
    case "email.complained":
      return { ...base, type: "complained", suppress: "complained" };
    case "email.bounced": {
      const bounce = { type: event.data.bounce.type, subType: event.data.bounce.subType };
      const hard = bounce.type.trim().toLowerCase() === HARD_BOUNCE_TYPE;
      return { ...base, type: "bounced", bounce, ...(hard ? { suppress: "bounced" as const } : {}) };
    }
  }
}
