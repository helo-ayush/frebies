import { upscaleCost } from "@/lib/billing/prices";
import type { StorageProviderKind } from "@/lib/storage/generation-store";

export type UpscaleFactor = 2 | 4;
export type UpscaleFormat = "png" | "jpg" | "webp";
export type UpscaleTier = "free" | "pro";
export type UpscaleEngineModel =
  | "ultrasharp_v2_lite"
  | "ultrasharp_v2"
  | "omnisr"
  | "hat"
  | "realesrgan"
  | "ultrasharp"
  | "seedvr2_3b";
export type UpscaleContentProfile = "natural" | "portrait" | "illustration" | "product" | "cinema";
export type UpscaleTargetPreset = "exact" | "1080p" | "2k" | "4k";
/** Backwards-compatible alias kept for any existing imports. */
export type UpscaleModel = "photo" | "illustration" | "product";

export type UpscaleSettings = {
  tier: UpscaleTier;
  engineModel: UpscaleEngineModel;
  profile: UpscaleContentProfile;
  factor: UpscaleFactor;
  targetPreset: UpscaleTargetPreset;
  face: boolean;
  denoise: number;
  sharpen: number;
  colorFix: boolean;
  format: UpscaleFormat;
  quality: number;
  transparency: boolean;
  backgroundColor: string;
  metadata: boolean;
};

/** The least an upscale costs (Fast, small result). */
export const UPSCALE_COST = upscaleCost({ mode: "fast", outWidth: 1, outHeight: 1 });

export const DEFAULT_UPSCALE_SETTINGS: UpscaleSettings = {
  tier: "free",
  engineModel: "ultrasharp_v2_lite",
  profile: "natural",
  factor: 4,
  targetPreset: "exact",
  face: true,
  denoise: 20,
  sharpen: 25,
  colorFix: true,
  format: "webp",
  quality: 92,
  transparency: true,
  backgroundColor: "#ffffff",
  metadata: true,
};

export type UpscaleModelDescriptor = {
  id: UpscaleEngineModel;
  label: string;
  shortLabel: string;
  precision: string;
  badge: string;
  hint: string;
  recommendedProfile: UpscaleContentProfile;
};

export const FREE_UPSCALE_MODELS: UpscaleModelDescriptor[] = [
  {
    id: "ultrasharp_v2_lite",
    label: "4x-UltraSharpV2 Lite",
    shortLabel: "UltraSharpV2 Lite",
    precision: "FP16",
    badge: "Default · Fast",
    hint: "Quantized FP16 super-resolution tuned for crisp textures, fast turnaround, and natural skin/surfaces.",
    recommendedProfile: "natural",
  },
  {
    id: "ultrasharp_v2",
    label: "4x-UltraSharpV2",
    shortLabel: "UltraSharpV2",
    precision: "FP16",
    badge: "Detailed",
    hint: "Full-capacity RRDB photography upscaler for landscapes, portraits, and DSLR restoration.",
    recommendedProfile: "natural",
  },
  {
    id: "omnisr",
    label: "OmniSR X4",
    shortLabel: "OmniSR",
    precision: "FP16",
    badge: "Anime / UI",
    hint: "Keeps flat colors, vector illustrations, UI screenshots, and anime line art razor sharp.",
    recommendedProfile: "illustration",
  },
  {
    id: "hat",
    label: "HAT Transformer",
    shortLabel: "HAT",
    precision: "FP16",
    badge: "Text / Edges",
    hint: "Hybrid attention transformer preserving tiny product labels, typography, and hard geometric edges.",
    recommendedProfile: "product",
  },
  {
    id: "realesrgan",
    label: "Real-ESRGAN x4+",
    shortLabel: "Real-ESRGAN",
    precision: "FP16",
    badge: "Heavy Denoise",
    hint: "Recovers heavily compressed social media JPEGs, old photos, and noisy scans.",
    recommendedProfile: "natural",
  },
  {
    id: "ultrasharp",
    label: "4x-UltraSharp Classic",
    shortLabel: "UltraSharp",
    precision: "FP16",
    badge: "Classic",
    hint: "Original UltraSharp backbone with balanced micro-contrast for general graphics.",
    recommendedProfile: "product",
  },
];

