import Link from "next/link";
import { AuthBrand } from "@/components/auth/AuthBrand";
import { LostRoom } from "@/components/legal/LostRoom";
import { AppTheme } from "@/components/shell/AppTheme";
import { categories } from "@/lib/registry/tools";
import { NotFoundSearch } from "./not-found-search";

export default function NotFound() {
  return (
    <>
      <AppTheme />
      <div className="flex min-h-dvh flex-col bg-canvas px-3 pb-3 text-ink">
        <header className="flex min-h-[68px] flex-wrap items-center justify-between gap-x-6 px-3 max-sm:pt-3 sm:px-5">
          <AuthBrand />
          <nav aria-label="Tools" className="flex max-sm:-mx-2 max-sm:w-[calc(100%+16px)] max-sm:justify-between max-sm:pb-2">
            {categories.map(({ slug, name }) => (
              <Link key={slug} href={`/${slug}`} className="rounded-full px-2.5 py-2.5 text-[15px] sm:px-4 transition-colors hover:bg-hover">
                {name}
              </Link>
            ))}
          </nav>
        </header>
        <main className="flex flex-1 flex-col">
          <LostRoom title="This page isn't here" line="It moved, or the link was cut short." className="flex-1">
            <Link href="/dashboard" className="fb-run">
              All tools
            </Link>
            <NotFoundSearch />
          </LostRoom>
        </main>
      </div>
    </>
  );
}
