import type { Metadata } from "next";
import { Motion } from "@/components/ui";
import { AccountClient } from "@/components/billing/AccountClient";
import { Footer } from "@/components/landing/site/Closing";
import { Nav } from "@/components/landing/site/Nav";
import { pageMetadata } from "@/lib/seo/metadata";

/** A private page: the shell is static, the numbers load in the browser for the signed-in person only. */
export const metadata: Metadata = {
  ...pageMetadata({
    path: "/account",
    title: "Your credits",
    description: "Your frebies credits: today's daily credits, your pass, top-ups and history.",
  }),
  robots: { index: false, follow: false },
};

export default function AccountPage() {
  return (
    <Motion>
      <Nav home={false} />
      <main className="min-h-[70svh] pt-[var(--fb-nav)]">
        <AccountClient />
      </main>
      <Footer />
    </Motion>
  );
}
