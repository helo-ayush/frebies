import { describe, expect, it } from "vitest";
import {
  CATALOG_VERSION,
  DAILY_FREE_CREDITS,
  MONTHLY_PLANS,
  PRODUCTS,
  TOPUP_PACKS,
  findProduct,
  formatInr,
  indiaDayOf,
  nextDailyResetAt,
} from "../../../lib/billing/catalog";
import {
  PRICE_TABLE,
  PRICE_VERSION,
  describeCredits,
  describePerMinute,
  dubCost,
  dubRevoiceCost,
  dubScriptCost,
  startedMinutes,
  sttCost,
  ttsCost,
  upscaleCost,
  vocalCost,
} from "../../../lib/billing/prices";

describe("catalog", () => {
  it("has the agreed packs and plans", () => {
    expect(CATALOG_VERSION).toBe(1);
    expect(DAILY_FREE_CREDITS).toBe(10);
    expect(TOPUP_PACKS.map((p) => [p.id, p.credits, p.pricePaise])).toEqual([
      ["topup-100", 100, 9900],
      ["topup-275", 275, 24900],
      ["topup-600", 600, 49900],
    ]);
    expect(MONTHLY_PLANS.map((p) => [p.id, p.name, p.credits, p.days, p.pricePaise])).toEqual([
      ["plan-starter", "Starter", 200, 30, 14900],
      ["plan-plus", "Plus", 450, 30, 29900],
      ["plan-pro", "Pro", 1100, 30, 69900],
    ]);
    expect(new Set(PRODUCTS.map((p) => p.id)).size).toBe(PRODUCTS.length);
    // Plans are better value per credit than top-ups of a similar size.
    expect(14900 / 200).toBeLessThan(9900 / 100);
    expect(Object.isFrozen(TOPUP_PACKS[0])).toBe(true);
  });

  it("finds products by exact id only", () => {
    expect(findProduct("plan-pro")?.credits).toBe(1100);
    for (const bad of ["PLAN-PRO", " plan-pro", "plan-pro ", "__proto__", "constructor", "", null, undefined, 5, {}]) {
      expect(findProduct(bad)).toBeUndefined();
    }
  });

  it("formats rupees with Indian grouping", () => {
    expect(formatInr(9900)).toBe("₹99");
    expect(formatInr(109900)).toBe("₹1,099");
    expect(formatInr(10000000)).toBe("₹1,00,000");
    expect(formatInr(14950)).toBe("₹149.50");
    expect(() => formatInr(-1)).toThrow();
    expect(() => formatInr(1.5)).toThrow();
  });

  it("puts the day boundary at 00:00 India time", () => {
    expect(indiaDayOf(Date.UTC(2026, 11, 10, 18, 29, 59, 999))).toBe("2026-12-10");
    expect(indiaDayOf(Date.UTC(2026, 11, 10, 18, 30, 0, 0))).toBe("2026-12-11");
    expect(nextDailyResetAt(Date.UTC(2026, 11, 10, 6, 0))).toBe(Date.UTC(2026, 11, 10, 18, 30));
    expect(nextDailyResetAt(Date.UTC(2026, 11, 10, 18, 30))).toBe(Date.UTC(2026, 11, 11, 18, 30));
    expect(() => indiaDayOf(Number.NaN)).toThrow();
  });
});

