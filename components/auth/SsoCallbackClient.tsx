"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { HandleSSOCallback } from "@clerk/react";
import { Loader2 } from "lucide-react";
import { AUTH_ROUTES, afterAuthDestination, sanitizeRedirectUrl } from "@/lib/auth/clerk-config";
import { useAuthSession } from "./AuthContext";
import { AuthHeading, AuthPage } from "./AuthShell";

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
    <AuthPage turn={clerkEnabled ? 1 : 0}>
      {clerkEnabled ? (
        <>
          <AuthHeading title="Letting you in" />
          <p role="status" className="mt-3 flex items-center gap-2.5 text-[16.5px] text-muted">
            <Loader2 size={17} className="animate-spin motion-reduce:animate-none" aria-hidden />
            Finishing your Google sign in.
          </p>
          <ClerkSsoCallbackRunner redirectUrl={redirectUrl} />
        </>
      ) : (
        <>
          <AuthHeading title="Clerk keys needed">
            Add your Clerk keys in <code>.env.local</code> to finish Google sign in.
          </AuthHeading>
          <Link href="/sign-in" className="fb-run mt-8">
            Sign in
          </Link>
          <Link href="/sign-up" className="au-quiet mt-2.5">
            Sign up
          </Link>
        </>
      )}
    </AuthPage>
  );
}
