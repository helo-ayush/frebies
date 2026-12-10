/** Email normalisation, the disposable-domain list and client-IP keys used by daily-credit eligibility. */

/**
 * A small built-in list of throwaway-inbox and forwarding-alias domains (and their subdomains): each one hands out
 * unlimited addresses to one person. Clerk can also block these at sign-up; this list is the ledger's own guard
 * for the free daily credits only.
 */
const DISPOSABLE_DOMAINS: ReadonlySet<string> = new Set([
  // Alias and relay services (DuckDuckGo, Firefox Relay, SimpleLogin, Proton Pass, addy.io, Sign in with Apple).
  "8alias.com",
  "8shield.net",
  "addy.io",
  "aleeas.com",
  "anonaddy.com",
  "duck.com",
  "mozmail.com",
  "passinbox.com",
  "passmail.com",
  "passmail.net",
  "privaterelay.appleid.com",
  "relay.firefox.com",
  "silomails.com",
  "simplelogin.co",
  "simplelogin.com",
  "simplelogin.fr",
  "slmail.me",
  // Throwaway inboxes.
  "10minutemail.com",
  "10minutemail.net",
  "20minutemail.com",
  "33mail.com",
  "anonaddy.me",
  "burnermail.io",
  "byom.de",
  "discard.email",
  "dispostable.com",
  "dropmail.me",
  "emailondeck.com",
  "fakeinbox.com",
  "fakemail.net",
  "getairmail.com",
  "getnada.com",
  "grr.la",
  "guerrillamail.biz",
  "guerrillamail.com",
  "guerrillamail.de",
  "guerrillamail.info",
  "guerrillamail.net",
  "guerrillamail.org",
  "guerrillamailblock.com",
  "harakirimail.com",
  "inboxbear.com",
  "jetable.org",
  "mail.tm",
  "mail-temp.com",
  "maildrop.cc",
  "mailcatch.com",
  "mailinator.com",
  "mailinator.net",
  "mailnesia.com",
  "mailpoof.com",
  "mintemail.com",
  "moakt.com",
  "mohmal.com",
  "mytemp.email",
  "nada.email",
  "sharklasers.com",
  "spam4.me",
  "spamgourmet.com",
  "temp-mail.io",
  "temp-mail.org",
  "tempail.com",
  "tempmail.com",
  "tempmail.dev",
  "tempmail.net",
  "tempmailo.com",
  "tempr.email",
  "throwawaymail.com",
  "tmpmail.org",
  "trashmail.com",
  "trashmail.de",
  "trashmail.net",
  "yopmail.com",
  "yopmail.fr",
  "yopmail.net",
]);

export function isDisposableDomain(domain: string): boolean {
  const d = domain.toLowerCase().replace(/\.+$/, "");
  if (DISPOSABLE_DOMAINS.has(d)) return true;
  const labels = d.split(".");
  for (let i = 1; i < labels.length - 1; i++) {
    if (DISPOSABLE_DOMAINS.has(labels.slice(i).join("."))) return true;
  }
  return false;
}

export interface NormalisedEmail {
  /**
   * lower-case, +tag removed; Gmail: dots removed, googlemail.com folded in; Proton: dots, dashes and underscores
   * removed, every Proton domain folded into proton.me; iCloud: me.com and mac.com folded into icloud.com;
   * Yahoo: the "-keyword" of disposable addresses removed.
   */
  address: string;
  domain: string;
}

const PROTON_DOMAINS: ReadonlySet<string> = new Set(["proton.me", "protonmail.com", "protonmail.ch", "pm.me"]);
const ICLOUD_DOMAINS: ReadonlySet<string> = new Set(["icloud.com", "me.com", "mac.com"]);
const YAHOO_RE = /^(yahoo\.[a-z.]+|ymail\.com|rocketmail\.com)$/;

export function normaliseEmail(raw: string): NormalisedEmail | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim().toLowerCase();
  if (s.length > 254) return null;
  const at = s.lastIndexOf("@");
  if (at <= 0 || at === s.length - 1) return null;
  let local = s.slice(0, at);
  let domain = s.slice(at + 1).replace(/\.+$/, "");
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain)) return null;
  const plus = local.indexOf("+");
  if (plus >= 0) local = local.slice(0, plus);
  if (domain === "googlemail.com") domain = "gmail.com";
  if (domain === "gmail.com") local = local.replace(/\./g, "");
  if (PROTON_DOMAINS.has(domain)) {
    domain = "proton.me";
    local = local.replace(/[._-]/g, "");
  }
  if (ICLOUD_DOMAINS.has(domain)) domain = "icloud.com";
  if (YAHOO_RE.test(domain)) local = local.split("-")[0] ?? "";
  if (!local || /\s/.test(local)) return null;
  return { address: `${local}@${domain}`, domain };
}