export const PRO_UPSCALE_MODEL: UpscaleModelDescriptor = {
  id: "seedvr2_3b",
  label: "SeedVR2-3B Diffusion",
  shortLabel: "SeedVR2-3B FP8",
  precision: "FP8 + FP16 VAE",
  badge: "Pro · 3B DiT",
  hint: "ByteDance one-step 3B diffusion transformer + FP16 VAE on NVIDIA L20 for photorealistic faces, textures, and film grain synthesis.",
  recommendedProfile: "portrait",
};

export const ALL_UPSCALE_MODELS: UpscaleModelDescriptor[] = [
  ...FREE_UPSCALE_MODELS,
  PRO_UPSCALE_MODEL,
];

export const UPSCALE_PROFILES: {
  value: UpscaleContentProfile;
  label: string;
  hint: string;
  denoise: number;
  sharpen: number;
}[] = [
  {
    value: "natural",
    label: "Natural photo",
    hint: "Balanced clarity for everyday photography and scenic textures.",
    denoise: 20,
    sharpen: 25,
  },
  {
    value: "portrait",
    label: "Portrait & face",
    hint: "Refines skin tone, eyelashes, and hair strands without oversharpening.",
    denoise: 25,
    sharpen: 18,
  },
  {
    value: "illustration",
    label: "Illustration",
    hint: "Preserves flat colors, crisp ink lines, and digital art gradients.",
    denoise: 12,
    sharpen: 32,
  },
  {
    value: "product",
    label: "Product & text",
    hint: "Sharpens labels, typography, and hard edges for ecommerce catalogues.",
    denoise: 10,
    sharpen: 40,
  },
  {
    value: "cinema",
    label: "Cinema frame",
    hint: "Generative texture recovery for stills, video thumbnails, and low-res frames.",
    denoise: 30,
    sharpen: 20,
  },
];

export const UPSCALE_TARGET_PRESETS: {
  value: UpscaleTargetPreset;
  label: string;
  hint: string;
}[] = [
  { value: "exact", label: "Exact scale", hint: "Full 2× or 4× source multiplier" },
  { value: "1080p", label: "1080p HD", hint: "Fit long edge up to 1920px" },
  { value: "2k", label: "2K QHD", hint: "Fit long edge up to 2560px" },
  { value: "4k", label: "4K UHD", hint: "Fit long edge up to 3840px" },
];

export const UPSCALE_ENHANCE_PRESETS: {
  id: string;
  label: string;
  denoise: number;
  sharpen: number;
  colorFix: boolean;
  face: boolean;
}[] = [
  { id: "balanced", label: "Balanced", denoise: 20, sharpen: 25, colorFix: true, face: true },
  { id: "crisp", label: "Crisp photo", denoise: 12, sharpen: 48, colorFix: true, face: true },
  { id: "clean", label: "Clean denoise", denoise: 55, sharpen: 20, colorFix: true, face: false },
  { id: "raw", label: "Raw model", denoise: 0, sharpen: 0, colorFix: true, face: false },
];

export const UPSCALE_MODELS: {
  value: UpscaleModel;
  label: string;
  hint: string;
}[] = [
  {
    value: "photo",
    label: "Photo",
    hint: "Balanced detail for portraits, landscapes and everyday photography.",
  },
  {
    value: "illustration",
    label: "Illustration",
    hint: "Keeps flat colours and clean lines crisp instead of adding texture.",
  },
  {
    value: "product",
    label: "Product",
    hint: "Preserves labels, edges and packaging text for catalogue shots.",
  },
];

export const UPSCALE_FORMATS: {
  value: UpscaleFormat;
  label: string;
  hint: string;
}[] = [
  { value: "png", label: "PNG", hint: "Lossless archival quality with full alpha transparency." },
  { value: "jpg", label: "JPG", hint: "Compact universal file; transparency fills with backdrop color." },
  { value: "webp", label: "WebP", hint: "Modern small files with lossless or high-quality alpha support." },
];

export type SampleUpscalePreset = {
  id: string;
  label: string;
  subtitle: string;
  fileName: string;
  suggestedTier: UpscaleTier;
  suggestedModel: UpscaleEngineModel;
  suggestedProfile: UpscaleContentProfile;
  width: number;
  height: number;
};

