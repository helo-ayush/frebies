"use client";

import Link from "next/link";
import { useId } from "react";
import { Check } from "lucide-react";
import { TEXT_LINK } from "@/components/billing/styles";

/**
 * The one box a run that copies a voice needs (Text to Speech with a cloned voice, a dub that clones anyone's
 * voice). Shown next to the run button; the run stays off until it is ticked, and the tick goes when the voice
 * choice changes (the studio keys it to the voices). Preset voices need none. The worker refuses a copied voice
 * sent without it (400 VOICE_CONSENT_REQUIRED).
 */
export function VoiceConsent({
  checked,
  onChange,
  className = "",
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  className?: string;
}) {
  const id = useId();
  return (
    <div data-slot="voice-consent" className={`flex items-start gap-2.5 text-[13px] leading-[1.45] text-muted ${className}`}>
      <span className="relative mt-px grid h-[18px] w-[18px] shrink-0 place-items-center">
        <input
          id={id}
          type="checkbox"
          required
          checked={checked}
          onChange={(event) => onChange(event.target.checked)}
          className="peer absolute inset-0 cursor-pointer appearance-none rounded-[5px] border border-faint bg-raised transition-colors duration-150 checked:border-ink checked:bg-ink hover:border-ink"
        />
        <Check
          size={13}
          strokeWidth={3}
          aria-hidden
          className="pointer-events-none relative text-on-ink opacity-0 transition-opacity duration-150 peer-checked:opacity-100"
        />
      </span>
      <span>
        <label htmlFor={id} className="cursor-pointer text-ink">
          This is my voice, or everyone whose voice is copied agreed to it.
        </label>{" "}
        {/* A new tab, so the file and settings on this page stay. */}
        <Link
          href="/terms#voices"
          target="_blank"
          rel="noopener"
          className={TEXT_LINK}
        >
          Terms
        </Link>
      </span>
    </div>
  );
}

/**
 * The consent a studio holds: given for one choice of voices (`key`), so changing the voices takes it back.
 * `consented` is true only while the current choice is the one that was ticked.
 */
export function consentFor(givenFor: string | null, key: string | null): boolean {
  return givenFor !== null && key !== null && givenFor === key;
}
