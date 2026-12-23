import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { useAuth, useSignIn, useSignUp } from "@clerk/react";
import { isClerkAPIResponseError } from "@clerk/react/errors";
import { useConvexAuth } from "convex/react";
import { useAppAuthActions } from "./authProvider";
import { clearPendingDisplayName, setPendingDisplayName } from "./pendingDisplayName";
import { SIGN_IN_APP_ORDER, SIGN_IN_APPS, type SignInApp } from "./signInApps";
import classModule from "./ClerkSignIn.module.css";

// CSS-module lookups are `string | undefined` under noUncheckedIndexedAccess;
// every name used below exists in ClerkSignIn.module.css.
const c = classModule as Record<string, string>;

// The Terms and Privacy Policy live on the marketing site, not in each app.
const LEGAL_BASE_URL = "https://infinifantasy.com";

// Same cap as Convex Auth's sign-up name and convex/lib/clerkUsers.ts's
// cleanName: commissioners see this name in Yoffs.
const DISPLAY_NAME_MAX_LENGTH = 40;

// How long a signed-in person waits for the app to confirm the sign-in
// before being offered sign-out.
const CONFIRM_GRACE_MS = 4000;

// A short wait between code emails, on top of Clerk's own rate limits.
const RESEND_WAIT_SECONDS = 30;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// "infinileague, infinidraft, infiniyoffs and infinifaab"
const ALL_APP_NAMES = (() => {
  const names = SIGN_IN_APP_ORDER.map((id) => `infini${SIGN_IN_APPS[id].wordmark}`);
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1] ?? ""}`;
})();

type Step =
  | { kind: "email" }
  | { kind: "code"; email: string }
  // A new email: the code proved it's theirs. The Clerk account is created
  // only when they press "Create account" with a display name, so closing
  // the tab here leaves no account behind.
  // `created`: this step's sign-up exists (a second press after the legal
  // box appeared adds to it rather than starting over).
  | { kind: "name"; email: string; needsLegal: boolean; created: boolean };

function clerkErrorCode(error: unknown): string | undefined {
  return isClerkAPIResponseError(error) ? error.errors[0]?.code : undefined;
}

// Never repeats Clerk's own wording: that can say whether an email has an
// account. Every message here reads the same for a new or an existing email.
function friendlyMessage(error: unknown): string {
  if (isClerkAPIResponseError(error) && error.status === 429) {
    return "Too many tries. Wait a few minutes and try again.";
  }
  switch (clerkErrorCode(error)) {
    case "form_code_incorrect":
      return "That code isn't right. Check the email and try again.";
    case "verification_expired":
      return "That code has expired. Send a new one below.";
    case "verification_failed":
    case "too_many_requests":
      return "Too many tries. Wait a few minutes and try again.";
    case "form_param_format_invalid":
    case "form_identifier_invalid":
      return "Enter a valid email address.";
    default:
      return "Something went wrong. Please try again.";
  }
}

interface ClerkSignInProps {
  // The app this person came from: "to continue to infini<app>".
  app: SignInApp;
  // Shown above the sign-in, like InfiniFaab's invite preview.
  children?: ReactNode;
  // Fired after sign-out from the "couldn't confirm" state below.
  afterSignOut?: () => void;
}

// The one sign-in every app shows under Clerk (story 168). It renders in
// place of the page someone opened, so when it finishes they're already on
// the page they started on: nothing here navigates.
//
// One flow for sign-in and sign-up: enter an email, get a code, and a new
// email becomes an account once they've picked a display name. Clerk's
// signUpIfMissing keeps the first two steps identical for new and existing
// emails, so the screen never shows which emails have an account.
// Google and Apple buttons join the first step in story 169.
export function ClerkSignIn({ app, children, afterSignOut }: ClerkSignInProps) {
  const { isLoading } = useConvexAuth();
  const { isSignedIn } = useAuth();

  // Signed in to Clerk, yet the app still shows sign-in: Convex didn't accept
  // the token (e.g. no `convex` JWT template on the instance, see
  // infinidata/AUTH.md), or the app couldn't set up the account (Yoffs
  // shows sign-in until its account query answers). The email form can't
  // help a signed-in person, so offer sign-out. Convex takes a moment to
  // confirm a fresh sign-in, so give it a few seconds first.
  const signedInWaiting = !isLoading && isSignedIn === true;
  const unconfirmed = useAfterDelay(signedInWaiting, CONFIRM_GRACE_MS);

  return (
    <div className={c.page}>
      <header className={c.brand}>
        <InfiniMark width={40} />
        <Wordmark suffix="fantasy" />
      </header>
      <main className={c.main}>
        <Pitch app={app} />
        <div className={c.column}>
          <div className={c.extra}>{children}</div>
          {unconfirmed ? (
            <Unconfirmed {...(afterSignOut ? { afterSignOut } : {})} />
          ) : signedInWaiting ? (
            <p className={c.note} role="status" style={{ textAlign: "center" }}>
              Signing you in…
            </p>
          ) : (
            <SignInSteps app={app} />
          )}
          {/* Where Clerk puts its bot check, if the instance turns one on.
              Kept outside the steps so it's there for both the sign-in
              and the sign-up that follows it. */}
          <div id="clerk-captcha" />
        </div>
      </main>
    </div>
  );
}

function SignInSteps({ app }: { app: SignInApp }) {
  const { signIn } = useSignIn();
  const { signUp } = useSignUp();
  const [step, setStep] = useState<Step>({ kind: "email" });
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [legalAccepted, setLegalAccepted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const resendIn = useCountdown();

  async function sendCode(address: string): Promise<boolean> {
    // A fresh sign-in each time, so an attempt left over from earlier in
    // this browser never carries on with another email.
    const created = await signIn.create({ identifier: address, signUpIfMissing: true });
    const sent = created.error ? created : await signIn.emailCode.sendCode();
    if (sent.error) {
      setError(friendlyMessage(sent.error));
      return false;
    }
    resendIn.restart();
    return true;
  }

  async function submitEmail(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const address = email.trim().toLowerCase();
    if (!EMAIL_PATTERN.test(address)) {
      setError("Enter a valid email address.");
      return;
    }
    setError(null);
    setBusy(true);
    try {
      if (await sendCode(address)) {
        setCode("");
        setStep({ kind: "code", email: address });
      }
    } finally {
      setBusy(false);
    }
  }

  async function verify(value: string) {
    if (busy || step.kind !== "code") return;
    setError(null);
    setBusy(true);
    try {
      const verified = await signIn.emailCode.verifyCode({ code: value });
      if (verified.error) {
        if (clerkErrorCode(verified.error) === "sign_up_if_missing_transfer") {
          setName("");
          setLegalAccepted(false);
          setStep({ kind: "name", email: step.email, needsLegal: false, created: false });
        } else {
          setError(friendlyMessage(verified.error));
        }
        return;
      }
      if (signIn.status === "complete") {
        const finalized = await signIn.finalize();
        if (finalized.error) setError(friendlyMessage(finalized.error));
        return;
      }
      // Second factors aren't turned on for the instance; if they ever are,
      // this screen needs a step for them.
      setError("Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  // The verified email moves into a new sign-up, which Clerk turns into an
  // account as soon as nothing is missing - so this waits until they've
  // picked a display name.
  async function submitName(event: FormEvent) {
    event.preventDefault();
    if (busy || step.kind !== "name") return;
    const displayName = name.trim();
    if (!displayName) {
      setError("Enter the name your league will see.");
      return;
    }
    if (step.needsLegal && !legalAccepted) {
      setError("Tick the box to agree to the Terms and Privacy Policy.");
      return;
    }
    setError(null);
    setBusy(true);
    try {
      if (!step.created) {
        const created = await signUp.create({
          transfer: true,
          // Kept on the Clerk user too, in case the hand-off below is lost.
          unsafeMetadata: { displayName },
        });
        if (created.error) {
          setError(friendlyMessage(created.error));
          return;
        }
      }
      const current = { ...step, created: true };
      setStep(current);
      // Clerk only takes a name when the instance asks for one; otherwise
      // the name is ours alone, stored on the users row once the new account
      // is linked (users.ensureCurrentUser).
      const missing = signUp.missingFields;
      if (missing.includes("legal_accepted") && !legalAccepted) {
        setStep({ ...current, needsLegal: true });
        setError("Tick the box to agree to the Terms and Privacy Policy.");
        return;
      }
      const updates = {
        ...(missing.includes("first_name") ? { firstName: displayName } : {}),
        ...(missing.includes("legal_accepted") ? { legalAccepted: true } : {}),
      };
      if (Object.keys(updates).length > 0) {
        const updated = await signUp.update(updates);
        if (updated.error) {
          setError(friendlyMessage(updated.error));
          return;
        }
      }
      if (signUp.status !== "complete") {
        // Something else the instance requires (a last name, a phone
        // number) that this screen doesn't ask for.
        console.error("Clerk sign-up still needs", signUp.missingFields);
        setError("We couldn't finish creating your account. Please try again later.");
        return;
      }
      setPendingDisplayName(displayName);
      const finalized = await signUp.finalize();
      if (finalized.error) {
        clearPendingDisplayName();
        setError(friendlyMessage(finalized.error));
      }
    } finally {
      setBusy(false);
    }
  }

  async function resend() {
    if (busy || step.kind !== "code" || resendIn.seconds > 0) return;
    setError(null);
    setBusy(true);
    try {
      if (await sendCode(step.email)) setCode("");
    } finally {
      setBusy(false);
    }
  }

  function startOver() {
    void signIn.reset();
    resendIn.clear();
    setError(null);
    setCode("");
    setStep({ kind: "email" });
  }

  const errorLine = error ? (
    <p className={c.error} role="alert">
      {error}
    </p>
  ) : null;

  if (step.kind === "code") {
    return (
      <>
        <div className={c.topBar}>
          <button type="button" className={c.iconButton} aria-label="Use a different email" onClick={startOver}>
            <BackIcon />
          </button>
        </div>
        <div className={c.heading}>
          <h1 className={c.title}>Check your email</h1>
          <p className={c.sub}>
            We sent a 6-digit code to
            <br />
            <b>{step.email}</b>
          </p>
        </div>
        <form
          className={c.card}
          noValidate
          aria-label="Enter code"
          onSubmit={(event) => {
            event.preventDefault();
            void verify(code);
          }}
        >
          <div className={c.field}>
            <label className={c.label} htmlFor="infini-sign-in-code">
              Code
            </label>
            <input
              id="infini-sign-in-code"
              className={`${c.input} ${c.code}`}
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              // The code is the only thing to do on this step.
              autoFocus
              value={code}
              aria-invalid={error ? true : undefined}
              onChange={(event) => {
                const digits = event.currentTarget.value.replace(/\D/g, "").slice(0, 6);
                setCode(digits);
                // A pasted or autofilled code goes straight through.
                // Only when the digits changed, so a stray keystroke doesn't
                // spend another try on the same code.
                if (digits.length === 6 && digits !== code) void verify(digits);
              }}
            />
          </div>
          {errorLine}
          <button type="submit" className={c.button} disabled={busy || code.length !== 6}>
            Continue
          </button>
        </form>
        <div className={c.after}>
          <button type="button" className={c.link} onClick={() => void resend()} disabled={busy || resendIn.seconds > 0}>
            {resendIn.seconds > 0 ? `Didn't get it? Resend in ${formatSeconds(resendIn.seconds)}` : "Resend code"}
          </button>
          <button type="button" className={c.link} onClick={startOver}>
            Use a different email
          </button>
        </div>
      </>
    );
  }

  if (step.kind === "name") {
    return (
      <>
        <div className={c.heading}>
          <h1 className={c.title}>Create your account</h1>
          <p className={c.sub}>
            For <b>{step.email}</b>
          </p>
        </div>
        <form className={c.card} noValidate aria-label="Create your account" onSubmit={(event) => void submitName(event)}>
          <div className={c.field}>
            <label className={c.label} htmlFor="infini-sign-in-name">
              Display name
            </label>
            <input
              id="infini-sign-in-name"
              className={c.input}
              type="text"
              autoComplete="name"
              maxLength={DISPLAY_NAME_MAX_LENGTH}
              placeholder="Your name"
              // The name is the only thing to do on this step.
              autoFocus
              value={name}
              aria-describedby="infini-sign-in-name-hint"
              onChange={(event) => setName(event.currentTarget.value)}
            />
            <span id="infini-sign-in-name-hint" className={c.hint}>
              Shown to your league's commissioner
            </span>
          </div>
          {step.needsLegal ? (
            <label className={c.check}>
              <input
                type="checkbox"
                checked={legalAccepted}
                onChange={(event) => setLegalAccepted(event.currentTarget.checked)}
              />
              <span>
                I agree to the <LegalLink page="terms">Terms</LegalLink> and{" "}
                <LegalLink page="privacy">Privacy Policy</LegalLink>
              </span>
            </label>
          ) : (
            <p className={c.note}>
              By creating an account, you agree to our <LegalLink page="terms">Terms</LegalLink> and{" "}
              <LegalLink page="privacy">Privacy Policy</LegalLink>.
            </p>
          )}
          {errorLine}
          <button type="submit" className={c.button} disabled={busy}>
            Create account
          </button>
        </form>
        <div className={c.after}>
          <button type="button" className={c.link} onClick={startOver}>
            Use a different email
          </button>
        </div>
      </>
    );
  }

  const appName = SIGN_IN_APPS[app].wordmark;
  return (
    <>
      <div className={c.heading}>
        <h1 className={c.title}>Sign in</h1>
        <span className={c.chip}>
          <InfiniMark width={22} />
          <span>
            to continue to <Wordmark suffix={appName} />
          </span>
        </span>
      </div>
      <form className={c.card} noValidate aria-label="Sign in" onSubmit={(event) => void submitEmail(event)}>
        <div className={c.field}>
          <label className={c.label} htmlFor="infini-sign-in-email">
            Email
          </label>
          <input
            id="infini-sign-in-email"
            className={c.input}
            type="email"
            autoComplete="email"
            placeholder="you@example.com"
            value={email}
            aria-invalid={error ? true : undefined}
            onChange={(event) => setEmail(event.currentTarget.value)}
          />
        </div>
        {errorLine}
        <button type="submit" className={c.button} disabled={busy}>
          <MailIcon />
          Email me a code
        </button>
      </form>
      <p className={c.note} style={{ textAlign: "center" }}>
        <span className={c.mobileOnly}>
          One account for {ALL_APP_NAMES}.{" "}
        </span>
        New here? The same steps make your account.
        <span className={c.inlineLinks}>
          {" "}
          <LegalLink page="terms">Terms</LegalLink> · <LegalLink page="privacy">Privacy</LegalLink>
        </span>
      </p>
      <nav className={c.footer} aria-label="Legal">
        <LegalLink page="terms">Terms</LegalLink>
        <LegalLink page="privacy">Privacy</LegalLink>
      </nav>
    </>
  );
}