export const SAMPLE_UPSCALE_IMAGES: SampleUpscalePreset[] = [
  {
    id: "portrait-photo",
    label: "Golden Portrait",
    subtitle: "Soft 320×240 photo · Test SeedVR2-3B FP8",
    fileName: "sample-portrait.jpg",
    suggestedTier: "pro",
    suggestedModel: "seedvr2_3b",
    suggestedProfile: "portrait",
    width: 320,
    height: 240,
  },
  {
    id: "vector-poster",
    label: "Editorial Poster",
    subtitle: "256×256 vector typography · Test OmniSR / HAT",
    fileName: "sample-editorial-poster.png",
    suggestedTier: "free",
    suggestedModel: "omnisr",
    suggestedProfile: "illustration",
    width: 256,
    height: 256,
  },
  {
    id: "product-bottle",
    label: "Product Bottle",
    subtitle: "280×240 label & glass · Test UltraSharpV2 Lite",
    fileName: "sample-product-shot.png",
    suggestedTier: "free",
    suggestedModel: "ultrasharp_v2_lite",
    suggestedProfile: "product",
    width: 280,
    height: 240,
  },
];

export type UpscaleJobStatus =
  | "queued"
  | "waiting_for_server"
  | "upscaling"
  | "post_processing"
  | "completed"
  | "failed";

export type UpscaleJobSnapshot = {
  id: string;
  ownerId: string;
  status: UpscaleJobStatus;
  progress: number;
  stageLabel: string;
  elapsedMs: number;
  createdAt: number;
  completedAt: number | null;
  expiresAt: number;
  ttlMs: number;
  storageProvider: StorageProviderKind | null;
  sourceFileName: string;
  originalWidth: number;
  originalHeight: number;
  width: number;
  height: number;
  factor: UpscaleFactor;
  targetPreset: UpscaleTargetPreset;
  tier: UpscaleTier;
  engineModel: UpscaleEngineModel;
  modelLabel: string;
  precision: string;
  profile: UpscaleContentProfile;
  format: UpscaleFormat;
  quality: number;
  denoise: number;
  sharpen: number;
  face: boolean;
  colorFix: boolean;
  timeTakenMs: number | null;
  byteLength: number | null;
  fileName: string;
  outputUrl: string | null;
  downloadUrl: string | null;
  sourceUrl: string | null;
  error: string | null;
};

export function getUpscaleModelMeta(id: UpscaleEngineModel): UpscaleModelDescriptor {
  return ALL_UPSCALE_MODELS.find((m) => m.id === id) ?? FREE_UPSCALE_MODELS[0];
}

export const UPSCALE_MAX_OUTPUT_LONG_EDGE = 4400; // ~4K (3840–4096) + generous padding
export const UPSCALE_MAX_OUTPUT_PIXELS = 19_500_000; // ~19.5 MP max output canvas
export const UPSCALE_MAX_INPUT_LONG_EDGE = 8192; // Block 16K/32K raw images up front
export const UPSCALE_MAX_INPUT_PIXELS = 36_000_000; // 36 MP raw input ceiling
export const UPSCALE_MIN_INPUT_EDGE = 32; // Block tiny tracking pixels / corrupt icons
export const UPSCALE_MAX_ASPECT_RATIO = 12; // Block extreme panoramic strips / long screenshots
export const UPSCALE_MAX_FILE_BYTES = 25 * 1024 * 1024; // 25 MB upload limit

export type UpscaleValidationResult = {
  ok: boolean;
  reason?: string;
  exceeds4kCap?: boolean;
  canCapTo4k?: boolean;
  canSwitchTo2x?: boolean;
  /** The size limit would not make the image any larger (it is already that big): nothing to pay for. */
  notLarger?: boolean;
  outputWidth: number;
  outputHeight: number;
  outputMegapixels: number;
};

/** The longest side each size limit allows. */
export const UPSCALE_PRESET_LONG_EDGE: Record<Exclude<UpscaleTargetPreset, "exact">, number> = {
  "1080p": 1920,
  "2k": 2560,
  "4k": 3840,
};

const PRESET_NAMES: Record<Exclude<UpscaleTargetPreset, "exact">, string> = {
  "1080p": "1080p",
  "2k": "2K",
  "4k": "4K",
};

/**
 * Whether a size limit makes this image larger. A limit sets the longest side to its own length, so for an
 * image already that long or longer it would give back the same size, or a smaller one. "exact" always does.
 */
export function presetEnlarges(width: number, height: number, preset: UpscaleTargetPreset): boolean {
  if (preset === "exact") return true;
  const longEdge = Math.max(Math.round(width || 0), Math.round(height || 0));
  if (longEdge <= 0) return true;
  return UPSCALE_PRESET_LONG_EDGE[preset] > longEdge;
}

