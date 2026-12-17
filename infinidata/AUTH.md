# Sign-in (Convex Auth → Clerk)

Epic 160 moves every Infini app from Convex Auth to one Clerk application,
**Infini Fantasy** (`app_3NWjpmBZKPOyXEyS6U1b3DGtAcX`). Until the cutover, both
run side by side: each web app picks one at build time with
`VITE_AUTH_PROVIDER`, and Convex accepts tokens from both.

## How it fits together

- `shared/auth/AppAuthProvider.tsx` wraps every web app. With
  `VITE_AUTH_PROVIDER=clerk` it renders `ClerkProvider` +
  `ConvexProviderWithClerk`; otherwise `ConvexAuthProvider`, as before.
- Shared UI signs out through `useAppAuthActions()`, never
  `@convex-dev/auth`'s `useAuthActions`, so it works under both.
- `convex/auth.config.ts` trusts Clerk's issuer when
  `CLERK_JWT_ISSUER_DOMAIN` is set on the deployment, next to Convex Auth.
- Our `users` table stays the source of truth: ids never change, and the
  Clerk id is stored beside them (story 166).

## Environment

Never paste keys into Shortcut, chat, PRs or this file. Pull them with the
Clerk CLI (`npx -y clerk@latest env pull`) or copy them from the Clerk
Dashboard straight into the env settings.

| Where | Variable | Value |
| --- | --- | --- |
| Convex deployment (dev, later prod) | `CLERK_JWT_ISSUER_DOMAIN` | The instance's Frontend API URL (Clerk Dashboard → API keys) |
| Each web app's `.env.local` and Vercel project/environment | `VITE_AUTH_PROVIDER` | `clerk` to use Clerk; unset for Convex Auth |
| Same | `VITE_CLERK_PUBLISHABLE_KEY` | The instance's publishable key (public, safe in the bundle) |

`CLERK_SECRET_KEY` and the webhook signing secret only ever go in Convex
env (stories 166/167). Never in a `VITE_` variable.

Each Clerk instance needs a way to mint tokens with the `convex` audience.
`ConvexProviderWithClerk` uses the session token when it already carries
`aud: "convex"` (Clerk Dashboard → Integrations → Convex), and otherwise a
JWT template named `convex`. The development instance uses the template
(created Dec 16, 2026 with the CLI: `aud: "convex"` plus `email`,
`email_verified`, `name`, `given_name`, `family_name`, `external_id`, 60s
lifetime). Production needs one or the other before its flag flips. Without
either, Clerk signs people in but Convex sees no one.

## Shared session across the apps

- **Production:** the production instance lives on `infinifantasy.com`, so a
  session made on draft. also works on league., yoffs. and bid. with no
  satellite domains. Needs Clerk's DNS records (Frontend API CNAME
  `clerk.infinifantasy.com` plus the email sender records) verified (story 162).
- **Dev, localhost and Vercel previews:** the development instance works on
  any URL, including `*.vercel.app`, but expect to sign in once per app there.
  Production keys refuse other domains, so previews always use dev.

## Losing access to an email

Handled by hand until there's a flow for it (story 170): a super-admin
confirms the person's identity some other way, changes the email on their
Clerk user in the Clerk Dashboard. Once the Clerk webhook lands (story 166),
`user.updated` carries the change to our `users` row.
