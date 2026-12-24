import Link from "next/link";
import { LogoMark } from "@/components/brand/Wordmark";

/** The logo over the sign-in pages and the 404 page. */
export function AuthBrand() {
  return (
    <Link href="/" aria-label="frebies home" className="mx-auto flex h-10 w-fit items-center gap-2.5 rounded-md px-1.5 text-ink">
      <LogoMark size={24} />
      <span className="fb-brand text-[18px]">frebies</span>
    </Link>
  );
}
