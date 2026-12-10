/**
 * Who runs frebies and how to reach them: the one place for these details. /contact, /about, the policy
 * pages and the site footer read them from here.
 *
 * The owner fills in the empty strings. While a value is empty, production builds leave its line out and
 * development builds (NODE_ENV !== "production") show a placeholder such as "[contact email]", so a missing
 * detail is easy to spot before release.
 *
 * Razorpay's website check and India's rules (Consumer Protection (E-Commerce) Rules 2020, rule 4; IT Rules
 * 2011, rule 5(9); IT Rules 2021, rule 3(2); DPDP Act 2023, s. 8(9)) expect a legal name, a full address, an
 * email, a phone number and a grievance officer to be shown. Every production build prints the ones still
 * missing, and it stops with an error if PAYMENTS_LIVE is true while any of them is missing.
 */

export type GrievanceOfficer = {
  /** Full name of the Grievance Officer. Can be the owner. */
  name: string;
  /** Their role, for example "Founder and Grievance Officer". */
  designation: string;
  /** Email for complaints, content reports and privacy requests, for example "grievance@frebies.in". Can be the support email. */
  email: string;
  /** Phone number with country code, for example "+91 98765 43210". */
  phone: string;
};

export type Business = {
  /** Legal name of whoever runs frebies, exactly as on the PAN or registration used for Razorpay KYC: the owner's full name (sole proprietor) or the registered company name. */
  legalName: string;
  /** Support email for questions, refunds and missing credits, for example "support@frebies.in". */
  email: string;
  /** Support phone number with country code, for example "+91 98765 43210". */
  phone: string;
  /** When email and phone are answered, for example "Monday to Friday, 10:00 to 18:00 IST". */
  hours: string;
  /** Street address of the place of business: building, street, area. Not a PO box. */
  street: string;
  /** City, for example "Pune". Also names the courts in the Terms of Service. */
  city: string;
  /** State, for example "Maharashtra". */
  state: string;
  /** PIN code, for example "411001". */
  pinCode: string;
  /** GSTIN, only if frebies is registered for GST, for example "27ABCDE1234F1Z5". Leave empty if it is not. */
  gstin: string;
  grievanceOfficer: GrievanceOfficer;
};

export const BUSINESS: Business = {
  legalName: "Ayush Kumar",
  email: "aditya836867@gmail.com",
  phone: "+91 83686 73207",
  hours: "",
  street: "Old Tejab Mill, Bholanath Nagar, Shahdara",
  city: "Delhi",
  state: "Delhi",
  pinCode: "110032",
  gstin: "",
  grievanceOfficer: {
    name: "Ayush Kumar",
    designation: "Owner and Grievance Officer",
    email: "aditya836867@gmail.com",
    phone: "+91 83686 73207",
  },
};

/**
 * Whether credits are switched on: the credit ledger (ledger/) is deployed and the HF worker reserves,
 * captures and releases credits through it, so the daily free credits and run prices apply.
 *
 * While false, the AI tools are free for signed-in accounts within daily limits; the Terms, Refunds,
 * Shipping and About pages say so at the top, the privacy policy describes the credit records as coming,
 * and the site's sign-up lines say the AI tools are free while credits are set up. Set it to true in the
 * release that makes the worker charge credits.
 */
export const CREDITS_LIVE: boolean = false;

/**
 * Whether anyone can buy credits (PAYMENTS_MODE "live" in ledger/wrangler.jsonc). Only true together with
 * CREDITS_LIVE. While false, the policy pages say that payments are not open yet. When true, the production
 * build refuses to finish while any detail above is still missing.
 */
export const PAYMENTS_LIVE: boolean = false;

/**
 * How fast we answer. These are promises printed on the policy pages, so change them here, not in the pages.
 * The grievance times follow the strictest Indian rule that may apply: the IT Rules 2021, rule 3(2), as
 * amended by the IT Amendment Rules 2026 (in force 20 February 2026): acknowledge in 24 hours, resolve in
 * 7 days, act on a complaint about unlawful content in 36 hours, and on intimate images or impersonation of
 * the person complaining (including morphed images) in 2 hours. They also meet the E-Commerce Rules
 * (48 hours, one month) and the DPDP Rules (90 days at most).
 */
export const RESPONSE_TIMES = {
  /** Ordinary support email, in working days. */
  supportWorkingDays: 2,
  /** Complaints and privacy requests: acknowledged within this many hours... */
  grievanceAckHours: 24,
  /** ...and resolved within this many days. Account deletion requests too. */
  grievanceResolveDays: 7,
  /** Reports of unlawful content made with frebies: acted on within this many hours. */
  unlawfulContentHours: 36,
  /** Reports of intimate or sexual images of a person, or of content impersonating them: acted on within this many hours. */
  intimateContentHours: 2,
} as const;

/** The date printed as "Last updated" on the policy pages (YYYY-MM-DD). */
export const POLICY_UPDATED = "2026-12-10";

