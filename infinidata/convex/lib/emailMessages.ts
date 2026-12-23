import { v, type Infer } from "convex/values";
import { signInAppValidator } from "../schema";

// What internal.email.send takes (story 177): which template, the data it
// fills in, and the app it's about. Each template is one branch of the
// union, so a caller can't pass another template's data. The React Email
// side lives in infinidata/emails/.

export const emailMessageValidator = v.union(
  v.object({
    template: v.literal("welcome"),
    data: v.object({ name: v.union(v.string(), v.null()) }),
  }),
  // Story 513: a commissioner's Yahoo token died. link is null when the
  // app's base URL isn't set.
  v.object({
    template: v.literal("yahooReconnect"),
    data: v.object({ link: v.union(v.string(), v.null()) }),
  }),
);

export type EmailMessage = Infer<typeof emailMessageValidator>;

// null when the email isn't about one app, e.g. a welcome for an account
// the Clerk webhook created before its first sign-in in any app.
export const emailAppValidator = v.union(signInAppValidator, v.null());

export type EmailApp = Infer<typeof emailAppValidator>;

// How long after a new account's row is created the welcome email goes
// out (convex/welcomeEmail.ts). When the Clerk webhook creates the row
// before their first sign-in, this gives that sign-in time to record which
// app they're in (createdApp, see linkClerkUser), so the email can be named
// for it. A sign-in later than this gets the infinifantasy-wide version.
export const WELCOME_EMAIL_DELAY_MS = 60_000;
