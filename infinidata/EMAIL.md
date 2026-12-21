# Email

Every app email goes through one internal action, `internal.email.send`
(`convex/email.tsx`). Shortcut epic 161.

## Sending

Call it from a mutation through the scheduler, never inline. The send then
runs outside the user's transaction, so a failed send can't fail their action:

```ts
await ctx.scheduler.runAfter(0, internal.email.send, {
  to: user.email,
  app: "infinileague", // or null when it isn't about one app
  message: { template: "welcome", data: { name: user.name ?? null } },
  idempotencyKey: `welcome:${userId}`,
});
```

- **`idempotencyKey`**: derive it from what triggered the email. The same key never sends twice.
- **Suppressed addresses**: anything in the `emailSuppressions` table is skipped. Story 179 fills that table from Resend's bounce and complaint webhooks.
- **Links**: each app's link comes from its `APP_BASE_URL_*` env var (see `requireAppBaseUrl`). A missing one falls back to the landing site.

## Why the Resend component

We use Convex's Resend component (`@convex-dev/resend`, registered in `convex/convex.config.ts`) rather than raw `fetch`. It already does what story 177 asked us to build:

- a durable queue
- batching under Resend's rate limit
- retries with backoff on 429 and 5xx
- enqueue-time dedupe by idempotency key

The rest of the codebase calls providers with raw `fetch`, and so does the older `convex/lib/email.ts`, which still sends Convex Auth's password-reset code and the Yahoo reconnect alert. Rebuilding the queue and retries by hand would be more code than the component.

The component keeps every email it sends in its own tables. Nothing cleans them up yet. Story 175 (auth and email usage check) should decide on a cleanup cron.

## Templates

Templates are React Email components in `infinidata/emails/`, rendered to HTML plus plain text in the Node action. The shared frame is `emails/components/EmailLayout.tsx`: logo outside the card, a footer saying why they got it. Emails are light by default (the site's paper theme) and switch to its dark theme in mail apps that support `prefers-color-scheme`. Gmail's dark mode recolors the light version itself, and would flip a dark-first email to light. Give every colored element one of the `em-*` classes, or it stays light in dark mode. Brand colors and app names are in `emails/brand.ts`.

To add a template:

1. Add a branch to `emailMessageValidator` (`convex/lib/emailMessages.ts`).
2. Add the component in `emails/`.
3. Add the case in `emails/index.tsx`.

Preview them locally with `npm run email:dev`.

## Environment

| Variable | Notes |
|---|---|
| `RESEND_API_KEY` | Sending-only key, restricted to `mail.infinifantasy.com`. Dev and prod each have their own. Missing: the send throws on a cloud deployment and only logs on a local backend. |
| `RESEND_FROM_EMAIL` | `InfiniFantasy <hello@mail.infinifantasy.com>` |
| `RESEND_REPLY_TO` | An inbox someone reads. Optional; without it, emails drop their "just reply" line. |

The domain is verified in Resend, with SPF, DKIM and DMARC records at Namecheap. Mail to Apple "Hide My Email" addresses also needs the domain registered with Apple (story 453).

**Prod env vars:** `infinidata/.env.local` holds a dev deploy key, so `npx convex env set --prod` from here silently changes **dev**. Set prod variables in the Convex dashboard.
