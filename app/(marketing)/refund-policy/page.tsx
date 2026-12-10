import type { Metadata } from "next";
import Link from "next/link";
import {
  Bullets,
  Detail,
  DetailList,
  LegalPage,
  OffersTable,
  creditsNotice,
  mailto,
  tel,
  type LegalSection,
} from "@/components/legal/LegalPage";
import { DAILY_FREE_CREDITS, MONTHLY_PLANS } from "@/lib/billing/catalog";
import { pageMetadata } from "@/lib/seo/metadata";
import { contact } from "@/lib/site/business";
import { PRICES_HREF } from "@/lib/site/pages";

export const metadata: Metadata = pageMetadata({
  path: "/refund-policy",
  title: "Refunds and Cancellations",
  description:
    "Full refunds within 7 days for credit purchases with no credits used, paid back to your original payment method in 5-7 working days. No subscriptions, so nothing to cancel.",
});

const passDays = MONTHLY_PLANS[0]?.days ?? 30;

/** "email <address>" when there is one to show, else "contact us". */
function EmailUs() {
  return contact.email ? (
    <>
      email <Detail value={contact.email} href={mailto} />
    </>
  ) : (
    <>
      contact us (see the <Link href="/contact">Contact</Link> page)
    </>
  );
}

const sections: LegalSection[] = [
  {
    id: "what-you-buy",
    title: "What you can buy",
    content: (
      <>
        <p>
          frebies sells credits for its AI tools: top-up packs, whose credits never expire, and monthly passes, paid once,
          whose credits end with the pass. Prices are in Indian rupees (INR) and are the full amount you pay, including any
          taxes; there are no extra charges at checkout.
          {contact.gstin ? (
            <>
              {" "}
              Our GSTIN is <Detail value={contact.gstin} />.
            </>
          ) : null}
        </p>
        <OffersTable />
        <p>
          Every eligible account also gets {DAILY_FREE_CREDITS} free credits a day, which cost nothing. Credits usually
          arrive in your account within minutes of payment; see <Link href="/shipping-policy">Shipping and Delivery</Link>.
          What each run costs is listed on our <Link href={PRICES_HREF}>Pricing</Link> page and in our{" "}
          <Link href="/terms#credits">Terms of Service</Link>.
        </p>
      </>
    ),
  },
  {
    id: "refunds",
    title: "Refunds within 7 days",
    content: (
      <>
        <p>
          You can get a full refund of a purchase within 7 days of paying, as long as none of its credits have been used.
          Purchases of the same kind share one balance, so we check this by balance: a purchase counts as unused while your
          top-up balance (for a top-up pack) or your pass balance (for a monthly pass) still holds every credit that
          purchase added. Your daily free credits are always spent first, so runs paid with them don&apos;t affect a refund.
        </p>
        <p>
          To ask for one, <EmailUs /> from the email address on your frebies account, with the Razorpay payment id if you
          have it (it starts with &quot;pay_&quot;). If you don&apos;t, tell us the date and the amount, and we will find
          the payment.
        </p>
      </>
    ),
  },
  {
    id: "how-refunds-are-paid",
    title: "How refunds are paid",
    content: (
      <p>
        Approved refunds go back to the original payment method through Razorpay, within 5-7 working days. When the refund is
        made, the credits from that purchase are removed from your account.
      </p>
    ),
  },
  {
    id: "not-refundable",
    title: "What can't be refunded",
    content: (
      <>
        <Bullets
          items={[
            <>Daily free credits.</>,
            <>The credits of a monthly pass that has ended.</>,
            <>Purchases made more than 7 days ago.</>,
            <>Purchases whose credits have been used, even in part, by the balance test above.</>,
          ]}
        />
        <p>
          A run that went wrong is different: see <a href="#failed-runs">Failed, stopped and broken runs</a>.
        </p>
      </>
    ),
  },
  {
    id: "failed-runs",
    title: "Failed, stopped and broken runs",
    content: (
      <>
        <p>
          If an AI run fails, the credits set aside for it come back to your account automatically; you don&apos;t need to
          ask. Free daily credits come back only on the same India day, and pass credits only while the pass lasts. A dub
          into several languages is settled language by language, so a language that fails gives back only its own
          credits.
        </p>
        <p>
          If you stop or delete a run once its work has begun, it is charged in full and its credits are not returned: an
          image or audio file already sent to the GPU, speech that is being voiced, a dub that has left the queue, or
          changed lines of a dub being voiced again. A run stopped before its work begins gives all its credits back. A
          transcription, a dub&apos;s script step or a translation that is cut off (you stop it, close the page or lose the
          connection) gives its credits back by itself. Credits that come back show in your credit history as
          &quot;Credits back&quot;.
        </p>
        <p>
          If a run finished but its result is broken, or clearly not what the tool says it does, tell us within 7 days and
          we will run it again or return its credits. If you think a run charged you wrongly, <EmailUs /> with the tool and
          the time of the run, and we will check the record.
        </p>
        <p>Nothing in this policy limits your rights under the Consumer Protection Act, 2019.</p>
      </>
    ),
  },
  {
    id: "cancellations",
    title: "Cancellations",
    content: (
      <p>
        frebies has no subscriptions and no autopay, so there is nothing to cancel. A monthly pass is paid once and simply
        ends after {passDays} days; you buy another only if you want one. A purchase can&apos;t be cancelled once it is paid,
        but the 7-day refund above still applies.
      </p>
    ),
  },
  {
    id: "wrong-charges",
    title: "Charged twice, or charged without credits",
    content: (
      <p>
        If a payment went through but no credits arrived, or you paid twice for the same order, <EmailUs /> with the payment
        id. A second payment, or a payment of the wrong amount, never adds credits; we refund it in full.
      </p>
    ),
  },
  {
    id: "disputes",
    title: "Disputes and chargebacks",
    content: (
      <p>
        Please contact us before you go to your bank. A payment dispute or chargeback freezes the account until it is
        resolved: no AI runs and no purchases. The free tools, which need no account, and your rights over your personal data
        are not affected. If the dispute is resolved in your favour, the account is unfrozen. If not, the credits from that
        payment are removed, and within 7 days of the dispute closing we review the account and either unfreeze it or tell
        you why not. Credits from your other purchases stay yours and can still be refunded under the rules above.
      </p>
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
          All the ways to reach us are on the <Link href="/contact">Contact</Link> page. See also our{" "}
          <Link href="/terms">Terms of Service</Link>.
        </p>
      </>
    ),
  },
];

export default function RefundPolicyPage() {
  return (
    <LegalPage
      label="Legal"
      title="Refunds and Cancellations"
      path="/refund-policy"
      intro={
        <p>
          A purchase made in the last 7 days can be refunded in full if none of its credits have been used. Failed runs give
          their credits back on their own. Nothing renews by itself, so there is nothing to cancel.
        </p>
      }
      notice={creditsNotice}
      sections={sections}
    />
  );
}
