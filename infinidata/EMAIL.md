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
- **Suppressed addresses**: anything in the `emailSuppressions` table is skipped, and the log says why. Resend's webhook adds an address there on a hard bounce or a spam complaint (see Bounces and complaints below).
- **Links**: each app's link comes from its `APP_BASE_URL_*` env var (see `requireAppBaseUrl`). A missing one falls back to the landing site.

## Why the Resend component

We use Convex's Resend component (`@convex-dev/resend`, registered in `convex/convex.config.ts`) rather than raw `fetch`. It already does what story 177 asked us to build:

- a durable queue
- batching under Resend's rate limit
- retries with backoff on 429 and 5xx
- enqueue-time dedupe by idempotency key

The rest of the codebase calls providers with raw `fetch`, and so does the older `convex/lib/email.ts`, which still sends Convex Auth's password-reset code (it goes away at the Clerk cutover). The Yahoo reconnect alert moved to `internal.email.send` in story 513. Rebuilding the queue and retries by hand would be more code than the component.

The component keeps every email it sends in its own tables. Nothing cleans them up yet. Story 175 (auth and email usage check) should decide on a cleanup cron.

## Bounces and complaints

Story 179. Resend posts its delivery events to `/resend/webhook` on the deployment's `.convex.site` URL (`convex/http.ts`). The route checks the Svix signature with `RESEND_WEBHOOK_SECRET`, then hands the event to the Resend component, which updates its copy of the email and calls `convex/emailEvents.ts`'s `recordResendEvent` through its callback queue.

- **What's kept**: delivered, bounced and complained events, one `emailEvents` row each, indexed by address. A daily cron deletes rows older than 90 days, 100 at a time. Other event types (sent, opened, clicked, delayed, failed) are ignored.
- **Do-not-send**: a hard bounce (Resend's bounce type `Permanent`) or any spam complaint adds the address to `emailSuppressions`. Soft bounces are recorded but don't stop mail. Rows stay until someone deletes one in the dashboard, which is also how to let an address receive mail again.
- **Only our sends**: the component drops events for email it didn't send. That covers the older `convex/lib/email.ts` sender and the other deployment's mail, since a Resend webhook gets every email on the account.
- **First send after deploy**: the component stores the callback with each send, so events only reach `recordResendEvent` once the new code has sent at least one email.
- **Setup**: in Resend, Webhooks, add an endpoint at `https://<deployment>.convex.site/resend/webhook` with the events `email.delivered`, `email.bounced` and `email.complained`, then set its signing secret (starts with `whsec_`) as `RESEND_WEBHOOK_SECRET` on that deployment. Until it's set the route answers 503, so Resend keeps retrying instead of dropping events.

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
| `RESEND_WEBHOOK_SECRET` | The signing secret of the Resend webhook pointed at this deployment's `/resend/webhook`. Dev and prod each have their own endpoint and secret. Missing: the route answers 503. |

The domain is verified in Resend, with SPF, DKIM and DMARC records at Namecheap. Mail to Apple "Hide My Email" addresses also needs the domain registered with Apple (story 453).

**Prod env vars:** `infinidata/.env.local` holds a dev deploy key, so `npx convex env set --prod` from here silently changes **dev**. Set prod variables in the Convex dashboard.
