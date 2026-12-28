declare const process: {
  env?: Record<string, string | undefined>;
};

// Clerk's Frontend API URL for the instance this deployment trusts (dev
// instance on the dev deployment, production instance on prod) - see
// AUTH.md. Unset means Clerk isn't connected here yet, and only Convex
// Auth's tokens are accepted, exactly as before (epic 160).
const clerkIssuerDomain = process.env?.CLERK_JWT_ISSUER_DOMAIN;

export default {
  providers: [
    {
      domain: process.env?.CONVEX_SITE_URL ?? "http://localhost:3000",
      applicationID: "convex",
    },
    // Runs beside Convex Auth until the cutover. "convex" is the audience
    // Clerk's Convex integration puts on its session tokens.
    ...(clerkIssuerDomain ? [{ domain: clerkIssuerDomain, applicationID: "convex" }] : []),
  ],
};
