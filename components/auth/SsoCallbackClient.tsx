"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { HandleSSOCallback } from "@clerk/react";
import { Loader2 } from "lucide-react";
import { buttonClasses } from "@/components/ui/Button";
import { AUTH_ROUTES, afterAuthDestination, sanitizeRedirectUrl } from "@/lib/auth/clerk-config";
import { AuthBrand } from "./AuthBrand";
import { useAuthSession } from "./AuthContext";
import { AuthHeading } from "./AuthShell";

function ClerkSsoCallbackRunner({ redirectUrl }: { redirectUrl: string }) {
  const router = useRouter();

  return (
    <HandleSSOCallback
      navigateToApp={({ decorateUrl }) => {
        const destination = afterAuthDestination(decorateUrl(redirectUrl), redirectUrl);
        if (destination.startsWith("https://")) {
          window.location.href = destination;
          return;
        }
        router.replace(destination);
      }}
      navigateToSignIn={() => {
        router.replace(
          `${AUTH_ROUTES.signIn}?redirect_url=${encodeURIComponent(redirectUrl)}`,
        );
      }}
      navigateToSignUp={() => {
        router.replace(
          `${AUTH_ROUTES.signUp}?redirect_url=${encodeURIComponent(redirectUrl)}`,
        );
      }}
    />
  );
}

export function SsoCallbackClient() {
  const { clerkEnabled } = useAuthSession();
  const searchParams = useSearchParams();
  const redirectUrl = sanitizeRedirectUrl(searchParams.get("redirect_url"), AUTH_ROUTES.afterAuth);

  return (
    <main className="flex min-h-dvh flex-col justify-center bg-canvas px-5 py-8 text-ink">
      <div className="mx-auto w-full max-w-[420px] text-center">
        <AuthBrand />
        <div className="mt-5 sm:mt-6 sm:rounded-2xl sm:border sm:border-line sm:bg-panel sm:p-8">
          {clerkEnabled ? (
            <>
              <AuthHeading title="Letting you in" />
              <p role="status" className="mt-1.5 flex items-center justify-center gap-2 text-[15px] text-muted">
                <Loader2 size={16} className="animate-spin motion-reduce:animate-none" aria-hidden />
                Finishing your Google sign in.
              </p>
              <ClerkSsoCallbackRunner redirectUrl={redirectUrl} />
            </>
          ) : (
            <>
              <AuthHeading title="Clerk keys needed">
                Add your Clerk keys in <code>.env.local</code> to finish Google sign in.
              </AuthHeading>
              <div className="mt-6 flex justify-center gap-2.5">
                <Link href="/sign-in" className={buttonClasses("primary", "lg")}>
                  Sign in
                </Link>
                <Link href="/sign-up" className={buttonClasses("secondary", "lg")}>
                  Sign up
                </Link>
              </div>
            </>
          )}
        </div>
      </div>
    </main>
  );
}
