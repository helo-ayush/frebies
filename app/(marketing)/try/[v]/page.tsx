import type { Metadata } from "next";
import { NextPage } from "@/components/landing/next/shared";
import * as A from "@/components/landing/next/a";
import * as B from "@/components/landing/next/b";
import * as C from "@/components/landing/next/c";

/** Drafts of the new landing page, side by side. Not for release: this route goes away with the choice. */
export const metadata: Metadata = { title: "Landing page draft", robots: { index: false, follow: false } };
export const dynamicParams = false;
export const generateStaticParams = () => [{ v: "a" }, { v: "b" }, { v: "c" }];

const DRAFTS = { a: A, b: B, c: C } as const;

export default async function Page({ params }: { params: Promise<{ v: string }> }) {
  const { v } = await params;
  const { Stage, Images } = DRAFTS[v as keyof typeof DRAFTS] ?? A;
  return <NextPage stage={<Stage />} images={<Images />} />;
}
