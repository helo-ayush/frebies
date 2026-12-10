const CLERK_SIGN_IN_PATH = "/sign-in";
const CLERK_SIGN_UP_PATH = "/sign-up";
const CLERK_SSO_CALLBACK_PATH = "/sso-callback";

export function isValidClerkPublishableKey(value: string | undefined | null): boolean {
  const trimmed = value?.trim() ?? "";
  return (
    trimmed.length > 16 &&
    (trimmed.startsWith("pk_test_") || trimmed.startsWith("pk_live_")) &&
    !trimmed.includes("YOUR_") &&
    !trimmed.includes("...")
  );
}

export function isValidClerkSecretKey(value: string | undefined | null): boolean {
  const trimmed = value?.trim() ?? "";
  return (
    trimmed.length > 16 &&
    (trimmed.startsWith("sk_test_") || trimmed.startsWith("sk_live_")) &&
    !trimmed.includes("YOUR_") &&
    !trimmed.includes("...")
  );
}

export function getClerkPublishableKey(): string {
  const raw = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY?.trim() ?? "";
  return isValidClerkPublishableKey(raw) ? raw : "";
}

export function hasClerkPublishableKey(): boolean {
  return getClerkPublishableKey().length > 0;
}

export function hasClerkServerConfig(): boolean {
  const secret = process.env.CLERK_SECRET_KEY?.trim() ?? "";
  return hasClerkPublishableKey() && isValidClerkSecretKey(secret);
}

/** Stands in for the site's origin where there is no window (the build). */
const BUILD_ORIGIN = "https://build.invalid";

function siteOrigin(): string {
  return typeof window === "undefined" ? BUILD_ORIGIN : window.location.origin;
}

/** Control characters (browsers drop tabs and newlines inside URLs) and backslashes (read as "/"). */
const UNSAFE_URL_CHARS = /[\u0000-\u001f\u007f\\]/;

/**
 * `raw` as a path on this site ("/x?y#z"), or `fallback`. Accepts a path with exactly one leading slash,
 * or a full URL on this site's own origin. The browser's own URL parser has the last word, so tricks
 * like "/\evil.com" or "/\t/evil.com" fall back.
 */
export function toSameOriginPath(raw: string | null | undefined, fallback = "/"): string {
  if (!raw) return fallback;
  const trimmed = raw.trim();
  if (!trimmed || UNSAFE_URL_CHARS.test(trimmed)) return fallback;
  const origin = siteOrigin();
  if (!trimmed.startsWith(`${origin}/`) && (!trimmed.startsWith("/") || trimmed.startsWith("//"))) {
    return fallback;
  }
  let url: URL;
  try {
    url = new URL(trimmed, origin);
  } catch {
    return fallback;
  }
  if (url.origin !== origin || !url.pathname.startsWith("/") || url.pathname.startsWith("//")) return fallback;
  return `${url.pathname}${url.search}${url.hash}`;
}

/**
 * Validates post-auth redirect URLs so open redirects to external domains
 * or circular redirects back into auth pages are blocked. Only a path on
 * this site is accepted (one leading slash), never a full URL.
 */
export function sanitizeRedirectUrl(
  raw: string | null | undefined,
  fallback = "/dashboard",
): string {
  if (!raw) return fallback;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return fallback;
  const path = toSameOriginPath(trimmed, "");
  if (!path) return fallback;
  const pathnameOnly = path.split(/[?#]/)[0] ?? "";
  if (
    pathnameOnly === CLERK_SIGN_IN_PATH ||
    pathnameOnly.startsWith(`${CLERK_SIGN_IN_PATH}/`) ||
    pathnameOnly === CLERK_SIGN_UP_PATH ||
    pathnameOnly.startsWith(`${CLERK_SIGN_UP_PATH}/`) ||
    pathnameOnly === CLERK_SSO_CALLBACK_PATH ||
    pathnameOnly.startsWith(`${CLERK_SSO_CALLBACK_PATH}/`)
  ) {
    return fallback;
  }
  return path;
}

/** The Clerk Frontend API host named inside the publishable key (e.g. "x.clerk.accounts.dev"), or "". */
export function clerkFrontendApiHost(): string {
  const key = getClerkPublishableKey();
  if (!key) return "";
  try {
    const decoded = atob(key.replace(/^pk_(test|live)_/, ""));
    const host = decoded.endsWith("$") ? decoded.slice(0, -1) : "";
    return /^[a-z0-9.-]+$/i.test(host) ? host.toLowerCase() : "";
  } catch {
    return "";
  }
}

/**
 * Where to go once sign-in finishes, given what Clerk's `decorateUrl` made of the sanitized redirect.
 * Clerk may route the visit through its own Frontend API first (to set the session cookie); that hop
 * and paths on this site are kept, anything else goes to `fallback`. Full URLs come back for
 * `window.location`, paths for the router.
 */
export function afterAuthDestination(decorated: string, fallback: string): string {
  const value = decorated.trim();
  if (/^https:\/\//i.test(value) && !UNSAFE_URL_CHARS.test(value)) {
    try {
      const url = new URL(value);
      const fapi = clerkFrontendApiHost();
      if (fapi && url.protocol === "https:" && url.hostname.toLowerCase() === fapi && !url.username && !url.password) {
        return url.href;
      }
    } catch {
      return fallback;
    }
  }
  return toSameOriginPath(value, fallback);
}

export const AUTH_ROUTES = {
  signIn: CLERK_SIGN_IN_PATH,
  signUp: CLERK_SIGN_UP_PATH,
  ssoCallback: CLERK_SSO_CALLBACK_PATH,
  afterAuth: "/dashboard",
} as const;

