import Link from "next/link";
import { LogoMark } from "@/components/brand/Wordmark";

/** The logo over the sign-in pages and the 404 page. */
export function AuthBrand({ className = "" }: { className?: string }) {
  return (
    <Link href="/" aria-label="frebies home" className={`au-brand flex h-10 w-fit items-center gap-2.5 rounded-lg px-1 ${className}`}>
      <LogoMark size={26} />
      <span className="fb-brand text-[19px]">frebies</span>
    </Link>
  );
}
