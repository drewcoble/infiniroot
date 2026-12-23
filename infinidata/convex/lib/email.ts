import { processEnv } from "./env";

/**
 * The older one-off Resend sender, now used only by Convex Auth's
 * password-reset code (convex/authPasswordReset.ts, gone at the Clerk
 * cutover; delete this file with it). It skips the do-not-send list, so
 * nothing new should use it: every other email, the Yahoo reconnect alert
 * included (story 513), goes through internal.email.send (convex/email.tsx)
 * - see infinidata/EMAIL.md.
 *
 * Raw fetch() rather than the `resend` npm SDK, matching every other
 * integration in this codebase (FantasyPros/Sleeper/Yahoo/Gemini) - Stripe
 * is the one exception, and only because webhook HMAC verification
 * specifically needs its SDK.
 */
const API_BASE_URL = "https://api.resend.com/emails";

export function requireResendApiKey(): string {
  const apiKey = processEnv?.RESEND_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      "RESEND_API_KEY is not set. See infinidata/EMAIL.md.",
    );
  }
  return apiKey;
}

export async function sendEmail(args: {
  to: string;
  subject: string;
  html: string;
}): Promise<void> {
  const apiKey = requireResendApiKey();
  const from = processEnv?.RESEND_FROM_EMAIL?.trim();
  if (!from) {
    throw new Error("RESEND_FROM_EMAIL is not set. See infinidata/EMAIL.md.");
  }

  const response = await fetch(API_BASE_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from,
      to: [args.to],
      subject: args.subject,
      html: args.html,
    }),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(
      `Resend API request failed: ${response.status} ${response.statusText}` +
        (body ? ` - ${body}` : ""),
    );
  }
}
