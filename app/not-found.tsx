import Link from "next/link";
import { AuthBrand } from "@/components/auth/AuthBrand";
import { AppTheme } from "@/components/shell/AppTheme";
import { categories } from "@/lib/registry/tools";
import { NotFoundSearch } from "./not-found-search";

export default function NotFound() {
  return (
    <>
      <AppTheme />
      <main className="flex min-h-dvh flex-col justify-center bg-canvas px-5 py-10 text-ink">
        <div className="mx-auto w-full max-w-[420px]">
          <AuthBrand />
          <div className="mt-5 text-center">
            <h1 className="text-[24px] font-semibold leading-[1.25] tracking-[-0.02em]">This page isn&apos;t here</h1>
            <p className="mt-1.5 text-[15px] leading-[1.5] text-muted">
              The page moved, or the link was cut short.
              <br />
              Look for the tool you need instead.
            </p>
          </div>
          <div className="mt-6">
            <NotFoundSearch />
          </div>
          <nav aria-label="Tools" className="mt-3 flex flex-wrap justify-center gap-0.5">
            {[{ href: "/dashboard", name: "All tools" }, ...categories.map(({ slug, name }) => ({ href: `/${slug}`, name }))].map(
              ({ href, name }) => (
                <Link
                  key={href}
                  href={href}
                  className="inline-flex h-10 items-center rounded-md px-2 text-[14px] font-medium text-muted transition-colors hover:bg-hover hover:text-ink sm:px-2.5"
                >
                  {name}
                </Link>
              ),
            )}
          </nav>
        </div>
      </main>
    </>
  );
}
