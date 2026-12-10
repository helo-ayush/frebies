import type { Metadata } from "next";
import Link from "next/link";
import {
  Bullets,
  Detail,
  DetailList,
  LegalPage,
  creditsNotice,
  mailto,
  tel,
  type LegalSection,
} from "@/components/legal/LegalPage";
import { DAILY_FREE_CREDITS } from "@/lib/billing/catalog";
import { pageMetadata } from "@/lib/seo/metadata";
import { contact } from "@/lib/site/business";
import { DEFAULT_GENERATION_TTL_HOURS } from "@/lib/storage/retention";

export const metadata: Metadata = pageMetadata({
  path: "/shipping-policy",
  title: "Shipping and Delivery",
  description:
    "frebies sells digital credits, so nothing is shipped. Credits arrive in your account right after payment, usually within minutes. What to do if they don't.",
});

const sections: LegalSection[] = [
  {
    id: "nothing-shipped",
    title: "Nothing physical is shipped",
    content: (
      <p>
        frebies sells digital credits for its online AI tools. There is no physical product, no shipping and no shipping
        charge. Everything is delivered to your frebies account.
      </p>
    ),
  },
  {
    id: "delivery",
    title: "When credits arrive",
    content: (
      <>
        <p>
          Credits are added to the account you were signed in to as soon as Razorpay confirms the payment, usually within a
          few minutes. The page you paid on shows your new balance once the payment is confirmed; if the confirmation comes
          later, you see it the next time you open your account page.
        </p>
        <p>
          Now and then a confirmation from Razorpay arrives late. We keep checking with Razorpay for up to 48 hours and add the
          credits as soon as the payment is confirmed.
        </p>
        <p>
          The {DAILY_FREE_CREDITS} free daily credits are ready on your first visit each day after 00:00 India time (IST).
        </p>
      </>
    ),
  },
  {
    id: "results",
    title: "Getting your results",
    content: (
      <p>
        An AI tool&apos;s result appears on the tool&apos;s page as soon as the run finishes, and you can download it for up
        to {DEFAULT_GENERATION_TTL_HOURS} hours. The free tools make the file in your browser, ready to save straight away.
      </p>
    ),
  },
  {
    id: "missing-credits",
    title: "If your credits don't arrive",
    content: (
      <Bullets
        items={[
          <>Reload the page, and check that you are signed in to the account you paid from.</>,
          <>Give it 15 minutes: some payments take a little longer to confirm.</>,
          <>
            Still missing?{" "}
            {contact.email ? (
              <>
                Email <Detail value={contact.email} href={mailto} />
              </>
            ) : (
              <>
                <Link href="/contact">Contact us</Link>
              </>
            )}{" "}
            with the Razorpay payment id if you have it (it starts with &quot;pay_&quot;), or the date and amount, and the
            email address of your frebies account. We add the credits, or refund the payment in full if we can&apos;t.
          </>,
        ]}
      />
    ),
  },
  {
    id: "contact",
    title: "Contact",
    content: (
      <>
        <DetailList
          rows={[
            { label: "Email", value: contact.email, href: mailto },
            { label: "Phone", value: contact.phone, href: tel },
            { label: "Hours", value: contact.hours },
          ]}
        />
        <p>
          All the ways to reach us are on the <Link href="/contact">Contact</Link> page. Refunds are covered in{" "}
          <Link href="/refund-policy">Refunds and Cancellations</Link>.
        </p>
      </>
    ),
  },
];

export default function ShippingPolicyPage() {
  return (
    <LegalPage
      label="Legal"
      title="Shipping and Delivery"
      path="/shipping-policy"
      intro={<p>frebies sells digital credits, so nothing is shipped. Credits usually reach your account within minutes of payment.</p>}
      notice={creditsNotice}
      sections={sections}
    />
  );
}