/** "Already larger than 2K": the largest size limit an image already reaches, or null when none. */
export function presetsOutgrownNote(width: number, height: number): string | null {
  const outgrown = (["4k", "2k", "1080p"] as const).find((preset) => !presetEnlarges(width, height, preset));
  return outgrown ? `This image is already ${PRESET_NAMES[outgrown]} or larger.` : null;
}

/**
 * Scale and size limit fitted to a new image: a limit that would not make it larger is turned off, then a
 * result over ~4K drops to 2× or to the 4K limit when that fits. Returns `settings` itself when nothing changes.
 */
export function fitUpscaleSettings<T extends { factor: UpscaleFactor; targetPreset: UpscaleTargetPreset }>(
  width: number,
  height: number,
  settings: T,
): T {
  let next = settings;
  if (!presetEnlarges(width, height, next.targetPreset)) next = { ...next, targetPreset: "exact" };
  const check = validateUpscaleRequest({ width, height, factor: next.factor, targetPreset: next.targetPreset });
  if (!check.ok && check.exceeds4kCap) {
    if (check.canSwitchTo2x) next = { ...next, factor: 2 };
    else if (check.canCapTo4k) next = { ...next, targetPreset: "4k" };
  }
  return next;
}

/**
 * What running a job again costs: the credits its run held, while the media server still says, else the
 * price of the same input (lib/billing/prices.ts, as the server prices it: the measured size times the scale,
 * after the size limit). Null when the server says the run was free, or the size is unknown.
 */
export function upscaleJobCredits(
  job: Pick<UpscaleJobSnapshot, "tier" | "factor" | "targetPreset" | "originalWidth" | "originalHeight"> & {
    credits?: { amount: number; state: string } | null;
  },
): number | null {
  if (job.credits && typeof job.credits.amount === "number") {
    if (job.credits.state === "free") return null;
    if (job.credits.amount > 0) return job.credits.amount;
  }
  const target = upscaleTarget(job.originalWidth, job.originalHeight, job.factor, job.targetPreset);
  if (!target.width || !target.height) return null;
  return upscaleCredits(job.tier, job.factor, target.width, target.height);
}

/**
 * What an upscale costs, from lib/billing/prices.ts (the table the worker charges from): Fast or Best detail,
 * by the pixels of the result. With no result size yet, the least that mode can cost.
 */
export function upscaleCredits(
  tier: UpscaleTier,
  _factor: UpscaleFactor,
  outWidth?: number,
  outHeight?: number,
): number {
  const mode = tier === "pro" ? "best" : "fast";
  const width = Math.round(outWidth ?? 0);
  const height = Math.round(outHeight ?? 0);
  if (width > 0 && height > 0) return upscaleCost({ mode, outWidth: width, outHeight: height });
  return upscaleCost({ mode, outWidth: 1, outHeight: 1 });
}

export function upscaleTarget(
  width: number,
  height: number,
  factor: number,
  targetPreset: UpscaleTargetPreset = "exact",
) {
  if (!width || !height) return { width: 0, height: 0 };
  if (targetPreset !== "exact") {
    const maxEdge = UPSCALE_PRESET_LONG_EDGE[targetPreset];
    const longEdge = Math.max(width, height);
    const ratio = maxEdge / longEdge;
    return {
      width: Math.max(2, Math.round((width * ratio) / 2) * 2),
      height: Math.max(2, Math.round((height * ratio) / 2) * 2),
    };
  }
  return {
    width: Math.round(width * factor),
    height: Math.round(height * factor),
  };
}

