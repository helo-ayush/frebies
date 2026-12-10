/**
 * The company and policy pages, in the order the footer lists them. The sitemap reads this too.
 */
export const COMPANY_PAGES = [
  { path: "/about", label: "About" },
  { path: "/pricing", label: "Pricing" },
  { path: "/contact", label: "Contact" },
  { path: "/terms", label: "Terms of Service" },
  { path: "/privacy", label: "Privacy Policy" },
  { path: "/refund-policy", label: "Refunds and Cancellations" },
  { path: "/shipping-policy", label: "Shipping and Delivery" },
] as const;

export type CompanyPath = (typeof COMPANY_PAGES)[number]["path"];

/** Where the credit packs and passes are listed with their prices in rupees. */
export const PRICES_HREF = "/pricing";
