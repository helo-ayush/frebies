import Link from "next/link";
import { categories, toolsForCategory, type Category } from "@/lib/registry/tools";
import { contact } from "@/lib/site/business";
import { COMPANY_PAGES } from "@/lib/site/pages";
import { DEFAULT_GENERATION_TTL_HOURS } from "@/lib/storage/retention";
import { Wordmark } from "./Wordmark";

const kind = (category: Category) => (
  <nav key={category.slug} aria-label={category.name}>
    <h2><Link href={`/${category.slug}`}>{category.name}</Link></h2>
    <ul>{toolsForCategory(category.slug).map((tool) => <li key={tool.path}><Link href={tool.path}>{tool.name}</Link>{tool.status === "soon" && <span> Soon</span>}</li>)}</ul>
  </nav>
);

export function Footer() {
  return (
    <footer className="sf-foot">
      <div className="ld-wrap sf-foot-grid">
        <div className="sf-foot-note">
          <h2>Your files</h2>
          <p>Free tools run in your browser, so the file stays with you. AI results are kept for up to {DEFAULT_GENERATION_TTL_HOURS} hours, then deleted.</p>
        </div>
        {categories.slice(0, 3).map(kind)}
        <div>
          {categories.slice(3).map(kind)}
          <nav aria-label="Account">
            <h2>Account</h2>
            <ul>
              <li><Link href="/dashboard">All tools</Link></li>
              <li><Link href="/sign-in">Sign in</Link></li>
              <li><Link href="/sign-up">Create account</Link></li>
            </ul>
          </nav>
        </div>
        <nav aria-label="Company">
          <h2>Company</h2>
          <ul>{COMPANY_PAGES.map((page) => <li key={page.path}><Link href={page.path}>{page.label}</Link></li>)}</ul>
        </nav>
      </div>
      <div className="ld-wrap"><p className="sf-foot-line">© 2026 frebies{contact.legalName ? <>{" · "}<span className={contact.legalName.placeholder ? "text-[var(--ld-coral-deep)]" : undefined}>{contact.legalName.text}</span></> : null}</p></div>
      <Wordmark />
    </footer>
  );
}
