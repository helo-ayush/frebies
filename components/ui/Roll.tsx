"use client";

import { RollingNumber } from "@/components/arc/slider/slider";

/** A number whose digits roll when it changes. `text` is how it is written ("84 KB"), `value` which way it moved. */
export function Roll({ value, text }: { value: number; text: string }) {
  return (
    <>
      <span aria-hidden><RollingNumber value={value} text={text} /></span>
      <span className="sr-only">{text}</span>
    </>
  );
}
