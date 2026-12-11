import { defineConfig } from "vitest/config";

// convex-test runs Convex functions against an in-memory backend inside the
// edge-runtime environment (closest match to Convex's own V8 runtime).
export default defineConfig({
  test: {
    environment: "edge-runtime",
    include: ["convex/**/*.test.ts"],
    server: { deps: { inline: ["convex-test"] } },
  },
});