/** Clerk's test-mode addresses ("name+clerk_test@..."): in test mode they verify with a fixed code. */
export function isClerkTestEmail(raw: string): boolean {
  const s = String(raw).trim().toLowerCase();
  const at = s.lastIndexOf("@");
  return (at > 0 ? s.slice(0, at) : s).includes("+clerk_test");
}

/**
 * Webmail providers with many unrelated users: no per-domain cap for them (their own sign-up checks apply).
 * Every other domain shares a small daily cap, because a domain owner can mint unlimited addresses.
 */
const MAJOR_WEBMAIL: ReadonlySet<string> = new Set([
  "aol.com",
  "gmail.com",
  "gmx.com",
  "gmx.de",
  "gmx.net",
  "hotmail.co.uk",
  "hotmail.com",
  "icloud.com",
  "live.com",
  "mail.com",
  "mail.ru",
  "msn.com",
  "outlook.com",
  "outlook.in",
  "proton.me",
  "rediffmail.com",
  "rocketmail.com",
  "web.de",
  "yahoo.co.in",
  "yahoo.co.uk",
  "yahoo.com",
  "yahoo.in",
  "yandex.com",
  "yandex.ru",
  "ymail.com",
  "zoho.com",
  "zohomail.in",
]);

/** Second-level public suffixes, so "a.co.in" and "b.co.in" are not taken for one domain. */
const TWO_LEVEL_SUFFIXES: ReadonlySet<string> = new Set([
  "ac.in", "co.in", "edu.in", "firm.in", "gen.in", "gov.in", "ind.in", "net.in", "org.in", "res.in",
  "ac.uk", "co.uk", "org.uk", "com.au", "net.au", "org.au", "co.nz", "co.jp", "co.za", "com.br", "com.cn",
  "com.mx", "com.my", "com.sg", "com.tr", "co.id", "com.ph", "com.pk", "com.bd", "com.np", "com.lk",
]);

/** The registrable domain the per-domain cap counts (subdomains count as their parent), or null when exempt. */
export function domainCapKey(domain: string): string | null {
  const labels = domain.toLowerCase().replace(/\.+$/, "").split(".");
  const take = labels.length >= 3 && TWO_LEVEL_SUFFIXES.has(labels.slice(-2).join(".")) ? 3 : 2;
  const base = labels.slice(-take).join(".");
  return MAJOR_WEBMAIL.has(base) ? null : base;
}

type ParsedIp = { v4: string } | { v6: string[] };

function parseIp(ip: string | null | undefined): ParsedIp | null {
  const raw = (ip ?? "").trim().toLowerCase();
  if (!raw) return null;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(raw)) return { v4: raw };
  if (!raw.includes(":")) return null;
  let addr = raw.split("%")[0] ?? "";
  const mapped = addr.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (mapped) return { v4: mapped[1]! };
  const v4tail = addr.match(/^(.*:)(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4tail) {
    const [, head, a, b, c, d] = v4tail;
    const hi = ((Number(a) << 8) | Number(b)).toString(16);
    const lo = ((Number(c) << 8) | Number(d)).toString(16);
    addr = `${head}${hi}:${lo}`;
  }
  const halves = addr.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (fill < 0) return null;
  const groups = [...head, ...new Array<string>(fill).fill("0"), ...tail];
  if (groups.length !== 8 || !groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;
  return { v6: groups.map((g) => g.padStart(4, "0")) };
}

export interface IpKeys {
  /** The subscriber: an IPv4 address or an IPv6 /64. "unknown" when there is no usable address. */
  host: string;
  /** Its network: IPv4 /24 or IPv6 /56. */
  net: string;
  /** IPv6 /48 (one site's allocation); null for IPv4. */
  wide: string | null;
  v6: boolean;
}

/**
 * Keys for per-client limits at three sizes. One IPv6 subscriber usually owns a whole /64 and often a /56 or
 * /48, so limits on the /64 alone are easy to walk around. IPv4-mapped IPv6 addresses count as IPv4.
 */
export function ipKeys(ip: string | null | undefined): IpKeys {
  const p = parseIp(ip);
  if (!p) return { host: "unknown", net: "unknown", wide: null, v6: false };
  if ("v4" in p) return { host: p.v4, net: `${p.v4.split(".").slice(0, 3).join(".")}.0/24`, wide: null, v6: false };
  const g = p.v6;
  const top = g.slice(0, 3).join(":");
  return { host: `${g.slice(0, 4).join(":")}::/64`, net: `${top}:${g[3]!.slice(0, 2)}00::/56`, wide: `${top}::/48`, v6: true };
}

/** The key for per-IP limits: the IPv4 address, or the /64 prefix of an IPv6 address. */
export function ipKey(ip: string | null | undefined): string {
  return ipKeys(ip).host;
}
