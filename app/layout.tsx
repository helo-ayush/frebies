import type { Metadata, Viewport } from "next";
import { Anybody, Host_Grotesk, Inter } from "next/font/google";
import { ClerkRoot } from "@/components/auth/ClerkRoot";
import { SoundEffects } from "@/components/ui/sound";
import { ArcLinkProvider } from "@/components/ArcLinkProvider";
import { AuthSessionProvider } from "@/components/auth/AuthContext";
import { CreditsProvider } from "@/components/billing/CreditsProvider";
import { CspRouteGuard } from "@/components/security/CspRouteGuard";
import {
  getClerkPublishableKey,
} from "@/lib/auth/clerk-config";
import "@/components/arc/foundation.css";
import "./globals.css";
import "./site.css";
import "./app-theme.css";
import "@/components/clay/clay.css";
import "./app-rooms.css";

/** Wide, squared display face. The width axis is what makes it read as signage. */
const wide = Anybody({
  subsets: ["latin"],
  axes: ["wdth"],
  variable: "--font-wide",
  display: "swap",
});

const host = Host_Grotesk({
  subsets: ["latin"],
  variable: "--font-host",
  display: "swap",
});

/** The app's one family (dashboard, tools, account). The landing page keeps the two above. */
const app = Inter({
  subsets: ["latin"],
  axes: ["opsz"],
  variable: "--font-app",
  display: "swap",
});

const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  applicationName: "frebies",
  title: "Frebies: every tool you need, mostly free",
  description:
    "A growing toolbox of file converters, image tools and PDF utilities. Free for everyday work, credits only for AI tools.",
  // Defaults for pages that set none of their own (pages with their own openGraph replace this whole block).
  openGraph: { type: "website", siteName: "frebies", locale: "en_US" },
  twitter: { card: "summary_large_image" },
  formatDetection: { telephone: false, email: false, address: false },
};

export const viewport: Viewport = {
  themeColor: "#e9e9e6",
};

/**
 * Some pages are always loaded in full (see CspRouteGuard). This keeps the old page on screen until the new one
 * is painted, so there is no empty frame between them. It has to be in the page itself: from a stylesheet the
 * browser reads it too late.
 */
const KEEP_PAGE =
  "@view-transition{navigation:auto}@media (prefers-reduced-motion:reduce){@view-transition{navigation:none}}";

export default function RootLayout({ children }: { children: React.ReactNode }) {
  const publishableKey = getClerkPublishableKey();
  // Only the publishable key is needed: sign-ins are checked by the media worker, not by this site.
  const clerkEnabled = Boolean(publishableKey);

  // Credits sit under the sign-in state (inside ClerkRoot when Clerk is on); signed out they call nothing.
  const appTree = (
    <AuthSessionProvider clerkEnabled={clerkEnabled}>
      <CreditsProvider>
        <ArcLinkProvider>
          <SoundEffects>{children}</SoundEffects>
        </ArcLinkProvider>
      </CreditsProvider>
    </AuthSessionProvider>
  );

  return (
    <html
      lang="en"
      data-scroll-behavior="smooth"
      data-accent="coral"
      className={`${wide.variable} ${host.variable} ${app.variable}`}
      suppressHydrationWarning
    >
      <head>
        <style>{KEEP_PAGE}</style>
      </head>
      <body className="font-sans">
        <CspRouteGuard />
        {clerkEnabled ? (
          <ClerkRoot publishableKey={publishableKey!}>{appTree}</ClerkRoot>
        ) : (
          appTree
        )}
      </body>
    </html>
  );
}
