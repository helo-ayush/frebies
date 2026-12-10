import type { Metadata } from "next";
import { Suspense } from "react";
import { SignUpClient } from "@/components/auth/SignUpClient";
import { FREE_OFFER } from "@/lib/site/offer";

export const metadata: Metadata = {
  title: "Create account · frebies",
  description: `Create a free frebies account for the AI tools: voices, dubbing and upscaling. ${FREE_OFFER.sentence}`,
  robots: { index: false, follow: false },
};

export default function SignUpPage() {
  return (
    <Suspense fallback={<div className="min-h-dvh bg-canvas" />}>
      <SignUpClient />
    </Suspense>
  );
}

