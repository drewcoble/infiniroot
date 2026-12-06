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
// Barlow for all text and numbers, same as infinileague/infiniyoffs (see
// index.css's --app-font-* / --font-numeric) - Latin subset, bundled
// rather than loaded from Google Fonts.
import "@fontsource/barlow/latin-400.css";
import "@fontsource/barlow/latin-500.css";
import "@fontsource/barlow/latin-600.css";
import "@fontsource/barlow/latin-700.css";
// Red Hat Mono (semibold) for badge text - see index.css's --font-badge.
import "@fontsource/red-hat-mono/latin-600.css";
import "./index.css";
import { authCookieStorage } from "./lib/authStorage";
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
// Inter / Space Grotesk. Read from index.css's --app-font-* variables so
// the font is defined in one place. Every Mantine Card, SegmentedControl
// and Modal is
// glass too (shared/glass's Mantine skins), so the form-heavy pages
// (Settings, Keepers, Billing) read as glass without each one being
// rebuilt from the glass card primitives.
const draftTheme = mergeThemeOverrides(theme, {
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
    "VITE_CONVEX_URL is not set. Copy .env.local.example to .env.local and fill it in " +
      "(the URL is printed when you run `npx convex dev`).",
  );
}

const convex = new ConvexReactClient(convexUrl);

// Lets components use TanStack Query's useQuery (via convexQuery()) for
// Convex queries where its caching semantics - especially
// placeholderData/isFetching - are useful, e.g. keeping a table's previous
// results visible while its args change instead of flashing to a loading
// state. Still backed by Convex's live/reactive subscriptions under the hood.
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
    {/* shouldHandleCode={false}: by default @convex-dev/auth's client
        automatically tries to consume a `?code=` URL query param as one of
        its own OAuth/magic-link sign-in codes on every mount - this app
        only configures the Password provider (see convex/auth.ts), so
        there's no legitimate flow that ever puts a real one there. Left at
        the default, an unrelated `code` param from anywhere else (e.g. a
        redirect back from this domain's Vercel deployment-protection SSO
        wall) gets misread as a bogus sign-in attempt on every fresh load,
        with no credentials ever entered - this is what was actually
        causing the "must be signed in" crash loop on develop.infinidraft.com,
        not anything about stale stored tokens. */}
    {/* storage={authCookieStorage}: undefined today (falls back to the
        library's own localStorage default) everywhere until the
        www/auction/snake subdomain split ships and sets
        VITE_AUTH_COOKIE_DOMAIN - see src/lib/authStorage.ts and
        SNAKE_DRAFT.md §5.4 for why a session needs to be readable across
        subdomains rather than trapped on whichever one signed in. */}
    <ConvexAuthProvider
      client={convex}
      shouldHandleCode={false}
      {...(authCookieStorage ? { storage: authCookieStorage } : {})}
    >
      <QueryClientProvider client={queryClient}>
        <MantineProvider
          theme={draftTheme}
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
