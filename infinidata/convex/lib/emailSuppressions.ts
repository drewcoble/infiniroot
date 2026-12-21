// Addresses are stored and compared lowercased and trimmed, so a bounce
// recorded for "Drew@Example.com" also stops mail to "drew@example.com".
export function normalizeEmailAddress(email: string): string {
  return email.trim().toLowerCase();
}
