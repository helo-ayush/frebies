import type { Metadata } from "next";
import Link from "next/link";
import { Bullets, Detail, DetailList, LegalPage, mailto, tel, type LegalSection } from "@/components/legal/LegalPage";
import { pageMetadata } from "@/lib/seo/metadata";
import { RESPONSE_TIMES, contact, grievanceEmail } from "@/lib/site/business";
import { PRICES_HREF } from "@/lib/site/pages";

export const metadata: Metadata = pageMetadata({
  path: "/contact",
  title: "Contact Us",
  description: `Contact frebies about a tool, a payment, missing credits or your personal data, report content, and reach our Grievance Officer. We reply within ${RESPONSE_TIMES.supportWorkingDays} working days.`,
});

const { supportWorkingDays, grievanceAckHours, grievanceResolveDays, unlawfulContentHours, intimateContentHours } =
  RESPONSE_TIMES;
/** Whether the page has a way to reach us to print (always true in development, where placeholders show). */
const reachable = Boolean(contact.email || contact.phone);
const grievanceReachable = Boolean(grievanceEmail || contact.grievance.phone);

const sections: LegalSection[] = [
  {
    id: "reach-us",
    title: "How to reach us",
    content: (
      <>
        <DetailList
          rows={[
            { label: "Run by", value: contact.legalName },
            { label: "Email", value: contact.email, href: mailto },
            { label: "Phone", value: contact.phone, href: tel },
            { label: "Hours", value: contact.hours },
            { label: "Address", value: contact.address },
          ]}
        />
        {reachable ? (
          <p>We reply to every email within {supportWorkingDays} working days.</p>
        ) : (
          <p>Our email address and phone number will be listed here.</p>
        )}
      </>
    ),
  },
  {
    id: "grievance-officer",
    title: "Grievance Officer",
    content: (
      <>
        <p>
          Our Grievance Officer handles complaints, reports about content, and questions or requests about your personal
          data (see our <Link href="/privacy">Privacy Policy</Link>).
        </p>
        <DetailList
          rows={[
            { label: "Name", value: contact.grievance.name },
            { label: "Designation", value: contact.grievance.designation },
            { label: "Email", value: grievanceEmail, href: mailto },
            { label: "Phone", value: contact.grievance.phone, href: tel },
          ]}
        />
        {grievanceReachable ? (
          <p>
            We acknowledge a complaint within {grievanceAckHours} hours and resolve it within {grievanceResolveDays} days.
          </p>
        ) : (
          <p>Their name and contact details will be listed here.</p>
        )}
      </>
    ),
  },
  {
    id: "report",
    title: "Report content",
    content: (
      <>
        <p>
          Anyone can report content made with frebies that breaks our <Link href="/terms#fair-use">Terms of Service</Link>,
          including people who don&apos;t use frebies: for example, a copy of your voice made without your consent. Write to
          our Grievance Officer
          {grievanceEmail ? (
            <>
              {" "}
              at <Detail value={grievanceEmail} href={mailto} />
            </>
          ) : null}{" "}
          and say what the content is, where you saw it, and how we can reach you.
        </p>
        {grievanceReachable ? (
          <p>
            If the content shows you nude or in a sexual act, or impersonates you (including a copy of your voice or a
            morphed image), we act within {intimateContentHours} hours of your report. We act on other unlawful content
            within {unlawfulContentHours} hours. Acting means we delete any copy we still hold and can suspend the account
            that made it.
          </p>
        ) : null}
      </>
    ),
  },
  {
    id: "what-to-include",
    title: "What to include",
    content: (
      <Bullets
        items={[
          <>The email address of your frebies account, if you have one.</>,
          <>
            For a payment, refund or missing credits: the Razorpay payment id, which starts with &quot;pay_&quot;, or the
            date and amount.
          </>,
          <>For a problem with a tool: the tool&apos;s name, roughly when it happened, and what you saw.</>,
          <>Never send passwords, one-time codes or card numbers. We will never ask for them.</>,
        ]}
      />
    ),
  },
  {
    id: "policies",
    title: "Policies",
    content: (
      <p>
        Most answers are in our <Link href="/terms">Terms of Service</Link>, <Link href="/privacy">Privacy Policy</Link>,{" "}
        <Link href="/refund-policy">Refunds and Cancellations</Link> and{" "}
        <Link href="/shipping-policy">Shipping and Delivery</Link> pages. Credit packs and passes, with their prices, are
        on our <Link href={PRICES_HREF}>Pricing</Link> page.
      </p>
    ),
  },
];

export default function ContactPage() {
  return (
    <LegalPage
      label="Company"
      title="Contact us"
      path="/contact"
      intro={<p>Questions about a tool, a payment, missing credits or your data? Write to us.</p>}
      sections={sections}
    />
  );
}
