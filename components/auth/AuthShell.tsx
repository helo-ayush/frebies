"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { MotionConfig } from "motion/react";
import { Clay } from "@/components/clay/Clay";
import { AuthBrand } from "./AuthBrand";
import { useAuthSession } from "./AuthContext";
import "./auth.css";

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
      className="fb-unfold break-words rounded-2xl bg-danger-soft px-[18px] py-3.5 text-[15px] leading-[1.5] text-danger"
    >
      <p>{message}</p>
      {actionLabel && actionHref ? (
        <Link href={actionHref} className="inline-flex min-h-10 items-center font-medium underline underline-offset-4 hover:text-ink">
          {actionLabel}
        </Link>
      ) : null}
    </div>
  );
}

const TEXT_LINK = "app-underline text-ink underline decoration-faint/60 underline-offset-[3px] hover:decoration-current";

/**
 * The Terms and Privacy line under the sign-up and sign-in forms. Sign-in carries it too, because
 * signing in with Google can create an account. The links open in a new tab so the form keeps what was typed.
 */
export function AuthLegalNote({ action }: { action: string }) {
  return (
    <p className="text-balance text-[14px] leading-[1.55] text-muted">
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

/** "No account yet? Create one": the way to the other page, with the email and return page kept. */
export function AuthOtherPage({ question, label, href }: { question: string; label: string; href: string }) {
  return (
    <p className="text-[15.5px] text-muted">
      {question}{" "}
      <Link href={href} className="inline-block py-2 font-medium text-ink underline decoration-1 underline-offset-4 hover:decoration-2">
        {label}
      </Link>
    </p>
  );
}

const Turn = createContext<(turn: number) => void>(() => {});

/** How far the key in the room beside the form is turned, 0 to 1, while the caller is on screen. */
export function useKeyTurn(turn: number) {
  const set = useContext(Turn);
  useEffect(() => set(turn), [set, turn]);
  useEffect(() => () => set(0), [set]);
}

/** The two halves of every sign-in page: the form with the logo over it, and the room with the lock. */
export function AuthPage({ turn = 0, children, foot }: { turn?: number; children: ReactNode; foot?: ReactNode }) {
  return (
    <div data-clay-area className="au-page">
      <div className="au-side">
        <AuthBrand className="max-[900px]:text-[#2a0f07]" />
        <main className="au-form">{children}</main>
        {foot}
      </div>
      <div aria-hidden data-room="video" className="au-room">
        <Clay name="key" job={turn} lively playable />
      </div>
    </div>
  );
}

/** The page with the form (or who is signed in), and the way back to the tools. */
export function AuthShell({ redirectUrl, children }: { redirectUrl: string; children: ReactNode }) {
  const { clerkEnabled, isLoaded, isSignedIn, user, signOut } = useAuthSession();
  const [turn, setTurn] = useState(0);
  const inside = Boolean(isLoaded && isSignedIn && user);

  return (
    <AuthPage
      turn={inside ? 1 : turn}
      foot={
        <p className="text-center text-[14.5px] leading-[1.5] text-muted">
          Free tools stay unlimited without an account.{" "}
          <Link href="/dashboard" className="inline-block py-2 font-medium text-ink underline-offset-4 hover:underline">
            All tools
          </Link>
        </p>
      }
    >
      <Turn.Provider value={setTurn}>
        <MotionConfig reducedMotion="user">
          {inside && user ? (
            <div>
              <AuthHeading title="You are in" />
              <div className="mt-7 flex items-center gap-4">
                {user.imageUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={user.imageUrl}
                    alt={user.fullName ?? user.email ?? "Signed-in user"}
                    className="h-14 w-14 shrink-0 rounded-full object-cover"
                  />
                ) : (
                  <span className="grid h-14 w-14 shrink-0 place-items-center rounded-full bg-active text-[18px] font-medium">
                    {user.initials}
                  </span>
                )}
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[17px] font-medium">{user.fullName ?? "Signed in"}</p>
                  {user.email ? <p className="truncate text-[15px] text-muted">{user.email}</p> : null}
                </div>
              </div>
              <Link href={redirectUrl || "/dashboard"} className="fb-run mt-8">
                <span className="fb-run-label">Continue</span>
              </Link>
              <button type="button" onClick={() => signOut()} className="au-quiet mt-2.5">
                Sign out
              </button>
            </div>
          ) : (
            children
          )}
        </MotionConfig>
      </Turn.Provider>

      {!clerkEnabled ? (
        <p role="note" className="mt-6 rounded-2xl bg-hover px-[18px] py-3 text-[14px] leading-[1.55] text-muted">
          <span className="font-medium text-ink">Clerk keys pending.</span> Add{" "}
          <code className="break-words">NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY</code> and <code>CLERK_SECRET_KEY</code> in{" "}
          <code>.env.local</code>.
        </p>
      ) : null}
    </AuthPage>
  );
}

/** Title and one line above a form. */
export function AuthHeading({ title, children }: { title: ReactNode; children?: ReactNode }) {
  return (
    <div>
      <h1 className="app-h1">{title}</h1>
      {children ? <p className="mt-3 text-pretty text-[16.5px] leading-[1.5] text-muted">{children}</p> : null}
    </div>
  );
}

/** A word between the two ways in. */
export function AuthDivider({ children }: { children: ReactNode }) {
  return <p className="text-center text-[14.5px] text-faint">{children}</p>;
}

/** The quiet text button under a form. */
export const AUTH_QUIET_BUTTON = "au-quiet";
