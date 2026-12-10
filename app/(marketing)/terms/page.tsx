import type { Metadata } from "next";
import Link from "next/link";
import {
  AI_TOOL,
  Bullets,
  Detail,
  LegalPage,
  PriceTable,
  andList,
  creditsNotice,
  mailto,
  type LegalSection,
} from "@/components/legal/LegalPage";
import { DAILY_FREE_CREDITS, MONTHLY_PLANS } from "@/lib/billing/catalog";
import { FAIR_USE_LINES, FAIR_USE_RUNS_PER_DAY } from "@/lib/billing/fair-use";
import { liveTools } from "@/lib/registry/tools";
import { pageMetadata } from "@/lib/seo/metadata";
import { CREDITS_LIVE, PAYMENTS_LIVE, contact } from "@/lib/site/business";
import { PRICES_HREF } from "@/lib/site/pages";
import { DEFAULT_GENERATION_TTL_HOURS } from "@/lib/storage/retention";

export const metadata: Metadata = pageMetadata({
  path: "/terms",
  title: "Terms of Service",
  description:
    "The terms for using frebies: free tools that run in your browser, AI tools paid with credits, daily free credits, refunds, voice cloning, AI labels and daily limits.",
});

const freeTools = liveTools.filter((tool) => tool.tier === "free");
const aiTools = liveTools.filter((tool) => tool.tier === "credits");
const passDays = MONTHLY_PLANS[0]?.days ?? 30;
/** The floor of the liability cap, so it is never zero for someone who paid nothing. */
const LIABILITY_FLOOR = "₹1,000";