// Signed in to Clerk, but Convex didn't accept it. Clerk's own components
// loop in this state, so offer sign-out instead (see infinidata/AUTH.md).
function Unconfirmed({ afterSignOut }: { afterSignOut?: () => void }) {
  const { signOut } = useAppAuthActions();
  return (
    <div className={c.card}>
      <p className={c.note}>You're signed in, but this app couldn't confirm it. Sign out and try again.</p>
      <button
        type="button"
        className={`${c.button} ${c.secondary}`}
        onClick={() => {
          void (async () => {
            await signOut();
            afterSignOut?.();
          })();
        }}
      >
        Sign out
      </button>
    </div>
  );
}

// The "one account" side of the desktop layout (board L03DesktopSignIn),
// hidden on phones.
function Pitch({ app }: { app: SignInApp }) {
  return (
    <section className={c.pitch} aria-labelledby="infini-sign-in-pitch">
      <div className={c.eyebrow}>One account</div>
      <h2 id="infini-sign-in-pitch" className={c.pitchTitle}>
        Sign in once and every Infini app knows you
      </h2>
      <p className={c.pitchText}>Your connected leagues come with you, so there's nothing to set up twice.</p>
      <ul className={c.apps}>
        {SIGN_IN_APP_ORDER.map((id) => (
          <li key={id} className={id === app ? `${c.app} ${c.appCurrent}` : c.app}>
            <span className={c.appIcon}>
              <InfiniMark width={26} />
            </span>
            <span className={c.appText}>
              <Wordmark suffix={SIGN_IN_APPS[id].wordmark} className={c.appName} />
              <span className={c.hint}>{SIGN_IN_APPS[id].description}</span>
            </span>
            {id === app && <span className={c.tag}>Going here</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}

// True once `active` has stayed true for `delayMs`.
function useAfterDelay(active: boolean, delayMs: number): boolean {
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!active) {
      setDone(false);
      return;
    }
    const timer = window.setTimeout(() => setDone(true), delayMs);
    return () => window.clearTimeout(timer);
  }, [active, delayMs]);
  return active && done;
}

// The wait before "Resend code" works again.
function useCountdown() {
  const [endsAt, setEndsAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (endsAt === null) return;
    const timer = window.setInterval(() => {
      const current = Date.now();
      setNow(current);
      if (current >= endsAt) setEndsAt(null);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [endsAt]);

  const seconds = endsAt === null ? 0 : Math.max(0, Math.ceil((endsAt - now) / 1000));
  return {
    seconds,
    restart: () => {
      const start = Date.now();
      setNow(start);
      setEndsAt(start + RESEND_WAIT_SECONDS * 1000);
    },
    clear: () => setEndsAt(null),
  };
}

function formatSeconds(total: number): string {
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

function LegalLink({ page, children }: { page: "terms" | "privacy"; children: ReactNode }) {
  return (
    <a href={`${LEGAL_BASE_URL}/${page}/`} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}

function Wordmark({ suffix, className }: { suffix: string; className?: string | undefined }) {
  return (
    <span className={className ? `${c.wordmark} ${className}` : c.wordmark}>
      <span className={c.infini}>infini</span>
      {suffix}
    </span>
  );
}

function InfiniMark({ width }: { width: number }) {
  return (
    <svg className={c.mark} width={width} height={width / 2} viewBox="0 0 48 24" aria-hidden="true">
      <path
        d="M12 4a8 8 0 1 0 0 16c6 0 10-16 24-16a8 8 0 1 1 0 16C26 20 18 4 12 4z"
        fill="none"
        stroke="currentColor"
        strokeWidth="3"
      />
    </svg>
  );
}

function BackIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M15 6l-6 6 6 6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function MailIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 6h16v12H4zM4 7l8 6 8-6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
    </svg>
  );
}
