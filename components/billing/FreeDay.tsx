"use client";

import Link from "next/link";
import { useState } from "react";
import { useAuthSession } from "@/components/auth/AuthContext";
import { Clay } from "@/components/clay/Clay";
import { sanitizeRedirectUrl } from "@/lib/auth/clerk-config";
import { DAILY_FREE_CREDITS } from "@/lib/billing/catalog";
import { dubCost, sttCost, ttsCost, upscaleCost } from "@/lib/billing/prices";
import { tools } from "@/lib/registry/tools";
import { CREDITS_LIVE } from "@/lib/site/business";
import "./billing.css";

const FREE_TOOLS = tools.filter((tool) => tool.tier === "free" && tool.status === "live").length;

/** How often a job fits in one day's credits, by the prices the servers charge (lib/billing/prices.ts). */
const times = (credits: number) => Math.floor(DAILY_FREE_CREDITS / credits);
const many = (n: number, one: string, more: string) => (n === 1 ? one : more);

const photos = times(upscaleCost({ mode: "fast", outWidth: 2000, outHeight: 1500 }));
const spoken = times(sttCost({ durationSec: 60 }));
const read = times(ttsCost({ characters: 500, customVoice: false })) * 500;
const dubbed = times(dubCost({ durationSec: 60, languages: 1 }));
const BUYS = [
  { n: photos, words: many(photos, "photo made larger", "photos made larger") },
  { n: spoken, words: many(spoken, "minute of speech as text", "minutes of speech as text") },
  { n: read, words: "characters read out loud" },
  { n: dubbed, words: many(dubbed, "minute of video dubbed", "minutes of video dubbed") },
].filter((buy) => buy.n > 0);

/** What everybody has without paying: the first thing on /pricing. The coin tosses itself when a line is pointed at. */
export function FreeDay() {
  const { isLoaded, isSignedIn } = useAuthSession();
  const [over, setOver] = useState(false);
  const signUp = `/sign-up?redirect_url=${encodeURIComponent(sanitizeRedirectUrl("/pricing", "/pricing"))}`;

  return (
    <header data-room="audio" data-clay-area className="bl-room in-room">
      <Clay name="coin" job={over ? 1 : 0} lively playable fit={{ grow: 1.06 }} />
      <h1 className="app-h1">
        {CREDITS_LIVE ? (
          <>
            {DAILY_FREE_CREDITS} free credits, <span className="whitespace-nowrap">every day</span>
          </>
        ) : (
          "AI tools, free for now"
        )}
      </h1>
      <p className="bl-lead">
        {/* While credits are off the AI tools are free, within limits; then the daily credits. */}
        {CREDITS_LIVE
          ? `They run the AI tools, for every eligible account, no card needed. The other ${FREE_TOOLS} tools never use credits.`
          : `They are free for signed-in accounts, within daily limits, while we set up credits. After that you get ${DAILY_FREE_CREDITS} free credits a day, and these prices apply.`}
      </p>
      {CREDITS_LIVE ? (
        <ul aria-label="What one day of credits is enough for" className="bl-buys" onPointerEnter={() => setOver(true)} onPointerLeave={() => setOver(false)}>
          {BUYS.map((buy, index) => (
            <li key={buy.words}>
              <b>{buy.n.toLocaleString("en-IN")}</b>
              <span>
                {buy.words}
                {index < BUYS.length - 1 ? ", or" : ""}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <span className="h-7" />
      )}
      <Link href={isLoaded && isSignedIn ? "/dashboard" : signUp} className="fb-run">
        {isLoaded && isSignedIn ? "Open the tools" : "Create an account"}
      </Link>
    </header>
  );
}
