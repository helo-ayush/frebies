import type { Metadata } from "next";
import { Suspense } from "react";
import { SsoCallbackClient } from "@/components/auth/SsoCallbackClient";
import { AppTheme } from "@/components/shell/AppTheme";

export const metadata: Metadata = {
  title: "Signing you in · frebies",
  robots: { index: false, follow: false },
};

export default function SsoCallbackPage() {
  return (
    <>
      <AppTheme />
      <Suspense fallback={<div className="min-h-dvh bg-canvas" />}>
        <SsoCallbackClient />
      </Suspense>
    </>
  );
}

