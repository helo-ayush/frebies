"use client";

import type { ReactNode } from "react";
import { useRouter } from "next/navigation";
import { ClerkProvider } from "@clerk/react";
import { AUTH_ROUTES, toSameOriginPath } from "@/lib/auth/clerk-config";

/** Clerk for a site that is plain files: everything runs in the browser, page moves use Next's router. */
export function ClerkRoot({ publishableKey, children }: { publishableKey: string; children: ReactNode }) {
  const router = useRouter();
  return (
    <ClerkProvider
      publishableKey={publishableKey}
      signInUrl={AUTH_ROUTES.signIn}
      signUpUrl={AUTH_ROUTES.signUp}
      signInFallbackRedirectUrl={AUTH_ROUTES.afterAuth}
      signUpFallbackRedirectUrl={AUTH_ROUTES.afterAuth}
      afterSignOutUrl={AUTH_ROUTES.afterAuth}
      // Clerk's SDK sends usage telemetry from development instances; the privacy policy promises none.
      telemetry={false}
      routerPush={(to) => router.push(toSameOriginPath(to, AUTH_ROUTES.afterAuth))}
      routerReplace={(to) => router.replace(toSameOriginPath(to, AUTH_ROUTES.afterAuth))}
    >
      {children}
    </ClerkProvider>
  );
}
