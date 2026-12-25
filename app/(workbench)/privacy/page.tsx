import type { Metadata } from "next";
import Link from "next/link";
import {
  AI_TOOL,
  Bullets,
  Detail,
  DetailList,
  LegalPage,
  LegalTable,
  mailto,
  tel,
  type LegalSection,
} from "@/components/legal/LegalPage";
import { pageMetadata } from "@/lib/seo/metadata";
import { CREDITS_LIVE, PAYMENTS_LIVE, RESPONSE_TIMES, contact, grievanceEmail } from "@/lib/site/business";
import { DEFAULT_GENERATION_TTL_HOURS } from "@/lib/storage/retention";

export const metadata: Metadata = pageMetadata({
  path: "/privacy",
  title: "Privacy Policy",
  description: `What frebies collects, why, which providers process it and where, how long AI files are kept (they expire after ${DEFAULT_GENERATION_TTL_HOURS} hours), and your rights under India's DPDP Act.`,
});

const TTL = DEFAULT_GENERATION_TTL_HOURS;
const { grievanceAckHours, grievanceResolveDays } = RESPONSE_TIMES;
/** Said after an item that only starts once credits are switched on. */
const ONCE_CREDITS_START = !CREDITS_LIVE
  ? " (once we switch credits on; nothing is collected for this yet)"
  : !PAYMENTS_LIVE
    ? " (purchases once payments open)"
    : "";

/** "write to <email>" when there is an email to show, else a pointer to the Contact page. */
function WriteTo() {
  return grievanceEmail ? (
    <>
      write to <Detail value={grievanceEmail} href={mailto} />
    </>
  ) : (
    <>
      write to us (how to reach us is on the <Link href="/contact">Contact</Link> page)
    </>
  );
}

