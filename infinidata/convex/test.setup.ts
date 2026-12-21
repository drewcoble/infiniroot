/// <reference types="vite/client" />
// convex-test's module map: every Convex function file (.ts, .tsx, .js),
// minus multi-dot files (tests, this file, _generated/*.d.ts). The Convex
// CLI skips multi-dot files too, so none of the test code is ever deployed.
const all = import.meta.glob(["./**/*.*s", "./**/*.tsx"]);
export const modules = Object.fromEntries(
  Object.entries(all).filter(([path]) => path.split("/").pop()!.split(".").length === 2),
);