const sections: LegalSection[] = [
  {
    id: "agreement",
    title: "These terms",
    content: (
      <>
        <p>
          These terms are an agreement between you and{" "}
          {contact.legalName ? (
            <>
              <Detail value={contact.legalName} />
              {contact.place ? (
                <>
                  {" "}
                  of <Detail value={contact.place} />, India,
                </>
              ) : null}{" "}
              who runs frebies.in (&quot;we&quot; or &quot;us&quot;).
            </>
          ) : (
            <>the person who runs frebies.in from India (&quot;we&quot; or &quot;us&quot;).</>
          )}{" "}
          &quot;You&quot; means the person using the site.
        </p>
        <p>
          You accept these terms when you create an account. If you use frebies without an account, using it means you
          accept them. If you don&apos;t agree, please don&apos;t use frebies.
        </p>
      </>
    ),
  },
  {
    id: "free-tools",
    title: "The free tools",
    content: (
      <p>
        {freeTools.length} tools are free: {andList(freeTools.map((tool) => tool.name))}. They run in your browser, so the
        files you open stay on your device and are not uploaded to us. They need no account.
      </p>
    ),
  },
  {
    id: "ai-tools",
    title: "AI tools and your account",
    content: (
      <>
        <p>
          The AI tools ({andList(aiTools.map((tool) => tool.name))}) run on our server and on the providers named in our{" "}
          <Link href="/privacy">Privacy Policy</Link>. They need a free frebies account.{" "}
          {CREDITS_LIVE
            ? "Each run costs credits."
            : "Each run will cost credits once we switch credits on; until then they are free within daily limits."}{" "}
          Accounts and sign-in are handled by Clerk.
        </p>
        <p>
          Give true details when you sign up, keep your sign-in to yourself, and tell us if you think someone else is using
          your account. You are responsible for what is done with it. One person gets one account: accounts made to get
          around the daily limits or to collect extra free credits may be closed.
        </p>
        <p>
          You can ask us to delete your account at any time, as our Privacy Policy explains. Credits left in it are lost
          when it is deleted, so ask for any refund you are due first.
        </p>
      </>
    ),
  },
  {
    id: "age",
    title: "Age",
    content: (
      <p>
        You must be at least 13 years old to use frebies. Only adults (18 or older) can buy credits: if you are under 18, a
        parent or guardian must accept these terms and make any purchase for you. If you are under 18, ask a parent or
        guardian before you create an account.
      </p>
    ),
  },
  {
    id: "credits",
    title: "Credits",
    content: (
      <>
        {!CREDITS_LIVE ? (
          <p>These rules apply once we switch credits on (see the note at the top of this page).</p>
        ) : !PAYMENTS_LIVE ? (
          <p>Payments are not open yet, so the rules about buying credits apply once they open.</p>
        ) : null}
        <Bullets
          items={[
            <>
              Each AI run costs credits. The tool shows an estimated price before you run it; the final price is worked out
              on our server from your file, using the table below. Credit packs and passes, with their prices in rupees,
              are listed on our <Link href={PRICES_HREF}>Pricing</Link> page.
            </>,
            <>
              Every eligible signed-in account gets {DAILY_FREE_CREDITS} free credits a day. They reset at 00:00 India time
              (IST), and unused ones don&apos;t carry over. To be eligible, an account needs a verified email address that is
              not a disposable or email-relay address and is not used by another frebies account. We also limit how many new
              accounts get free credits each day: per network, per email domain and overall. Accounts that are not eligible
              can still buy credits.
            </>,
            <>Top-up packs are paid once, and their credits never expire.</>,
            <>
              Monthly passes are paid once and last {passDays} days. They don&apos;t renew by themselves: there is no autopay.
              Their credits end when the pass ends. If you buy a pass while another is running, the credits are added together
              and all of them end {passDays} days after the newer purchase.
            </>,
            <>Credits are used in this order: today&apos;s free credits first, then pass credits, then top-up credits.</>,
            <>
              When you start a run, its price is set aside from your credits. If the run fails, the credits set aside come
              back automatically. Free daily credits come back only on the same India day, and pass credits only while the
              pass lasts. A dub into several languages sets aside and settles each language on its own, so a language that
              fails gives back only its own credits.
            </>,
            <>
              If you stop or delete a run once its work has begun, it is charged in full: an image or audio file already
              sent to the GPU, speech that is being voiced, a dub that has left the queue, or changed lines of a dub being
              voiced again. A run stopped before its work begins gives all its credits back. A transcription, a dub&apos;s
              script step or a translation that is cut off (you stop it, close the page or lose the connection) gives its
              credits back by itself.
            </>,
            <>Credits have no cash value. They can&apos;t be exchanged for money, sold, or moved to another account.</>,
            <>
              Prices are in Indian rupees (INR) and are the full amount you pay, including any taxes; there are no extra
              charges at checkout. Payments are handled by Razorpay. We may change prices, packs and the table below for
              future purchases and runs; credits you already have stay in your account.
            </>,
          ]}
        />
        <p>
          <strong>What each run costs</strong>
        </p>
        <PriceTable />
      </>
    ),
  },
  {
    id: "daily-limits",
    title: "Daily limits",
    content: (
      <>
        <p>
          So that no one account can take the shared servers for itself, each AI tool has a daily fair-use limit, whatever
          credits you have:
        </p>
        <Bullets
          items={[
            ...FAIR_USE_LINES.map((line) => (
              <>
                {line.name}: {line.limit}.
              </>
            )),
            <>Every AI tool: up to {FAIR_USE_RUNS_PER_DAY} runs a day, retries included.</>,
          ]}
        />
        <p>
          A limit fills up again bit by bit over 24 hours. When you reach one, the tool tells you when you can go on, and a
          run that a limit stops is not charged.
        </p>
      </>
    ),
  },
  {
    id: "refunds",
    title: "Refunds",
    content: (
      <p>
        A purchase can be refunded in full within 7 days if none of its credits have been used. If a run finished but its
        result was broken, we run it again or return its credits. Daily free credits and the credits of an ended pass are
        not refundable. The details, and how to ask, are in our{" "}
        <Link href="/refund-policy">Refunds and Cancellations</Link> policy.
      </p>
    ),
  },
  {
    id: "your-files",
    title: "Your files and results",
    content: (
      <Bullets
        items={[
          <>You keep the rights to everything you upload and everything you make with frebies. We claim no ownership.</>,
          <>
            To run an AI tool we have to handle your file. You allow us to store and process it, and to pass it to the
            providers named in our Privacy Policy, so the tool can run and give you the result.
          </>,
          <>
            You can download a result for up to {DEFAULT_GENERATION_TTL_HOURS} hours after it is made. Then it expires and
            is deleted; our <Link href="/privacy#retention">Privacy Policy</Link> explains exactly when. Download anything
            you want to keep.
          </>,
          <>Only upload files you have the right to use.</>,
          <>
            AI results can contain mistakes. Check them before you rely on them, especially transcripts, translations, and
            small text or faces in upscaled images.
          </>,
        ]}
      />
    ),
  },
  {
    id: "voices",
    title: "Voice cloning",
    content: (
      <>
        <p>
          {AI_TOOL.tts} and the {AI_TOOL.dub} can copy a voice from a short sample. In the {AI_TOOL.dub}, everyone who
          speaks in your video gets a copy of their own voice unless you pick another voice for them.
        </p>
        <p>
          Copy a voice only if it is your own, or if the speaker has clearly agreed; for a dub, that means everyone whose
          voice is copied. Never use a copied voice to impersonate someone, to mislead people about who is speaking, for
          fraud, or for anything illegal.
        </p>
        <p>
          Before a run copies a voice, you confirm that you have this consent by ticking a box; without it the run
          doesn&apos;t start. We keep a record of the time you confirmed it (see our{" "}
          <Link href="/privacy#retention">Privacy Policy</Link>). Trying a run again, or changing lines of a finished dub,
          uses the confirmation you already gave.
        </p>
        <p>
          Speech made with {AI_TOOL.tts} and the {AI_TOOL.dub} is AI-generated, whether the voice is copied or not. Its
          files carry a label in their metadata that says so (&quot;AI-generated speech made with frebies.in&quot;).
          Don&apos;t remove that label or any other notice that marks it as AI-generated, and don&apos;t pass the speech off
          as a real recording.
        </p>
      </>
    ),
  },
  {
    id: "fair-use",
    title: "What you must not do",
    content: (
      <>
        <p>Don&apos;t use frebies to upload, make or share anything that:</p>
        <Bullets
          items={[
            <>belongs to someone else and that you have no right to use, or infringes a copyright, trademark, patent or other right;</>,
            <>is obscene, pornographic or paedophilic, involves children sexually, or is harmful to children;</>,
            <>
              shows a real person nude or in a sexual act without their consent, or otherwise invades someone&apos;s privacy,
              including their bodily privacy;
            </>,
            <>
              impersonates anyone, falsely shows a real person saying or doing something, falsely depicts a real event, or
              passes off made-up audio, images or video as real;
            </>,
            <>is a false document or record, or is information you know to be false or misleading;</>,
            <>
              harasses or insults people because of their gender, religion, caste, race or ethnicity, stirs up hatred between
              groups, or encourages violence;
            </>,
            <>
              promotes money laundering, gambling or online games that are not allowed in India, or helps anyone make or get
              weapons, ammunition or explosives;
            </>,
            <>
              threatens the unity, integrity, defence, security or sovereignty of India, its relations with other countries,
              or public order; encourages anyone to commit an offence; gets in the way of an investigation; or insults
              another country;
            </>,
            <>contains a virus or other code meant to damage or interrupt any computer or service;</>,
            <>breaks any law in force in India.</>,
          ]}
        />
        <p>
          Also don&apos;t try to break into or overload the service, or get around its <a href="#daily-limits">limits</a>, for
          example by scripting the tools or making extra accounts.
        </p>
        <p>
          We may remove content, stop a run, or suspend or close an account that breaks these rules. We report crimes to
          the authorities when the law requires it, and we may report other breaches to them too. Anyone can report content
          that breaks these rules to our Grievance Officer; see the <Link href="/contact#report">Contact</Link> page.
        </p>
      </>
    ),
  },
  {
    id: "disputes",
    title: "Payment disputes and suspension",
    content: (
      <>
        <p>
          If you dispute a payment or ask your bank for a chargeback, your account is frozen while the dispute is open: you
          can&apos;t run AI tools or buy credits. The free tools, which need no account, and your rights over your personal
          data are not affected.
        </p>
        <p>
          If the dispute ends in your favour, the account is unfrozen. If it doesn&apos;t, the credits from that payment are
          removed, and within 7 days of the dispute closing we review the account and either unfreeze it or tell you why
          not. Credits from your other purchases stay yours and can still be refunded under the usual rules. Please talk to
          us first; most problems are quicker to fix by email.
        </p>
      </>
    ),
  },
  {
    id: "availability",
    title: "The service as it is",
    content: (
      <>
        <p>
          We work to keep frebies running, but we can&apos;t promise it will always be available, fast or free of errors.
          Servers can be busy or down, and tools can change or be retired. The free tools depend on your browser and device,
          so very large files may not work everywhere.
        </p>
        <p>
          If we shut down frebies or its AI tools, or close your account when you have not broken these terms, we refund
          the credits you paid for and have not used, in proportion to what you paid. If we close an account because it
          broke these terms, its paid credits may be lost.
        </p>
      </>
    ),
  },
  {
    id: "liability",
    title: "Liability",
    content: (
      <p>
        As far as the law allows, we are not liable for indirect losses, such as lost profits or lost data. Our total
        liability for any claim is limited to the greater of what you paid us in the 12 months before it and{" "}
        {LIABILITY_FLOOR}. These limits don&apos;t apply to loss caused by our fraud, gross negligence or wilful
        misconduct. Nothing in these terms takes away rights you have under the Consumer Protection Act, 2019.
      </p>
    ),
  },
  {
    id: "changes",
    title: "Changes to these terms",
    content: (
      <p>
        We may update these terms. When we do, the date at the top changes. If a change is significant, we will say so on
        the site, and email the accounts that have bought credits, before it applies. Using frebies after a change means you
        accept the new terms.
      </p>
    ),
  },
  {
    id: "law",
    title: "Law and disputes",
    content: (
      <p>
        These terms are governed by the laws of India. If something goes wrong, please contact us first
        {contact.grievance.name ? (
          <>
            ; our Grievance Officer, <Detail value={contact.grievance.name} />, is listed on the{" "}
            <Link href="/contact">Contact</Link> page
          </>
        ) : (
          <>
            {" "}
            (see the <Link href="/contact">Contact</Link> page)
          </>
        )}
        . A dispute we can&apos;t settle together will be decided by the courts{" "}
        {contact.city ? (
          <>
            in <Detail value={contact.city} />
          </>
        ) : (
          "in India"
        )}
        . If you are a consumer, you can also take a complaint to a consumer commission under the Consumer Protection Act,
        2019.
      </p>
    ),
  },
  {
    id: "contact",
    title: "Contact",
    content: (
      <p>
        Questions about these terms?{" "}
        {contact.email ? (
          <>
            Write to us at <Detail value={contact.email} href={mailto} />, or see the <Link href="/contact">Contact</Link>{" "}
            page.
          </>
        ) : (
          <>
            See the <Link href="/contact">Contact</Link> page.
          </>
        )}
      </p>
    ),
  },
];

export default function TermsPage() {
  return (
    <LegalPage
      label="Legal"
      title="Terms of Service"
      path="/terms"
      intro={
        <p>
          The rules for using frebies, written to be read. The short version: the free tools are free, the AI tools{" "}
          {CREDITS_LIVE ? "cost credits" : "will cost credits once we switch credits on"}, your files stay yours, and copied
          voices need the speaker&apos;s consent.
        </p>
      }
      notice={creditsNotice}
      sections={sections}
    />
  );
}
