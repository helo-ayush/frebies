"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { MotionConfig } from "motion/react";
import { buttonClasses } from "@/components/ui/Button";
import { AuthBrand } from "./AuthBrand";
import { useAuthSession } from "./AuthContext";

export function AuthErrorBanner({
  message,
  actionLabel,
  actionHref,
}: {
  message: string;
  actionLabel?: string;
  actionHref?: string;
}) {
  return (
    <div
      key={message}
      role="alert"
      className="fb-unfold break-words rounded-lg bg-danger-soft px-3.5 py-3 text-[14px] leading-[1.5] text-danger"
    >
      <p>{message}</p>
      {actionLabel && actionHref ? (
        <Link href={actionHref} className="mt-1 inline-flex min-h-6 items-center font-medium underline underline-offset-4 hover:text-ink">
          {actionLabel}
        </Link>
      ) : null}
    </div>
  );
}

const TEXT_LINK =
  "text-ink underline decoration-faint/60 underline-offset-[3px] transition-colors hover:text-accent-text hover:decoration-current";

/**
 * The Terms and Privacy line under the sign-up and sign-in forms. Sign-in carries it too, because
 * signing in with Google can create an account. The links open in a new tab so the form keeps what was typed.
 */
export function AuthLegalNote({ action }: { action: string }) {
  return (
    <p className="text-balance text-center text-[12.5px] leading-[1.6] text-muted">
      By {action}, you agree to our{" "}
      <Link href="/terms" target="_blank" className={TEXT_LINK}>
        Terms of Service
      </Link>{" "}
      and confirm you have read our{" "}
      <Link href="/privacy" target="_blank" className={TEXT_LINK}>
        Privacy Policy
      </Link>
      .
    </p>
  );
}

/** "No account yet? Create one": the way to the other page, with the email and return page kept. Closes the card. */
export function AuthOtherPage({ question, label, href }: { question: string; label: string; href: string }) {
  return (
    <p className="text-center text-[14px] text-muted sm:-mx-8 sm:!-mb-8 sm:!mt-7 sm:rounded-b-2xl sm:border-t sm:border-line sm:bg-canvas sm:py-2">
      {question}{" "}
      <Link href={href} className="inline-block py-2 font-semibold text-ink underline-offset-4 hover:underline">
        {label}
      </Link>
    </p>
  );
}

/** The logo, a card with the form (or who is signed in), and the way back to the tools. On phones the card is the page. */
export function AuthShell({ redirectUrl, children }: { redirectUrl: string; children: ReactNode }) {
  const { clerkEnabled, isLoaded, isSignedIn, user, signOut } = useAuthSession();

  return (
    <div className="flex min-h-dvh flex-col bg-canvas px-5 text-ink">
      <main className="mx-auto flex w-full max-w-[420px] flex-1 flex-col justify-center py-8">
        <AuthBrand />

        <div className="mt-5 sm:mt-6 sm:rounded-2xl sm:border sm:border-line sm:bg-panel sm:p-8 sm:shadow-[0_16px_40px_-28px_rgb(0_0_0/0.35)]">
          <MotionConfig reducedMotion="user">
          {isLoaded && isSignedIn && user ? (
            <div>
              <AuthHeading title="You are in" />
              <div className="mt-6 flex items-center gap-3.5 rounded-xl border border-line bg-canvas p-3.5">
                {user.imageUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={user.imageUrl}
                    alt={user.fullName ?? user.email ?? "Signed-in user"}
                    className="h-11 w-11 shrink-0 rounded-full object-cover"
                  />
                ) : (
                  <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-active text-[15px] font-semibold">
                    {user.initials}
                  </span>
                )}
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[15px] font-semibold">{user.fullName ?? "Signed in"}</p>
                  {user.email ? <p className="truncate text-[14px] text-muted">{user.email}</p> : null}
                </div>
              </div>
              <Link href={redirectUrl || "/dashboard"} className="fb-run mt-5">
                <span className="fb-run-label">Continue</span>
              </Link>
              <button type="button" onClick={() => signOut()} className={buttonClasses("secondary", "lg", "mt-2 w-full rounded-lg")}>
                Sign out
              </button>
            </div>
          ) : (
            children
          )}
          </MotionConfig>
        </div>

        {!clerkEnabled ? (
          <p role="note" className="mt-6 rounded-lg bg-hover px-3.5 py-3 text-[13px] leading-[1.55] text-muted">
            <span className="font-medium text-ink">Clerk keys pending.</span> Add{" "}
            <code>NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY</code> and <code>CLERK_SECRET_KEY</code> in{" "}
            <code>.env.local</code>.
          </p>
        ) : null}
      </main>

      <p className="pb-5 text-center text-[13.5px] leading-[1.5] text-muted">
        Free tools stay unlimited without an account.{" "}
        <Link href="/dashboard" className="inline-block py-2 font-medium text-ink underline-offset-4 hover:underline">
          All tools
        </Link>
      </p>
    </div>
  );
}

/** Title and one line above a form. */
export function AuthHeading({ title, children }: { title: ReactNode; children?: ReactNode }) {
  return (
    <div className="text-center">
      <h1 className="text-[24px] font-semibold leading-[1.25] tracking-[-0.025em]">{title}</h1>
      {children ? <p className="mt-1.5 text-balance text-[14.5px] leading-[1.5] text-muted">{children}</p> : null}
    </div>
  );
}

/** Rule with a word in the middle. */
export function AuthDivider({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-center gap-3">
      <span className="h-px flex-1 bg-line" />
      <span className="text-[13px] text-faint">{children}</span>
      <span className="h-px flex-1 bg-line" />
    </div>
  );
}

/** The quiet text button under a form. */
export const AUTH_QUIET_BUTTON =
  "mx-auto flex h-10 items-center rounded-md px-3 text-[14px] font-medium text-muted transition-colors hover:bg-hover hover:text-ink";
