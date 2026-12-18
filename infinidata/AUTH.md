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
  Clerk id is stored beside them (story 166). See "Linking Clerk accounts
  to our users" below.

## Environment

Never paste keys into Shortcut, chat, PRs or this file. Pull them with the
Clerk CLI (`npx -y clerk@latest env pull`) or copy them from the Clerk
Dashboard straight into the env settings.

| Where | Variable | Value |
| --- | --- | --- |
| Convex deployment (dev, later prod) | `CLERK_JWT_ISSUER_DOMAIN` | The instance's Frontend API URL (Clerk Dashboard → API keys) |
| Each web app's `.env.local` and Vercel project/environment | `VITE_AUTH_PROVIDER` | `clerk` to use Clerk; unset for Convex Auth |
| Same | `VITE_CLERK_PUBLISHABLE_KEY` | The instance's publishable key (public, safe in the bundle) |

| Convex deployment (dev, later prod) | `CLERK_WEBHOOK_SIGNING_SECRET` | The `whsec_...` signing secret of that instance's webhook endpoint (below) |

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

Whichever it uses, the token must carry `email`, `email_verified` and
`external_id` (Clerk's default session claims leave them out). Linking needs
them, so `ensureCurrentUser` refuses a Clerk token whose `email_verified`
claim is missing or isn't a true/false value rather than give an existing person a new, empty account that can't
be undone later.

## Linking Clerk accounts to our users

Every Convex function finds the caller through `convex/lib/currentUser.ts`
(`getCurrentUserId` / `requireCurrentUserId`, `getCurrentUserIdInAction` in
actions), never `@convex-dev/auth`'s `getAuthUserId`:

- A Convex Auth token's subject is `<users id>|<session id>`, read with no
  database read, as before.
- A Clerk token (its issuer is `CLERK_JWT_ISSUER_DOMAIN`) is looked up with
  one indexed read, `users.by_clerk_user_id`. It resolves to nothing until
  the account is linked, and nothing for a row marked deleted.

Linking happens in `users.ensureCurrentUser`, which every app runs right
after sign-in (`shared/auth/useEnsureCurrentUser.ts`; under Clerk the app
holds its screens until it settles), and in the webhook. In order: the row
already carrying this `clerkUserId`; else the row whose id is the Clerk
user's `externalId` (set by the import, story 167); else the one row with
the same verified email (lowercased); else a new row with
`createdVia: "clerk"` and the app it was created in (story 178's hook). A
row already linked to another Clerk account is never taken, an unverified
email never links, and Apple private relay addresses link only by
`clerkUserId`/`externalId`. `clerkUserId` is written once.

Convex Auth's password sign-up never checks the email it stores, so anyone
could register someone else's address first. When a Clerk sign-in (or the
webhook) claims a row by email, the same mutation deletes that row's Convex
Auth accounts, their codes, its sessions and their refresh tokens
(`removeConvexAuthSignIns`): the verified Clerk account becomes the only way
in. That person can no longer use password sign-in in apps still on Convex
Auth, and a Convex Auth token already issued keeps working until it expires
(an hour). Linking by `externalId` keeps the password, since the import
(story 167) decides those matches deliberately; 167 should not match by an
unverified email for the same reason. Because the first Clerk sign-in removes the
password everywhere, flip all four apps to Clerk together on an environment;
otherwise that person is locked out of the apps still on Convex Auth, and
signing up there again makes a second, empty account.

### Webhook

`POST <Convex site URL>/clerk/webhook` (the deployment's `.convex.site`
URL, not `.convex.cloud`). It checks the Svix signature with
`CLERK_WEBHOOK_SIGNING_SECRET` and handles `user.created`, `user.updated`
(email and name changes, onto `users` and `userProfiles`) and
`user.deleted` (sets `users.deletedAt`; leagues and history stay). It
answers 503 until the secret is set, so Clerk keeps retrying instead of
dropping events.

Setting it up for an instance: Clerk Dashboard → Webhooks → Add endpoint
with that URL, subscribed to `user.created`, `user.updated` and
`user.deleted`; then copy the endpoint's signing secret into the matching
Convex deployment's env as `CLERK_WEBHOOK_SIGNING_SECRET`.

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
Clerk user in the Clerk Dashboard. The Clerk webhook's `user.updated`
carries the change to our `users` and `userProfiles` rows (story 166).