// ---------------------------------------------------------------------------------------------------------
// Reading the values
// ---------------------------------------------------------------------------------------------------------

const SHOW_PLACEHOLDERS = process.env.NODE_ENV !== "production";

/** A detail ready to print. `placeholder` is true for the "[label]" text shown in development. */
export type Shown = { text: string; placeholder: boolean };

/** The value; or, when it is empty, a "[label]" placeholder in development and null (leave it out) in production. */
export function show(value: string, label: string): Shown | null {
  const text = value.trim();
  if (text) return { text, placeholder: false };
  return SHOW_PLACEHOLDERS ? { text: `[${label}]`, placeholder: true } : null;
}

/** Several parts joined with ", ": the filled ones, plus placeholders for empty ones in development. */
function joined(parts: [value: string, label: string][]): Shown | null {
  const shown = parts.map(([value, label]) => show(value, label)).filter((part): part is Shown => part !== null);
  if (shown.length === 0) return null;
  return { text: shown.map((part) => part.text).join(", "), placeholder: shown.every((part) => part.placeholder) };
}

/** The city, left out where it would only repeat the state ("Delhi, Delhi"). */
const cityPart: [value: string, label: string][] =
  BUSINESS.city.trim() && BUSINESS.city.trim().toLowerCase() === BUSINESS.state.trim().toLowerCase()
    ? []
    : [[BUSINESS.city, "city"]];

/** Every business detail as it should be printed (null = leave the line out). */
export const contact = {
  legalName: show(BUSINESS.legalName, "legal name"),
  email: show(BUSINESS.email, "contact email"),
  phone: show(BUSINESS.phone, "phone number"),
  hours: show(BUSINESS.hours, "support hours"),
  address: joined([
    [BUSINESS.street, "street address"],
    ...cityPart,
    [[BUSINESS.state.trim(), BUSINESS.pinCode.trim()].filter(Boolean).join(" "), "state and PIN code"],
    ["India", "country"],
  ]),
  /** "City, State" (or just the state when they are the same) for short mentions such as the About page. */
  place: joined([...cityPart, [BUSINESS.state, "state"]]),
  city: show(BUSINESS.city, "city"),
  gstin: BUSINESS.gstin.trim() ? { text: BUSINESS.gstin.trim(), placeholder: false } : null,
  grievance: {
    name: show(BUSINESS.grievanceOfficer.name, "grievance officer name"),
    designation: show(BUSINESS.grievanceOfficer.designation, "grievance officer designation"),
    email: show(BUSINESS.grievanceOfficer.email, "grievance email"),
    phone: show(BUSINESS.grievanceOfficer.phone, "grievance phone"),
  },
} as const;

/** The email for complaints and privacy requests: the grievance email, or the support email when only that is set. */
export const grievanceEmail: Shown | null = (() => {
  const own = contact.grievance.email;
  if (own && !own.placeholder) return own;
  if (contact.email && !contact.email.placeholder) return contact.email;
  return own;
})();

/** The details the rules above expect on the site, by their field names here, that are still empty. */
export function missingBusinessDetails(): string[] {
  const missing: string[] = [];
  const need = (value: string, field: string) => {
    if (!value.trim()) missing.push(field);
  };
  need(BUSINESS.legalName, "legalName");
  need(BUSINESS.email, "email");
  need(BUSINESS.phone, "phone");
  need(BUSINESS.street, "street");
  need(BUSINESS.city, "city");
  need(BUSINESS.state, "state");
  need(BUSINESS.pinCode, "pinCode");
  need(BUSINESS.grievanceOfficer.name, "grievanceOfficer.name");
  need(BUSINESS.grievanceOfficer.designation, "grievanceOfficer.designation");
  if (!BUSINESS.grievanceOfficer.email.trim() && !BUSINESS.email.trim()) missing.push("grievanceOfficer.email");
  return missing;
}

let reported = false;

/**
 * Called while the policy pages are built. In a production build it prints the missing details once, and
 * throws (failing the build) when PAYMENTS_LIVE is true, so payments can't open without a way to reach us.
 */
export function checkBusinessDetails(): void {
  if (typeof window !== "undefined" || process.env.NODE_ENV !== "production") return;
  if (PAYMENTS_LIVE && !CREDITS_LIVE) throw new Error("lib/site/business.ts: PAYMENTS_LIVE needs CREDITS_LIVE.");
  const missing = missingBusinessDetails();
  if (missing.length === 0) return;
  const message = `lib/site/business.ts: still empty: ${missing.join(", ")}.`;
  if (PAYMENTS_LIVE) {
    throw new Error(`${message} Fill them in before switching PAYMENTS_LIVE on: payments need a legal name, an address and a way to reach us.`);
  }
  if (reported) return;
  reported = true;
  console.warn(`${message} The policy pages leave these lines out until they are filled in.`);
}
