// Checks a webhook signed the Svix way, which is how Clerk (story 166) and
// Resend (story 179) send theirs: https://docs.svix.com/receiving/verifying-payloads/how-manual
//
// - The signing secret is `whsec_` + base64 key bytes.
// - The signed content is `${svix-id}.${svix-timestamp}.${raw body}`,
//   HMAC-SHA256 with that key, base64.
// - svix-signature holds one or more space-separated `v1,<base64>` entries
//   (more than one while a secret is being rotated); any match is enough.
// - svix-timestamp (seconds) must be within 5 minutes of now, so a captured
//   request can't be replayed later.
//
// Written against Web Crypto so it runs in Convex's default runtime (no
// "use node", no extra dependency).

export const SVIX_TOLERANCE_SECONDS = 5 * 60;

export type SvixHeaders = {
  id: string | null;
  timestamp: string | null;
  signature: string | null;
};

export class SvixVerificationError extends Error {}

function base64ToBytes(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

// Same length and every character compared, so the time taken says nothing
// about how much of a guessed signature was right.
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function svixSignature(
  secret: string,
  id: string,
  timestamp: string,
  body: string,
): Promise<string> {
  const keyBytes = base64ToBytes(secret.startsWith("whsec_") ? secret.slice("whsec_".length) : secret);
  const key = await crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signed = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${id}.${timestamp}.${body}`),
  );
  return bytesToBase64(new Uint8Array(signed));
}

// Throws SvixVerificationError unless the request is genuine and fresh.
export async function verifySvixWebhook(
  secret: string,
  headers: SvixHeaders,
  body: string,
  nowMs: number = Date.now(),
): Promise<void> {
  const { id, timestamp, signature } = headers;
  if (!id || !timestamp || !signature) {
    throw new SvixVerificationError("Missing Svix headers.");
  }
  const timestampSeconds = Number(timestamp);
  if (!Number.isFinite(timestampSeconds)) {
    throw new SvixVerificationError("Bad Svix timestamp.");
  }
  if (Math.abs(nowMs / 1000 - timestampSeconds) > SVIX_TOLERANCE_SECONDS) {
    throw new SvixVerificationError("Svix timestamp too old or too new.");
  }
  let expected: string;
  try {
    expected = await svixSignature(secret, id, timestamp, body);
  } catch {
    throw new SvixVerificationError("Bad webhook signing secret.");
  }
  const matches = signature
    .split(" ")
    .map((entry) => entry.split(","))
    .some(([version, value]) => version === "v1" && value !== undefined && timingSafeEqual(value, expected));
  if (!matches) {
    throw new SvixVerificationError("Svix signature doesn't match.");
  }
}
