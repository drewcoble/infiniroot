import { ConvexAuthProvider } from "@convex-dev/auth/react";
import { ConvexQueryClient } from "@convex-dev/react-query";
import { Card, MantineProvider, Modal, SegmentedControl, mergeThemeOverrides } from "@mantine/core";
import "@mantine/core/styles.css";
import "@mantine/charts/styles.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRouter, RouterProvider } from "@tanstack/react-router";
import { Analytics } from "@vercel/analytics/react";
import { ConvexReactClient } from "convex/react";
import React from "react";
import ReactDOM from "react-dom/client";
// Barlow for all text and numbers, same as the other glass apps (see
// index.css's --app-font-* / --font-numeric) - Latin subset, bundled
// rather than loaded from Google Fonts.
import "@fontsource/barlow/latin-400.css";
import "@fontsource/barlow/latin-500.css";
import "@fontsource/barlow/latin-600.css";
import "@fontsource/barlow/latin-700.css";
// Red Hat Mono (semibold) for badge text - see index.css's --font-badge.
import "@fontsource/red-hat-mono/latin-600.css";
import "./index.css";
import { routeTree } from "./routeTree.gen";
import { cssVariablesResolver, theme } from "@shared/theme";
import { installStaleChunkReload } from "@shared/errors";
import glassMantine from "@shared/glass/GlassMantine.module.css";
import glassModal from "@shared/glass/GlassModal.module.css";

// A stale JS chunk after a deploy replaces this tab's already-loaded build -
// see shared/errors.ts's own comment. Installed before the router even
// renders so most cases reload before React ever shows an error.
installStaleChunkReload();

// The glass apps' text font (Barlow), overriding the shared theme's
// Inter / Space Grotesk. Every Mantine Card, SegmentedControl and Modal is
// glass too (shared/glass's Mantine skins), so Settings and the bid modal
// read as glass without being rebuilt from the glass card primitives -
// same as infinidraft.
const faabTheme = mergeThemeOverrides(theme, {
  fontFamily: "var(--app-font-body)",
  headings: {
    fontFamily: "var(--app-font-heading)",
    fontWeight: "var(--app-heading-weight)",
  },
  components: {
    Card: Card.extend({ classNames: { root: glassMantine.card ?? "" } }),
    SegmentedControl: SegmentedControl.extend({
      classNames: {
        root: glassMantine.segmentedRoot ?? "",
        indicator: glassMantine.segmentedIndicator ?? "",
        label: glassMantine.segmentedLabel ?? "",
      },
    }),
    Modal: Modal.extend({
      classNames: {
        content: glassModal.content ?? "",
        header: glassModal.header ?? "",
        title: glassModal.title ?? "",
        overlay: glassModal.overlay ?? "",
      },
    }),
  },
});

const convexUrl = import.meta.env.VITE_CONVEX_URL as string | undefined;

if (!convexUrl) {
  throw new Error(
    "VITE_CONVEX_URL is not set. Copy .env.local.example to .env.local and " +
      "point it at the SAME Convex deployment infinidraft/infinileague use.",
  );
}

const convex = new ConvexReactClient(convexUrl);

// Available for later use (e.g. TanStack Query's placeholderData semantics
// when a query's args change) - same pattern infinidraft/infinileague's own
// main.tsx use.
const convexQueryClient = new ConvexQueryClient(convex);
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      queryKeyHashFn: convexQueryClient.hashFn(),
      queryFn: convexQueryClient.queryFn(),
    },
  },
});
convexQueryClient.connect(queryClient);

const router = createRouter({ routeTree });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Root element #root not found");
}

ReactDOM.createRoot(rootElement).render(
  <React.StrictMode>
    {/* No custom `storage` here (unlike infinidraft's authCookieStorage) -
        that exists to share a session across *subdomains* of one registrable
        domain. infinifaab.com is yet another separate registrable domain
        from infinidraft.com/infinileague.com, so cookie-domain sharing can't
        apply here regardless - each domain gets its own independent
        sign-in against the same underlying account (see INFINILEAGUE.md's
        "same account, separate sign-in" decision, which this app follows
        too). shouldHandleCode={false} for the same reason as the other two
        apps: only the Password provider is configured, so there's no
        legitimate flow that puts a real sign-in `?code=` on this app's
        URLs. */}
    <ConvexAuthProvider client={convex} shouldHandleCode={false}>
      <QueryClientProvider client={queryClient}>
        <MantineProvider
          theme={faabTheme}
          defaultColorScheme="dark"
          cssVariablesResolver={cssVariablesResolver}
        >
          <Analytics />
          <RouterProvider router={router} />
        </MantineProvider>
      </QueryClientProvider>
    </ConvexAuthProvider>
  </React.StrictMode>,
);