const sections: LegalSection[] = [
  {
    id: "summary",
    title: "The short version",
    content: (
      <Bullets
        items={[
          <>The free tools run in your browser. Your files stay on your device and are not uploaded.</>,
          <>
            The AI tools send your file to our server and to the providers that run the tool. Uploads and results expire{" "}
            {TTL} hours after they are made and are then deleted; a few dubbing files stay until you delete the dub (see{" "}
            <a href="#retention">How long we keep it</a>).
          </>,
          <>We don&apos;t sell personal data, show ads, or use tracking or analytics cookies.</>,
          <>You can ask to see, correct or delete your data at any time.</>,
        ]}
      />
    ),
  },
  {
    id: "who",
    title: "Who is responsible",
    content: (
      <p>
        {contact.legalName ? (
          <>
            <Detail value={contact.legalName} />
            {contact.place ? (
              <>
                , of <Detail value={contact.place} />, India,
              </>
            ) : null}{" "}
            runs frebies and decides
          </>
        ) : (
          <>The person who runs frebies, from India, decides</>
        )}{" "}
        how your personal data is used: the &quot;Data Fiduciary&quot; under India&apos;s Digital Personal Data Protection
        Act, 2023 (DPDP Act). For any question about your data, <WriteTo />.
        {contact.grievance.name ? (
          <>
            {" "}
            Our Grievance Officer, <Detail value={contact.grievance.name} />, answers these.
          </>
        ) : null}
      </p>
    ),
  },
  {
    id: "free-tools",
    title: "The free tools",
    content: (
      <>
        <p>
          The image, PDF, OCR and audio tools that are free do all their work in your browser. The files you open are not
          sent to us or to anyone else.
        </p>
        <p>
          The first time you use some of them, your browser downloads the tool&apos;s engine: the OCR models from Hugging
          Face, and the audio engine from unpkg or jsDelivr (public code hosts). Like any download, these requests show
          your IP address to those servers, but no file of yours is sent.
        </p>
        <p>A few tools remember things in your browser&apos;s own storage, never on our servers:</p>
        <Bullets
          items={[
            <>Edit PDF keeps a draft of the document you have open, and any signatures you save.</>,
            <>{AI_TOOL.tts} keeps voices you have copied, if you choose to save them.</>,
            <>
              Small settings, such as sound on or off, the tool list layout and recent choices, and a file on its way to
              a tool: dropped on the home page, the dashboard or the page of another tool, or picked before signing in. It is
              deleted once the tool has opened it; otherwise it is ignored after an hour and deleted the next time you open a
              tool.
            </>,
          ]}
        />
        <p>Clearing this site&apos;s data in your browser removes all of it.</p>
      </>
    ),
  },
  {
    id: "google",
    title: "Signing in with Google",
    content: (
      <>
        <p>
          You can sign in to frebies with your Google account. This is optional: the free tools need no account, and you can
          also sign in with an email code.
        </p>
        <Bullets
          items={[
            <>
              <strong>What we receive.</strong> Only your basic profile: your name, email address and profile picture (the
              Google sign-in scopes <code>openid</code>, <code>email</code> and <code>profile</code>). We do not ask for, and
              cannot see, your Gmail, Drive, contacts, calendar, photos or any other Google data, and we never see your Google
              password.
            </>,
            <>
              <strong>How we use it.</strong> To create and sign in to your frebies account, show your name and picture in
              the account menu, keep your credits and purchases, show your recent results, and contact you about your account
              or a payment. Your email address is also checked once so that each person gets the daily free credits only once.
            </>,
            <>
              <strong>Where it is kept.</strong> Your Google profile is kept by Clerk, the sign-in service we use, which acts
              for us. Our credit records store your account id and a keyed hash of your email address, not the email itself.
            </>,
            <>
              <strong>Who we share it with.</strong> No one else, except Razorpay, which receives your email address to fill in
              the payment form when you choose to buy credits. We never sell Google user data, use it for advertising, or use it
              to train AI models.
            </>,
            <>
              <strong>How to remove it.</strong> Ask us to delete your account (see <a href="#rights">Your rights</a>) and we
              delete it with Clerk. You can also remove frebies&apos; access at any time in your Google account under
              Security, &quot;Third-party apps and services&quot;.
            </>,
          ]}
        />
        <p>
          frebies&apos; use and transfer of information received from Google APIs follows the{" "}
          <a href="https://developers.google.com/terms/api-services-user-data-policy" rel="noopener noreferrer" target="_blank">
            Google API Services User Data Policy
          </a>
          , including its Limited Use requirements.
        </p>
      </>
    ),
  },
  {
    id: "collect",
    title: "What we collect",
    content: (
      <Bullets
        items={[
          <>
            <strong>Account details.</strong> Your email address, your name and username if you give them, and your
            password, which Clerk keeps (we never see it). If you sign in with Google, Google shares your name, email address
            and profile picture. Clerk also records your sign-in sessions and the device, browser and IP address used, and
            runs bot checks (for example when you sign up), to keep accounts safe.
          </>,
          <>
            <strong>Files you give the AI tools.</strong> Images for the {AI_TOOL.upscaler}; audio for the {AI_TOOL.vocal}{" "}
            (or the whole video file, if you pick a video) and {AI_TOOL.stt}; text, and a 3 to 60 second voice sample if you
            copy a voice, for {AI_TOOL.tts}. For the {AI_TOOL.dub}, your browser takes the audio track out of the video and
            only that is sent, along with any voice sample you give; our server cuts a short sample of each speaker&apos;s
            voice from that audio and uses it to copy their voice in the new language. The video itself stays in your
            browser unless you choose to keep the finished dubbed video with us. We also keep what the tools make (results,
            transcripts and translations) and a copy of the file you gave the {AI_TOOL.upscaler} or {AI_TOOL.vocal}. Files
            made by {AI_TOOL.tts} and the {AI_TOOL.dub} carry an &quot;AI-generated&quot; label in their metadata; the label
            says nothing about you.
          </>,
          <>
            <strong>Voice consent.</strong> Before a run copies a voice, you tick a box to confirm that you have the
            speaker&apos;s consent. We keep the time you confirmed it, with the job and its result, and note it on the
            run&apos;s credit record{CREDITS_LIVE ? "" : " once credits start"}. Nothing else is kept for it.
          </>,
          <>
            <strong>Credits and purchases{ONCE_CREDITS_START}.</strong> Your credit balance and a history of free credits,
            purchases and what each run cost. For purchases: the order and payment ids, the product, amount and status, and
            any refund or dispute. We send Razorpay your frebies account id with each order, so a payment can be matched to
            your account, and the email address on your account, to fill in its payment form. Card, UPI and bank details go
            straight to Razorpay&apos;s checkout; we never see or store them.
          </>,
          <>
            <strong>Fair-use checks.</strong> Our server holds IP addresses in memory, never in storage, to limit sign-in
            checks and new accounts per address.{" "}
            {CREDITS_LIVE
              ? "To give free credits once per person, we also keep"
              : "Once we switch credits on, to give free credits once per person, we will also keep"}{" "}
            a keyed hash of your verified email address, of your email&apos;s domain (unless it is a large webmail provider),
            and of your IP address and network, and keyed hashes of your IP address and network when you buy. A keyed hash
            is a one-way code made with a secret key: it lets us spot a repeat without storing the email address or IP
            address itself.
          </>,
          <>
            <strong>Logs.</strong> Our servers keep short technical logs: times, your account id, the tool, file sizes and
            lengths, and errors. For the {AI_TOOL.dub} they also hold the first 160 characters of each dubbed line and a
            one-line summary of the video&apos;s topic, which we use to find and fix bad dubs.
          </>,
          <>
            <strong>Messages</strong> you send us, and our replies.
          </>,
        ]}
      />
    ),
  },
  {
    id: "cookies",
    title: "Cookies",
    content: (
      <>
        <p>
          frebies uses no advertising, analytics or tracking cookies. The cookies it uses are the ones Clerk sets to keep you
          signed in, and security cookies that Cloudflare may set to tell people from bots, for example during the bot check
          (Turnstile) that Clerk runs when you sign up. The site also uses your browser&apos;s local storage for the settings
          and drafts described above.
        </p>
        <p>
          {PAYMENTS_LIVE ? "When" : "Once payments open, when"} you open the payment window on the{" "}
          <Link href="/pricing">Pricing</Link> page or your <Link href="/account">account</Link> page, your browser loads
          Razorpay&apos;s checkout. It stores a session cookie (rzp_unified_session_id), and device and checkout ids in local
          storage, which Razorpay uses for the checkout under its own privacy policy. We pass Razorpay the email address on
          your account to fill in its form. Clearing this site&apos;s data in your browser removes them.
        </p>
      </>
    ),
  },
  {
    id: "why",
    title: "Why we use it, and on what basis",
    content: (
      <>
        <LegalTable
          head={["Purpose", "Data used", "Basis under the DPDP Act"]}
          rows={[
            [
              "Run the tool you asked for and give you the result",
              "Your files, the results, your account id",
              "Data you give us for that purpose (s. 7(a))",
            ],
            [
              "Your account and sign-in",
              "Account details",
              "Data you give us to use the service (s. 7(a)), and your consent when you sign up (s. 6)",
            ],
            [
              `Credits, and free daily credits once per person${CREDITS_LIVE ? "" : " (once credits start)"}`,
              "Credit records; keyed hashes of your email address, its domain and your IP address",
              "Your consent when you sign up (s. 6)",
            ],
            ["Payments", "Purchase records", "Data you give us to buy (s. 7(a))"],
            [
              "Keep a record that you confirmed consent before a voice was copied",
              "The time you confirmed it",
              "Data you give us for that purpose (s. 7(a))",
            ],
            [
              "Security, preventing abuse, fixing problems",
              "IP addresses, logs",
              "Your consent when you sign up (s. 6), and data you give us to use the service (s. 7(a))",
            ],
            ["Answering you", "Your messages", "Data you give us for that purpose (s. 7(a))"],
          ]}
        />
        <p>
          We don&apos;t use your files or results to train AI models, we don&apos;t sell personal data, and we don&apos;t use
          it for advertising. What our providers may do with it under their own terms is explained in the next section.
        </p>
        <p>
          You can withdraw your consent at any time: delete a result from the tool&apos;s list, or ask us to delete your
          account (see below). Withdrawing doesn&apos;t undo processing already done.
        </p>
      </>
    ),
  },
  {
    id: "processors",
    title: "Who processes it, and where",
    content: (
      <>
        <LegalTable
          head={["Provider", "What it does for frebies", "Based in"]}
          rows={[
            ["Clerk", "Accounts, sign-in and bot protection", "United States"],
            [
              "Cloudflare",
              CREDITS_LIVE
                ? "Serves this website, runs the sign-up bot check (Turnstile), and keeps credit balances and purchase records"
                : "Serves this website and runs the sign-up bot check (Turnstile); once credits start, it will also keep credit balances and purchase records",
              "United States",
            ],
            ["Hugging Face", "Hosts our server, which receives the files you give the AI tools", "United States"],
            [
              "ModelScope",
              `GPU servers for the ${AI_TOOL.upscaler}, ${AI_TOOL.vocal} and ${AI_TOOL.tts}, and for the voices, voice direction and music separation in the ${AI_TOOL.dub}`,
              "Run by Alibaba Group; servers may be in China or other countries",
            ],
            ["Deepgram", `Speech recognition for ${AI_TOOL.stt} and the ${AI_TOOL.dub}`, "United States"],
            [
              "NVIDIA",
              `Translates ${AI_TOOL.dub} transcripts, and reads up to the first 14,000 characters of a transcript to write a short summary of its topic and a list of names, so the translation stays consistent`,
              "United States",
            ],
            [
              "OpenRouter",
              "Backup route for dubbing translation when NVIDIA is unavailable or its answer fails our checks; passes the text to the model's host",
              "United States",
            ],
            ["Tigris", "Private storage for AI uploads and results", "United States"],
            [
              "Razorpay",
              PAYMENTS_LIVE ? "Payments and the payment window" : "Payments and the payment window, once payments open",
              "India",
            ],
          ]}
        />
        <p>
          Each provider handles the data under its own terms and privacy policy. Some may keep it for a time, or use it to
          improve their own services, as those terms allow. Their servers may be in other countries than the ones above, and
          most are outside India; the DPDP Act allows this unless the government restricts a country (s. 16). We share data
          with authorities only when the law requires it.
        </p>
      </>
    ),
  },
  {
    id: "retention",
    title: "How long we keep it",
    content: (
      <Bullets
        items={[
          <>
            <strong>AI uploads and results:</strong> they expire {TTL} hours after they are made, and our server deletes
            them at its next clean-up after that, so they can stay a little longer while the site is quiet. Sooner if you
            delete them, or if your share of storage or our storage fills up; then the oldest files go first.
          </>,
          <>
            <strong>Voice samples:</strong> for {AI_TOOL.tts}, on our server only while the run (or a retry) needs them, then
            deleted. For the {AI_TOOL.dub}, the samples you give, the ones our server cuts from your audio, and the voice track
            used to change single lines later stay with the dub&apos;s files until you delete the dub, or until our server
            next restarts after those {TTL} hours.
          </>,
          <>
            <strong>Voice consent:</strong> the time you confirmed it is kept with the job and its result, and deleted with
            them. The note on the run&apos;s credit record stays with the credit records (see below).
          </>,
          <>
            <strong>{AI_TOOL.stt} audio:</strong> not stored by us. It is passed to Deepgram, and the transcript comes
            straight back to you.
          </>,
          <>
            <strong>Account details:</strong> until you delete your account.
          </>,
          <>
            <strong>Credit and purchase records{CREDITS_LIVE ? "" : " (once credits start)"}:</strong> our credit journal
            can&apos;t be edited or deleted, so it is kept after your account is deleted, linked only to your account id.
            Purchase records are kept for as long as tax and accounting laws require; the DPDP Act lets us keep what a law
            requires (s. 8(7)). None of them contain card details.
          </>,
          <>
            <strong>Keyed hashes:</strong> the ones for free credits are kept with the credit records. They stop one email
            address from collecting free credits on two accounts at the same time; after an account is deleted, its address
            can be used again. The ones made when you buy are kept with the purchase records.
          </>,
          <>
            <strong>IP addresses in server memory:</strong> never written to storage, and cleared when our server restarts.
          </>,
          <>
            <strong>Logs:</strong> kept by our hosting providers for a limited time.
          </>,
        ]}
      />
    ),
  },
  {
    id: "rights",
    title: "Your rights",
    content: (
      <>
        <p>Under the DPDP Act you can:</p>
        <Bullets
          items={[
            <>get a summary of the personal data we hold about you and what we do with it, and the names of everyone we shared it with;</>,
            <>have it corrected, completed or updated;</>,
            <>have it deleted, unless a law requires us to keep it;</>,
            <>withdraw your consent;</>,
            <>name someone to use these rights for you if you die or can&apos;t act yourself;</>,
            <>complain to us, and get an answer.</>,
          ]}
        />
        <p>
          To use any of these, <WriteTo /> from the email address on your frebies account, or tell us that address so we can
          find your account. We acknowledge every request within {grievanceAckHours} hours and answer within{" "}
          {grievanceResolveDays} days. You can also ask for this policy in any language listed in the Eighth Schedule to the
          Constitution of India.
        </p>
        <p>
          If you are not happy with our answer, you can complain to the Data Protection Board of India. The Board works as a
          digital office, so you don&apos;t have to appear in person. The law asks you to use our grievance process first.
        </p>
      </>
    ),
  },
  {
    id: "delete-account",
    title: "Deleting your account",
    content: (
      <>
        <p>
          You can delete any single result at any time from the tool&apos;s list. To delete your whole account, <WriteTo />{" "}
          from the email address on the account and ask. Within {grievanceResolveDays} days we delete your account at Clerk
          and every file we can still link to it, and confirm by email; anything else expires as described above.
        </p>
        <p>
          Credit and purchase records are kept as described above. Credits left in the account are lost when it is deleted,
          so ask for any refund you are due first.
        </p>
      </>
    ),
  },
  {
    id: "security",
    title: "Security",
    content: (
      <p>
        Every connection to frebies is encrypted (HTTPS). Files sit in private storage and open only through download links
        that expire within 6 hours, and our server checks your sign-in on every request. No system is perfectly safe: if a
        breach affects your data, we will tell you and the Data Protection Board of India, as the law requires.
      </p>
    ),
  },
  {
    id: "children",
    title: "Children",
    content: (
      <p>
        frebies is not for children under 13. If you are under 18, a parent or guardian must agree before you create an
        account, and must make any purchase for you. We don&apos;t track children or show them ads; frebies has no ads at
        all. If we learn that we hold the account of a child under 13, or of a child under 18 without a parent&apos;s or
        guardian&apos;s consent, we delete it.
      </p>
    ),
  },
  {
    id: "changes",
    title: "Changes to this policy",
    content: (
      <p>
        When we change this policy, the date at the top changes. If a change is significant, we will show a notice on the site
        before it applies.
      </p>
    ),
  },
  {
    id: "contact",
    title: "Contact and grievances",
    content: (
      <>
        <p>
          Questions, requests and complaints about your data go to our Grievance Officer. We acknowledge them within{" "}
          {grievanceAckHours} hours and resolve them within {grievanceResolveDays} days.
        </p>
        <DetailList
          rows={[
            { label: "Grievance Officer", value: contact.grievance.name },
            { label: "Designation", value: contact.grievance.designation },
            { label: "Email", value: grievanceEmail, href: mailto },
            { label: "Phone", value: contact.grievance.phone, href: tel },
            { label: "Address", value: contact.address },
          ]}
        />
        {grievanceEmail || contact.grievance.phone ? null : <p>Their name and contact details will be listed here.</p>}
        <p>
          For anything else, see the <Link href="/contact">Contact</Link> page.
        </p>
      </>
    ),
  },
];

export default function PrivacyPage() {
  return (
    <LegalPage
      title="Privacy Policy"
      path="/privacy"
      intro={
        <p>
          What personal data frebies handles, why, where it goes and how long we keep it. This is our notice under India&apos;s
          Digital Personal Data Protection Act, 2023.
        </p>
      }
      sections={sections}
    />
  );
}