describe("prices", () => {
  it("prices upscales by output megapixels", () => {
    expect(PRICE_VERSION).toBe(2);
    expect(upscaleCost({ mode: "fast", outWidth: 2048, outHeight: 2048 })).toBe(2);
    expect(upscaleCost({ mode: "fast", outWidth: 2100, outHeight: 2100 })).toBe(3);
    expect(upscaleCost({ mode: "fast", outWidth: 4096, outHeight: 4096 })).toBe(3);
    expect(upscaleCost({ mode: "fast", outWidth: 4097, outHeight: 4096 })).toBe(4);
    expect(upscaleCost({ mode: "best", outWidth: 1920, outHeight: 1080 })).toBe(4);
    expect(upscaleCost({ mode: "best", outWidth: 3840, outHeight: 2160 })).toBe(6);
    expect(upscaleCost({ mode: "best", outWidth: 3900, outHeight: 2160 })).toBe(9);
  });

  it("prices per started minute with minimums", () => {
    expect(startedMinutes(0)).toBe(1);
    expect(startedMinutes(60)).toBe(1);
    expect(startedMinutes(60.001)).toBe(2);
    expect(startedMinutes(120.00000000001)).toBe(2);
    expect(vocalCost({ durationSec: 0 })).toBe(2);
    expect(vocalCost({ durationSec: 61 })).toBe(4);
    expect(sttCost({ durationSec: 600 })).toBe(20);
    expect(dubScriptCost({ durationSec: 30 })).toBe(2);
    expect(dubCost({ durationSec: 61, languages: 2 })).toBe(24);
  });

  it("prices text to speech and dubbing revisions", () => {
    expect(ttsCost({ characters: 0, customVoice: false })).toBe(1);
    expect(ttsCost({ characters: 500, customVoice: false })).toBe(1);
    expect(ttsCost({ characters: 501, customVoice: false })).toBe(2);
    expect(ttsCost({ characters: 501, customVoice: true })).toBe(4);
    // Without the text (an estimate): the smallest price of that revision.
    expect([0, 1, 2, 3, 10].map((revisionIndex) => dubRevoiceCost({ revisionIndex }))).toEqual([0, 0, 0, 1, 1]);
  });

  it("prices a line re-voice by the text it voices (review finding: a free re-voice could voice 36,000 characters)", () => {
    // The first three re-voices are free up to 1,000 characters, then pay the Text to Speech rate above that.
    expect(dubRevoiceCost({ revisionIndex: 0, characters: 0 })).toBe(0);
    expect(dubRevoiceCost({ revisionIndex: 0, characters: 1_000 })).toBe(0);
    expect(dubRevoiceCost({ revisionIndex: 2, characters: 1_001 })).toBe(1);
    expect(dubRevoiceCost({ revisionIndex: 1, characters: 12_000 })).toBe(22);
    expect(dubRevoiceCost({ revisionIndex: 0, characters: 60 * 600 })).toBe(70);
    // Later re-voices: 1 credit per started 500 characters, at least 1.
    expect(dubRevoiceCost({ revisionIndex: 3, characters: 120 })).toBe(1);
    expect(dubRevoiceCost({ revisionIndex: 3, characters: 501 })).toBe(2);
    expect(dubRevoiceCost({ revisionIndex: 1_000_000, characters: 36_000 })).toBe(72);
    // Never cheaper than Text to Speech for the same text once past the free allowance.
    for (const chars of [1_500, 5_000, 20_000]) {
      expect(dubRevoiceCost({ revisionIndex: 5, characters: chars })).toBe(ttsCost({ characters: chars, customVoice: false }));
    }
    expect(() => dubRevoiceCost({ revisionIndex: 0, characters: -1 })).toThrow();
    expect(() => dubRevoiceCost({ revisionIndex: 0, characters: 1.5 })).toThrow();
  });

  it("throws on NaN, Infinity, negatives, fractions and wrong types instead of pricing them", () => {
    const bad: Array<() => number> = [
      () => upscaleCost({ mode: "fast", outWidth: Number.NaN, outHeight: 10 }),
      () => upscaleCost({ mode: "fast", outWidth: 10.5, outHeight: 10 }),
      () => upscaleCost({ mode: "fast", outWidth: 0, outHeight: 10 }),
      () => upscaleCost({ mode: "huge" as "fast", outWidth: 10, outHeight: 10 }),
      () => vocalCost({ durationSec: Number.POSITIVE_INFINITY }),
      () => vocalCost({ durationSec: -1 }),
      () => sttCost({ durationSec: "60" as unknown as number }),
      () => ttsCost({ characters: -5, customVoice: false }),
      () => ttsCost({ characters: 5, customVoice: "yes" as unknown as boolean }),
      () => dubCost({ durationSec: 60, languages: 0 }),
      () => dubRevoiceCost({ revisionIndex: -1 }),
      () => vocalCost(null as unknown as { durationSec: number }),
    ];
    for (const fn of bad) expect(fn).toThrow();
  });

  it("describes the table in words", () => {
    expect(describeCredits(1)).toBe("1 credit");
    expect(describeCredits(0)).toBe("0 credits");
    expect(describePerMinute(6)).toBe("6 credits per minute");
    expect(PRICE_TABLE.map((l) => l.tool)).toEqual(["upscale", "vocal", "tts", "stt", "dub-script", "dub", "dub-revoice"]);
  });
});