export function validateUpscaleRequest(params: {
  width?: number;
  height?: number;
  factor: UpscaleFactor;
  targetPreset: UpscaleTargetPreset;
  byteLength?: number;
}): UpscaleValidationResult {
  const width = Math.max(0, Math.round(params.width || 0));
  const height = Math.max(0, Math.round(params.height || 0));
  const target = upscaleTarget(width, height, params.factor, params.targetPreset);
  const outputPixels = target.width * target.height;
  const outputMegapixels = outputPixels > 0 ? Number((outputPixels / 1_000_000).toFixed(1)) : 0;

  if (typeof params.byteLength === "number" && params.byteLength > UPSCALE_MAX_FILE_BYTES) {
    return {
      ok: false,
      reason: `File is ${formatBytes(params.byteLength)} — maximum upload size is 25 MB.`,
      outputWidth: target.width,
      outputHeight: target.height,
      outputMegapixels,
    };
  }

  if (width > 0 && height > 0) {
    const minEdge = Math.min(width, height);
    const maxEdge = Math.max(width, height);
    const inputPixels = width * height;
    const aspect = maxEdge / Math.max(1, minEdge);

    if (minEdge < UPSCALE_MIN_INPUT_EDGE) {
      return {
        ok: false,
        reason: `Image is too small (${width} × ${height}). Minimum size is ${UPSCALE_MIN_INPUT_EDGE} px on each side.`,
        outputWidth: target.width,
        outputHeight: target.height,
        outputMegapixels,
      };
    }

    if (aspect > UPSCALE_MAX_ASPECT_RATIO) {
      return {
        ok: false,
        reason: `Image aspect ratio (${aspect.toFixed(1)}:1) is too extreme to upscale cleanly. Maximum is ${UPSCALE_MAX_ASPECT_RATIO}:1.`,
        outputWidth: target.width,
        outputHeight: target.height,
        outputMegapixels,
      };
    }

    if (maxEdge > UPSCALE_MAX_INPUT_LONG_EDGE || inputPixels > UPSCALE_MAX_INPUT_PIXELS) {
      return {
        ok: false,
        reason: `Source image (${width} × ${height}) is too large. Resize it below ${UPSCALE_MAX_INPUT_LONG_EDGE} px (36 MP) first.`,
        outputWidth: target.width,
        outputHeight: target.height,
        outputMegapixels,
      };
    }

    // A size limit the image already reaches would give back the same size or a smaller one: nothing to run.
    if (params.targetPreset !== "exact" && !presetEnlarges(width, height, params.targetPreset)) {
      return {
        ok: false,
        notLarger: true,
        reason: `This image is already ${PRESET_NAMES[params.targetPreset]} or larger, so that size limit wouldn't make it bigger. Turn the limit off, or pick a larger one.`,
        outputWidth: target.width,
        outputHeight: target.height,
        outputMegapixels,
      };
    }

    const outLongEdge = Math.max(target.width, target.height);
    if (outLongEdge > UPSCALE_MAX_OUTPUT_LONG_EDGE || outputPixels > UPSCALE_MAX_OUTPUT_PIXELS) {
      const twoX = upscaleTarget(width, height, 2, "exact");
      const canSwitchTo2x =
        params.factor === 4 &&
        Math.max(twoX.width, twoX.height) <= UPSCALE_MAX_OUTPUT_LONG_EDGE &&
        twoX.width * twoX.height <= UPSCALE_MAX_OUTPUT_PIXELS;
      const fourK = upscaleTarget(width, height, params.factor, "4k");
      // Only when the 4K limit still makes the image larger (an image that is already 4K has nothing to gain).
      const canCapTo4k =
        params.targetPreset === "exact" &&
        presetEnlarges(width, height, "4k") &&
        Math.max(fourK.width, fourK.height) <= UPSCALE_MAX_OUTPUT_LONG_EDGE &&
        fourK.width * fourK.height <= UPSCALE_MAX_OUTPUT_PIXELS;

      return {
        ok: false,
        exceeds4kCap: true,
        canCapTo4k,
        canSwitchTo2x,
        reason: `Output ${target.width} × ${target.height} exceeds the ~4K maximum (${UPSCALE_MAX_OUTPUT_LONG_EDGE} px / 19.5 MP). ${
          canSwitchTo2x && canCapTo4k
            ? "Switch to 2× or set the 4K size limit."
            : canSwitchTo2x
              ? "Switch to 2×."
              : canCapTo4k
                ? "Enable the 4K size limit to stay within bounds."
                : "This image is already close to 4K, so it can't be made larger here."
        }`,
        outputWidth: target.width,
        outputHeight: target.height,
        outputMegapixels,
      };
    }
  }

  return {
    ok: true,
    outputWidth: target.width,
    outputHeight: target.height,
    outputMegapixels,
  };
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "—";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  const megabytes = bytes / (1024 * 1024);
  return `${megabytes >= 10 ? Math.round(megabytes) : megabytes.toFixed(1)} MB`;
}

export function formatElapsedClock(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "00:00";
  const totalSec = Math.floor(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}
