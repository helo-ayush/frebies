import {
  AudioLines,
  Crop,
  Eraser,
  FileImage,
  FilePenLine,
  FileText,
  Image as ImageIcon,
  Layers,
  Mic,
  Minimize2,
  Music,
  ScanText,
  Scissors,
  Sparkles,
  Type,
  Video,
  type LucideIcon,
} from "lucide-react";
import {
  DUB_REVOICE_FREE_CHARS,
  PRICE_TABLE,
  dubCost,
  dubRevoiceCost,
  dubScriptCost,
  sttCost,
  ttsCost,
  upscaleCost,
  vocalCost,
  type PricedTool,
} from "@/lib/billing/prices";
import { FREE_OFFER } from "@/lib/site/offer";

export type CategorySlug = "image" | "document" | "audio" | "video";
export type ToolTier = "free" | "credits";
export type ToolStatus = "live" | "soon";
export type ToolEngine = "browser" | "api" | "worker";

export type Faq = { q: string; a: string };

export type Tool = {
  slug: string;
  category: CategorySlug;
  path: string;
  name: string;
  shortName?: string;
  h1: string;
  tagline: string;
  description: string;
  keywords: string[];
  icon: LucideIcon;
  tier: ToolTier;
  /** The least one run costs, from lib/billing/prices.ts. Shown with creditLabel(). */
  creditCost?: number;
  /** What the price is counted in ("minute", "500 characters"); absent when it only starts at creditCost. */
  creditPer?: "minute" | "minute per language" | "500 characters";
  engine: ToolEngine;
  status: ToolStatus;
  featured?: boolean;
  limits: {
    maxSizeMB?: number;
    formats: string[];
    maxPages?: number;
    maxDurationMin?: number;
    maxChars?: number;
  };
  resumeBehavior: "auto" | "confirm";
  seo: {
    title: string;
    metaDescription: string;
    howItWorks: string[];
    benefits: string[];
    faq: Faq[];
    related: string[];
  };
};

export type Category = {
  slug: CategorySlug;
  name: string;
  singular: string;
  title: string;
  description: string;
  metaTitle: string;
  metaDescription: string;
  intro: string[];
  icon: LucideIcon;
  faq: Faq[];
};

/** Prices the registry quotes, worked out with the same functions the media worker charges with. */
const PRICE = {
  upscaleFrom: upscaleCost({ mode: "fast", outWidth: 1, outHeight: 1 }),
  upscaleTop: upscaleCost({ mode: "best", outWidth: 4096, outHeight: 4096 }),
  upscaleExample: upscaleCost({ mode: "fast", outWidth: 2000, outHeight: 1500 }),
  ttsPerBlock: ttsCost({ characters: 1, customVoice: false }),
  ttsExample: ttsCost({ characters: 1200, customVoice: false }),
  sttPerMinute: sttCost({ durationSec: 60 }),
  sttExample: sttCost({ durationSec: 90 }),
  vocalPerMinute: vocalCost({ durationSec: 60 }),
  vocalExample: vocalCost({ durationSec: 210 }),
  dubPerMinute: dubCost({ durationSec: 60, languages: 1 }),
  dubScriptPerMinute: dubScriptCost({ durationSec: 60 }),
};

/** How many line re-voices of a dub are free (up to DUB_REVOICE_FREE_CHARS characters each), read from the price function. */
export const DUB_FREE_REVOICES = (() => {
  let n = 0;
  while (n < 50 && dubRevoiceCost({ revisionIndex: n, characters: DUB_REVOICE_FREE_CHARS }) === 0) n += 1;
  return n;
})();

/** What changing lines of a finished dub costs, in words that follow dubRevoiceCost() in lib/billing/prices.ts. */
export const DUB_REVOICE_PRICE = `the first ${DUB_FREE_REVOICES} times are free for up to ${DUB_REVOICE_FREE_CHARS.toLocaleString("en-IN")} characters each; past that, every started 500 characters costs 1 credit`;

/** The price table's own words for a tool ("2 credits per minute (minimum 2 credits)"). */
function priceSummary(tool: PricedTool): string {
  return PRICE_TABLE.find((line) => line.tool === tool)?.summary ?? "";
}

function credits(n: number): string {
  return `${n} ${n === 1 ? "credit" : "credits"}`;
}

/**
 * What a tool costs, in a few words: "Free", "Preview", "From 2 credits", "2 credits per minute",
 * "6 credits per minute per language" (`short`, for badges: "2 credits / min", "1 credit / 500 chars").
 */
export function creditLabel(tool: Pick<Tool, "tier" | "status" | "creditCost" | "creditPer">, short = false): string {
  if (tool.status === "soon") return "Preview";
  if (tool.tier === "free") return "Free";
  if (tool.creditCost === undefined) return "Credits";
  const amount = credits(tool.creditCost);
  if (!tool.creditPer) return `From ${amount}`;
  if (!short) return `${amount} per ${tool.creditPer}`;
  return `${amount} / ${tool.creditPer === "500 characters" ? "500 chars" : "min"}`;
}

export const categories: Category[] = [
  {
    slug: "image",
    name: "Images",
    singular: "Image",
    title: "Image tools",
    description: "Convert, compress, resize and enhance images.",
    metaTitle: "Free Image Tools — Convert, Compress, Resize & Upscale",
    metaDescription:
      "Free online image tools for converting, compressing and resizing pictures. Browser tools need no upload or account; AI upscaling uses credits.",
    intro: [
      "Image tools that respect your files. Converters, compressors and resizers run in your browser, so your images never leave your device.",
      "For heavier jobs, the AI upscaler and background remover use credits. The exact cost is shown before you run them, and failed runs are refunded.",
    ],
    icon: ImageIcon,
    faq: [
      {
        q: "Are the image tools free?",
        a: "Most are. Converting, compressing and resizing images cost nothing and need no account. The AI upscaler and background remover use credits.",
      },
      {
        q: "Do my images get uploaded?",
        a: "Not for browser tools. They run on your device. AI tools upload a copy when you press run, and keep the result in your account for 24 hours.",
      },
      {
        q: "Which image formats are supported?",
        a: "JPG, PNG, WebP, HEIC, AVIF, SVG, TIFF, BMP, GIF and ICO. The free tools have no file size limit; very large images depend on your device's memory. The AI upscaler takes images up to 25 MB.",
      },
      {
        q: "Do I need an account?",
        a: "Only for credit tools. Free browser tools work immediately without signing in.",
      },
    ],
  },
  {
    slug: "document",
    name: "Documents",
    singular: "Document",
    title: "Document tools",
    description: "Edit, merge, split and convert PDFs, with AI for the hard parts.",
    metaTitle: "Free PDF Tools — Edit, Merge, Split & Convert Online",
    metaDescription:
      "Free online PDF tools to edit, merge, split, convert and OCR documents. Browser tools keep files on your device; only AI editing uses credits.",
    intro: [
      "Everyday PDF jobs without the bloat. Edit, merge, split and convert documents in your browser, with no account and no watermark.",
      "OCR is free and runs in your browser too. Only the AI PDF editor uses credits, because it needs server processing, and you always see the cost before a run.",
    ],
    icon: FileText,
    faq: [
      {
        q: "Are the PDF tools free?",
        a: "Editing, merging, splitting, converting and OCR are free. Only the AI PDF editor uses credits, because it runs on our servers.",
      },
      {
        q: "Are my documents uploaded?",
        a: "No. Editing, merging, splitting, converting and OCR run on your device. The AI editor is a preview for now and uploads nothing.",
      },
      {
        q: "Is there a file size limit?",
        a: "No. The free PDF tools have no limit on file size, pages or number of files. Very large files depend on your device's memory, because the work happens in your browser.",
      },
    ],
  },
  {
    slug: "audio",
    name: "Audio",
    singular: "Audio",
    title: "Audio tools",
    description: "Convert and trim audio, or turn speech into text and back.",
    metaTitle: "Free Audio Tools — Convert, Trim & Text to Speech",
    metaDescription:
      "Free online audio tools for converting and trimming files, plus AI text to speech and speech to text with clear credit pricing.",
    intro: [
      "Simple audio jobs in your browser: convert between common formats and trim a clip without installing anything.",
      "AI voice and transcription tools use credits because they rely on external models. Costs are visible before every run.",
    ],
    icon: AudioLines,
    faq: [
      {
        q: "Which audio tools are free?",
        a: "Converting and trimming are free and run in your browser. Text to speech, speech to text and vocal removal use credits.",
      },
      {
        q: "What audio formats are supported?",
        a: "MP3, WAV, M4A and OGG. Converting and trimming have no limit on file size or length; very long files depend on your device's memory. Speech to text and vocal removal take files up to 50 MB and 30 minutes.",
      },
      {
        q: "Can I use the tools on my phone?",
        a: "Yes. The workbench works on mobile browsers, though very large audio files may hit your device's memory limits.",
      },
    ],
  },
  {
    slug: "video",
    name: "Video",
    singular: "Video",
    title: "Video tools",
    description: "Translate spoken dialogue and dub videos in natural voices.",
    metaTitle: "AI Video Dubbing & Voice Translation Tools",
    metaDescription:
      "Translate and dub spoken videos with voice cloning, scene-timed pacing and ducked background ambience.",
    intro: [
      "Built for creators, educators and teams publishing across languages. Speech extraction and final video muxing happen locally in your browser so large MP4 files stay fast and private.",
      "Dialogue translation and neural dubbing run on cloud AI with transparent credit pricing, letting you review and refine every timestamped line before exporting.",
    ],
    icon: Video,
    faq: [
      {
        q: "Which video formats are supported?",
        a: "MP4, MOV, WebM and MKV videos, and common audio files, up to 2 GB and 2 hours long. Your browser takes the audio out, so the video itself is never uploaded.",
      },
      {
        q: "Can AI dubbing keep the original speaker's voice?",
        a: "Yes. Enable Match Original Speaker to automatically clone a clean speech sample from your video, or pick any curated studio voice instead.",
      },
      {
        q: "Does the original background music stay intact?",
        a: "Yes. Smart background ducking automatically lowers the original audio beneath dubbed lines while keeping music and ambience audible in between.",
      },
    ],
  },
];

export const tools: Tool[] = [
  {
    slug: "convert",
    category: "image",
    path: "/image/convert",
    name: "Image Converter",
    shortName: "Convert",
    h1: "Image Converter",
    tagline: "Turn JPG, PNG, HEIC, WebP or SVG into the format you need.",
    description:
      "Convert image formats in your browser with quality and background controls. Saves JPG, PNG, WebP, SVG, TIFF, BMP, ICO, TGA, GIF and EPS, plus AVIF where the browser can write it. Free, on-device and no sign-up.",
    keywords: [
      "image converter",
      "convert image online",
      "heic to jpg",
      "jpg to png",
      "png to webp",
      "webp to jpg",
      "svg to png",
      "batch image converter",
      "image to ico",
      "bmp converter",
    ],
    icon: ImageIcon,
    tier: "free",
    engine: "browser",
    status: "live",
    featured: true,
    limits: { formats: ["JPG", "PNG", "WebP", "AVIF", "HEIC", "SVG", "TIFF", "BMP", "ICO", "TGA", "GIF", "EPS"] },
    resumeBehavior: "auto",
    seo: {
      title: "Image Converter — JPG, PNG, WebP, HEIC & AVIF Free",
      metaDescription:
        "Convert JPG, PNG, WebP, AVIF, HEIC, SVG, BMP and ICO in your browser, one image or a whole batch. No file size limit. Free, private, no sign-up.",
      howItWorks: [
        "Choose one image or drop a whole batch (JPG, PNG, WebP, AVIF, HEIC, SVG, BMP, ICO).",
        "Pick your target format, adjust quality, customize background color or resize as needed.",
        "Download individual converted files or click 'Download all as ZIP'. Nothing ever leaves your device.",
      ],
      benefits: [
        "Runs entirely in your browser — your images stay 100% private and are never uploaded.",
        "Batch conversion with ZIP export keeps one clean output per input with original dimensions.",
        "Includes HEIC iPhone photo decoding, vector SVG rendering, and favicon ICO generation.",
      ],
      faq: [
        {
          q: "Is this image converter free to use?",
          a: "Yes. Converting images is completely free, with no account, no watermark and no daily limit.",
        },
        {
          q: "Which image formats can I convert between?",
          a: "You can convert between JPG, PNG, WebP, AVIF, HEIC, SVG, GIF, BMP and ICO.",
        },
        {
          q: "Is there a file size limit?",
          a: "No. There is no limit on file size or on how many images you add. Everything runs on your device, so very large images depend on how much memory it has.",
        },
        {
          q: "Can I convert HEIC photos from my iPhone or iPad?",
          a: "Yes! Just drop your .HEIC or .HEIF photos. They are decoded directly in your browser without uploading to any server.",
        },
        {
          q: "Do my images get uploaded to a server?",
          a: "No. The entire conversion engine runs in your browser using Canvas, WebCodecs and client decoders. Your files never leave your device.",
        },
        {
          q: "Can I batch convert multiple images and download as ZIP?",
          a: "Yes. Add as many images as you like. Once converted, click 'Download all as ZIP' to download them all in a single compressed file, or download each file separately.",
        },
        {
          q: "How do quality controls work?",
          a: "For lossy formats like JPG, WebP and AVIF, you can dial in quality from 1% to 100% using presets or the slider. For WebP and AVIF, you can also enable lossless mode. PNG, BMP and ICO are lossless.",
        },
        {
          q: "What happens to transparent backgrounds when converting to JPG?",
          a: "Since JPG and standard BMP do not support transparency, transparent areas are cleanly composited over your choice of background color (white, black, or custom color). PNG, WebP, AVIF and ICO retain full alpha transparency.",
        },
        {
          q: "Can I resize images during conversion?",
          a: "Yes. You can keep original dimensions, scale down by percentage (75%, 50%, 25%), or set a maximum width/height limit (like 1920px or 1280px) to optimize files for web use.",
        },
      ],
      related: ["compress", "resize", "to-pdf", "upscaler"],
    },
  },
  {
    slug: "compress",
    category: "image",
    path: "/image/compress",
    name: "Image Compressor",
    shortName: "Compress",
    h1: "Image Compressor",
    tagline: "Shrink images to an exact size or a percentage.",
    description:
      "Reduce JPG, PNG and WebP file sizes with quality, percentage and target-size controls.",
    keywords: [
      "image compressor",
      "compress image online",
      "reduce image size",
      "compress image to 100kb",
      "compress jpg",
      "compress png",
      "compress webp",
    ],
    icon: Minimize2,
    tier: "free",
    engine: "browser",
    status: "live",
    featured: true,
    limits: { formats: ["JPG", "PNG", "WebP"] },
    resumeBehavior: "auto",
    seo: {
      title: "Compress Image Online Free — JPG, PNG & WebP",
      metaDescription:
        "Compress JPG, PNG and WebP images in your browser. Set a quality level, an exact final size or a percentage cut. Free, private and no file size limit.",
      howItWorks: [
        "Add one image or a batch. Every file is previewed locally and never uploaded.",
        "Pick a quality level, a percentage cut, or type the exact final size you need.",
        "Compare the estimated size for each image, then download the compressed result.",
      ],
      benefits: [
        "Target-size mode tunes quality until each image fits an exact limit such as 100 KB.",
        "Batch as many images as you like with one set of controls and a per-file estimate.",
        "Runs on your device, with no account, no watermark and no upload.",
      ],
      faq: [
        {
          q: "How do I compress an image to 100 KB?",
          a: "Choose Target size, enter 100 KB, and the estimate updates instantly. Quality — and dimensions, if you allow it — are tuned until the image fits. If the target needs extreme compression, the workspace warns you before you run it.",
        },
        {
          q: "What is percentage compression?",
          a: "Percent mode cuts a fixed share of the file size, for example 70%, so every image in a batch loses the same proportion. Quality mode instead picks a quality level and reports the resulting size.",
        },
        {
          q: "Will compressing reduce image quality?",
          a: "Yes. Smaller files carry less detail. For photos, roughly 70–80% is hard to spot at normal size. Use the high-detail band for screenshots and product shots, and keep PNG when you need lossless output.",
        },
        {
          q: "Can I compress several images at once?",
          a: "Yes. Add as many JPG, PNG or WebP files as you like, set one goal, and compare the estimated size for each image before compressing.",
        },
        {
          q: "Is there a file size limit?",
          a: "No. There is no limit on file size or on how many images you add. Everything runs on your device, so very large images depend on how much memory it has.",
        },
        {
          q: "Does the compressor change image dimensions?",
          a: "Only when you choose a max dimension. By default the original width and height are kept. Downscaling is the fastest way to cut size when a target is very small.",
        },
        {
          q: "Which format gives the smallest file?",
          a: "AVIF is usually smallest, WebP is close and faster to encode, and JPG is the most compatible. PNG is lossless, so photos often get larger — use it for graphics and transparency.",
        },
        {
          q: "Why does the estimate say no saving?",
          a: "The file may already be well compressed, or you chose a lossless format. Keep “Never enlarge the file” on so the original is returned instead of a larger output.",
        },
        {
          q: "Are my images uploaded?",
          a: "No. Compression is designed to run in your browser, so images stay on your device and never reach a server.",
        },
      ],
      related: ["convert", "resize", "upscaler"],
    },
  },
  {
    slug: "resize",
    category: "image",
    path: "/image/resize",
    name: "Resize & Crop",
    shortName: "Resize",
    h1: "Resize & Crop",
    tagline: "Resize or crop images to exact dimensions.",
    description:
      "Set precise pixels, lock aspect ratios and crop with presets — all on your device.",
    keywords: [
      "resize image",
      "crop image online",
      "resize image to 1080x1080",
      "crop image to 4:5",
      "resize and crop",
      "change image dimensions",
    ],
    icon: Crop,
    tier: "free",
    engine: "browser",
    status: "live",
    limits: { formats: ["JPG", "PNG", "WebP"] },
    resumeBehavior: "auto",
    seo: {
      title: "Resize & Crop Images Online — Exact Dimensions",
      metaDescription:
        "Resize and crop images to exact dimensions in your browser. Lock aspect ratios, scale by percentage, rotate, flip and pad. Free, private and no sign-up.",
      howItWorks: [
        "Add a JPG, PNG or WebP image. It is read locally and never uploaded.",
        "Set exact pixels, scale by a percentage, or draw a crop with a fixed ratio or free-form handles.",
        "Rotate, flip or pad the image if needed, then download the resized result.",
      ],
      benefits: [
        "Lock the aspect ratio and type one dimension — the other follows automatically.",
        "Crop by dragging the box and its handles, with square, portrait, wide and story ratios.",
        "Runs on your device with no account, no watermark and no upload.",
      ],
      faq: [
        {
          q: "How do I resize an image to exact pixels?",
          a: "Choose Dimensions, type the width and height in pixels, and the output summary updates instantly. Keep the link on to preserve the aspect ratio, or turn it off to stretch freely.",
        },
        {
          q: "Will resizing change the aspect ratio?",
          a: "Not when the link is on — the second dimension follows the first. With the link off, the image is scaled to the exact width and height you enter, which can distort it.",
        },
        {
          q: "How do I crop an image to a square or 4:5?",
          a: "Switch to Crop, pick a ratio such as 1:1 or 4:5, and drag the crop box into place. Corner handles resize with the ratio locked. Choose Free when you want to drag any edge to any size.",
        },
        {
          q: "Can I crop to a free-form size?",
          a: "Yes. Choose Free in Crop mode and drag any edge or corner of the crop box. Free-form crops are not constrained, and the output dimensions follow the box exactly.",
        },
        {
          q: "Can I enlarge an image?",
          a: "Yes. Turn off “Never upscale” and enter a larger size or percentage. Enlarging interpolates pixels, so fine detail is estimated rather than recovered. Use the AI upscaler when you need real detail.",
        },
        {
          q: "Does resizing reduce the file size?",
          a: "Usually. Fewer pixels carry less data, and choosing WebP or lowering the quality reduces it further. The workspace shows an estimate before you export.",
        },
        {
          q: "Can I rotate or flip an image?",
          a: "Yes. Rotate in 90° steps and flip horizontally or vertically from the resize studio. Transforms are previewed live and reset with one click.",
        },
        {
          q: "Is there a file size limit?",
          a: "No. Add images of any size, as many as you like. Everything runs on your device, so very large images depend on how much memory it has.",
        },
        {
          q: "Are my images uploaded?",
          a: "No. Resizing and cropping are designed to run in your browser, so images stay on your device.",
        },
      ],
      related: ["convert", "compress", "to-pdf"],
    },
  },
  {
    slug: "to-pdf",
    category: "image",
    path: "/image/to-pdf",
    name: "Image to PDF",
    shortName: "To PDF",
    h1: "Image to PDF",
    tagline: "Turn one or more images into a clean PDF.",
    description:
      "Arrange JPG, PNG and WebP images into one PDF with page sizes, margins and order.",
    keywords: [
      "image to pdf",
      "jpg to pdf",
      "png to pdf",
      "convert images to pdf",
      "photos to pdf",
      "images to pdf online",
    ],
    icon: FileImage,
    tier: "free",
    engine: "browser",
    status: "live",
    limits: { formats: ["JPG", "PNG", "WebP"] },
    resumeBehavior: "auto",
    seo: {
      title: "Image to PDF — Convert JPG & PNG to PDF Free",
      metaDescription:
        "Turn JPG, PNG and WebP images into one PDF in your browser. Set page size, orientation, margins and order. Free, private, any number of pages and no watermark.",
      howItWorks: [
        "Add one or more JPG, PNG or WebP images. They stay on your device.",
        "Choose the paper size, orientation, margins and how each image fits the page.",
        "Reorder the pages, add page numbers, and download the finished PDF.",
      ],
      benefits: [
        "Put photos, scans and screenshots into one ordered document in a single pass.",
        "A4, Letter, A5, Legal or a page that matches each image, with a printable margin.",
        "No account, no watermark and no upload — the document is assembled locally.",
      ],
      faq: [
        {
          q: "How do I turn images into a PDF?",
          a: "Add your JPG, PNG or WebP images, choose the page size and margins, then create the PDF. The studio previews every page before export.",
        },
        {
          q: "Can I put several images in one PDF?",
          a: "Yes. Add as many images as you like, reorder them, and export the set as a single PDF with one page per image.",
        },
        {
          q: "Is there a size or page limit?",
          a: "No. There is no limit on file size or on the number of pages. Everything runs on your device, so very large images depend on how much memory it has.",
        },
        {
          q: "Which page sizes are supported?",
          a: "A4, US Letter, A5 and Legal, plus a Fit image option that makes each page match the image dimensions. Orientation can be automatic, portrait or landscape.",
        },
        {
          q: "Can I change the page order?",
          a: "Yes. Move any page earlier or later from the preview, or reverse the whole document in one click before creating the PDF.",
        },
        {
          q: "Will converting to PDF reduce image quality?",
          a: "The quality control sets how images are re-encoded inside the PDF. Keep it high for photos and print; lower it when the document needs to stay small. You can also turn optimization off to keep the original data.",
        },
        {
          q: "What happens to transparent PNGs?",
          a: "PDF pages are opaque, so transparency is filled with the page background you choose — white by default, with cream and charcoal alternatives.",
        },
        {
          q: "Can I add page numbers?",
          a: "Yes. Turn on page numbers in Advanced and each page gets a small sequential number when the document is generated.",
        },
        {
          q: "Are my images uploaded?",
          a: "No. The PDF builder is designed to run in your browser, so the images stay on your device.",
        },
      ],
      related: ["convert", "compress", "resize"],
    },
  },
  {
    slug: "upscaler",
    category: "image",
    path: "/image/upscaler",
    name: "Image Upscaler",
    shortName: "Upscale",
    h1: "Image Upscaler",
    tagline: "Enlarge images 2× or 4× with AI, keeping edges and detail sharp.",
    description:
      "Async GPU image super-resolution with 4x-UltraSharpV2 Lite (FP16) or Pro SeedVR2-3B (FP8), split/loupe comparison, and 24-hour cloud vault retention.",
    keywords: ["image upscaler", "upscale image", "ai image upscaler", "4x image"],
    icon: Sparkles,
    tier: "credits",
    creditCost: PRICE.upscaleFrom,
    engine: "api",
    status: "live",
    featured: true,
    limits: { maxSizeMB: 25, formats: ["JPG", "PNG", "WebP"] },
    resumeBehavior: "auto",
    seo: {
      title: "Free Image Upscaler — Upscale Images 2× or 4× Online",
      metaDescription:
        `Upscale images 2× or 4× with AI, with face restore and denoise. From ${PRICE.upscaleFrom} credits per image, clear pricing and no watermark. Up to 25 MB per image.`,
      howItWorks: [
        "Add a JPG, PNG or WebP image. It stays in this browser until you run it.",
        "Pick 2× or 4×, a detail model and enhancements such as face restore.",
        "Sign in, run the upscale, and download the larger file. Failed runs are refunded.",
      ],
      benefits: [
        "2× or 4× detail recovery with separate controls for faces, noise and sharpness.",
        `The exact cost is shown before sign-in: ${PRICE.upscaleFrom} to ${PRICE.upscaleTop} credits per image, no watermark.`,
        "Private cloud processing. Results stay in your account for 24 hours, then they are deleted.",
      ],
      faq: [
        {
          q: "How much does the image upscaler cost?",
          a: `It depends on the size of the result. ${priceSummary("upscale")} A 1000 × 750 photo upscaled 2× with Fast costs ${credits(PRICE.upscaleExample)}. ${FREE_OFFER.sentence} The cost is shown under the run button before any upload.`,
        },
        {
          q: "How large can I upscale an image?",
          a: "Choose 2× or 4× on JPG, PNG, WebP, AVIF or HEIC files up to 25 MB. Results go up to about 4K (4,400 px on the longest side): a 4× run turns a 1000 × 750 image into 4000 × 3000.",
        },
        {
          q: "Which detail model should I use?",
          a: "Photo is the balanced default for portraits and everyday photography. Illustration keeps flat colours and clean lines, while Product protects labels and hard packaging edges.",
        },
        {
          q: "Is my image uploaded before I sign in?",
          a: "No. The image stays in your browser while you configure the upscale and sign in. It uploads only when the run starts, and is kept in your account for 24 hours so you can compare and download again.",
        },
        {
          q: "Do I need an account to use the upscaler?",
          a: "Yes, because AI runs use credits and cloud processing. Sign-in happens when you click the run button; your file and settings are preserved.",
        },
        {
          q: "Will AI upscaling add detail that was not there?",
          a: "The model reconstructs plausible detail from the source rather than inventing a new scene. Check the result before using it for critical work, especially on small text and faces.",
        },
        {
          q: "Which output formats are supported?",
          a: "PNG, WebP and JPG. PNG is the safest default for detail and transparency; JPG is smaller but flattens transparency.",
        },
      ],
      related: ["remove-background", "compress", "convert"],
    },
  },
  {
    slug: "remove-background",
    category: "image",
    path: "/image/remove-background",
    name: "Background Remover",
    shortName: "Remove BG",
    h1: "Background Remover",
    tagline: "Clean cut-outs from a single upload.",
    description: "Remove the background from product shots, portraits and more.",
    keywords: ["background remover", "remove background from image", "transparent png"],
    icon: Eraser,
    tier: "credits",
    engine: "api",
    status: "soon",
    limits: { maxSizeMB: 25, formats: ["JPG", "PNG", "WebP"] },
    resumeBehavior: "auto",
    seo: {
      title: "Remove Image Background Online — Transparent PNG",
      metaDescription:
        "Remove the background from product shots, portraits and screenshots. Transparent PNG with edge refinement, clear pricing and no watermark.",
      howItWorks: [
        "Add an image; it stays in this browser until you run the cutout.",
        "Choose the subject type, edge feather and the background you want.",
        "Sign in, run the removal and download a transparent PNG. Failed runs are refunded.",
      ],
      benefits: [
        "Product, person and graphic modes with edge feathering and fine-detail preservation.",
        "Transparent, solid or custom-colour backgrounds, plus an optional drop shadow.",
        "A preview for now: every control works, nothing is uploaded and no credits are used.",
      ],
      faq: [
        {
          q: "How much does background removal cost?",
          a: `Nothing for now: it is a preview, so nothing is uploaded or charged. When it opens, its price shows on the run button before anything starts, and failed runs are refunded. ${FREE_OFFER.sentence}`,
        },
        {
          q: "Which images work best?",
          a: "Products on a simple background, portraits and screenshots work best. Use Product for packaging, Person for hair and skin, and Graphic for logos and flat illustration.",
        },
        {
          q: "Do I get a transparent PNG?",
          a: "Yes. PNG and WebP keep the alpha channel. JPG cannot store transparency, so it fills the cut-out with the background colour you choose.",
        },
        {
          q: "Can I change the background?",
          a: "Yes. Keep it transparent, fill it with white, black or a custom colour, and optionally add a soft drop shadow around the subject.",
        },
        {
          q: "Is the image uploaded before I sign in?",
          a: "No. The tool is a preview for now, so the file never leaves your browser.",
        },
        {
          q: "Can it keep hair and fine edges?",
          a: "Turn on Hair & fine detail and raise the edge feather for softer transitions. Feather at 0 for hard product edges and around 2–4 px for portraits.",
        },
        {
          q: "Do I need an account?",
          a: "Only for the AI cutout. The free image tools work without an account; this one requests sign-in at the run step and preserves your file.",
        },
      ],
      related: ["upscaler", "compress", "convert"],
    },
  },
  {
    slug: "edit-pdf",
    category: "document",
    path: "/document/edit-pdf",
    name: "Edit PDF",
    shortName: "Edit",
    h1: "Edit PDF",
    tagline: "Change the text, pictures and pages.",
    description: "Change the text, pictures and pages of a PDF, right on the page.",
    keywords: ["edit pdf", "pdf editor", "change text in pdf", "sign pdf", "add image to pdf", "add pages to pdf", "delete pdf page"],
    icon: FilePenLine,
    tier: "free",
    engine: "browser",
    status: "live",
    featured: true,
    limits: { formats: ["PDF", "DOCX", "DOC", "ODT", "RTF", "PPTX", "XLSX", "TXT", "HTML", "JPG", "PNG"] },
    resumeBehavior: "auto",
    seo: {
      title: "Edit PDF Online Free — Change Text, Images & Pages",
      metaDescription:
        "Free PDF editor in your browser. Change text, add images, sign, fill forms, and add, reorder or delete pages. No upload, no sign-up.",
      howItWorks: [
        "Drop a PDF on the page. It opens on your device, with every page ready to edit.",
        "Click text to change it, drag things to move them, and add pictures, signatures, shapes, links or more pages.",
        "Download the edited PDF. There is no watermark, and nothing was uploaded.",
      ],
      benefits: [
        "Edits the real text of the page, in the document's own font where the font allows it.",
        "Add blank pages, drop in other PDFs or photos, and reorder, rotate, duplicate or delete pages.",
        "Text you delete is taken out of the file, not just covered.",
      ],
      faq: [
        {
          q: "Is the PDF editor free?",
          a: "Yes. Every part of it is free, with no account and no watermark.",
        },
        {
          q: "Are my files uploaded?",
          a: "No. The PDF is opened, edited and saved inside your browser. Signatures you keep are stored in this browser only.",
        },
        {
          q: "Which fonts can I use?",
          a: "The fonts inside your PDF, nineteen open font families, or a TTF or OTF file of your own. If a PDF font is missing a letter you type, the closest match draws that letter.",
        },
        {
          q: "Can I edit a scanned PDF?",
          a: "The text in a scan is part of a picture, so it cannot be changed as text. You can erase areas and type over them, sign, mark up the page and change its pages.",
        },
        {
          q: "Which files can I open and save?",
          a: "Open PDF, Word (DOCX and DOC), ODT, RTF, PowerPoint, Excel, ODS, CSV, text, Markdown, HTML, EPUB and pictures. Save as PDF, Word, ODT, RTF, PowerPoint, Excel, HTML, Markdown or text, or each page as a PNG, JPG or WebP picture.",
        },
        {
          q: "What about protected PDFs?",
          a: "If a PDF needs a password to open or to change, you are asked for it, and it is checked on your device. When you download, you can lock the new file with a password of your own.",
        },
        {
          q: "Is there a size limit?",
          a: "No. Open files of any size and length: pages are drawn only when you reach them. Very large files depend on your device's memory, because the editing happens in your browser. A very long spreadsheet opens as many rows as this device can lay out and says how many more there are.",
        },
      ],
      related: ["merge-pdf", "split-pdf", "pdf-to-jpg"],
    },
  },
  {
    slug: "merge-pdf",
    category: "document",
    path: "/document/merge-pdf",
    name: "Merge PDF",
    shortName: "Merge",
    h1: "Merge PDF",
    tagline: "Combine PDFs in the order you choose.",
    description: "Put multiple PDFs together into one clean document.",
    keywords: ["merge pdf", "combine pdf files", "join pdf online"],
    icon: Layers,
    tier: "free",
    engine: "browser",
    status: "live",
    featured: true,
    limits: { formats: ["PDF"] },
    resumeBehavior: "auto",
    seo: {
      title: "Merge PDF Files Online Free — Combine PDFs in Seconds",
      metaDescription:
        "Merge multiple PDF files into one document in your browser. Reorder files, keep page ranges, add bookmarks and page numbers. Free, private and no sign-up.",
      howItWorks: [
        "Add two or more PDFs, or a single file you want to reorganise. Every file is read in your browser.",
        "Drag documents into order, pick page ranges, rotate pages and set bookmarks, numbering or document details.",
        "Merge, preview the finished file page by page, then download it with no watermark.",
      ],
      benefits: [
        "Assembled on your device, so documents never leave your browser.",
        "Keep exact page ranges, rotate pages and add a bookmark per document.",
        "Preview the merged PDF page by page before you download it.",
      ],
      faq: [
        {
          q: "Is Merge PDF free?",
          a: "Yes. Merging, page selection, rotation, page numbers and bookmarks are free and unlimited, with no account required.",
        },
        {
          q: "Are my files uploaded?",
          a: "No. Each PDF is read and assembled inside your browser. Nothing is sent to a server, and the merged file is created locally.",
        },
        {
          q: "Can I merge only some pages?",
          a: "Yes. Expand any document to keep a range like 1-3, 6, or use the odd and even shortcuts. Rotation is set per document as well.",
        },
        {
          q: "Does it add a watermark?",
          a: "No watermarks and no branding pages. The output contains only the pages you selected.",
        },
        {
          q: "Does merging reduce quality?",
          a: "No. Pages are copied rather than re-rendered, so text, images and links stay exactly as they were. Optimize only restructures the file to trim overhead.",
        },
        {
          q: "Is there a size limit?",
          a: "No. Merge as many PDFs and pages as you like, of any size. Very large merges depend on your device's memory, because the work happens in your browser.",
        },
      ],
      related: ["split-pdf", "pdf-to-jpg", "ocr"],
    },
  },
  {
    slug: "split-pdf",
    category: "document",
    path: "/document/split-pdf",
    name: "Split PDF",
    shortName: "Split",
    h1: "Split PDF",
    tagline: "Split a PDF into pages or ranges.",
    description: "Extract pages or break a large PDF into smaller files.",
    keywords: ["split pdf", "extract pdf pages", "separate pdf"],
    icon: Scissors,
    tier: "free",
    engine: "browser",
    status: "live",
    featured: true,
    limits: { formats: ["PDF"] },
    resumeBehavior: "auto",
    seo: {
      title: "Split PDF Online Free — Extract Pages from a PDF",
      metaDescription:
        "Split a PDF into separate files or extract page ranges in your browser. Pick pages on real thumbnails, split every N pages or by odd and even. Free and private.",
      howItWorks: [
        "Add a PDF. Its pages are read and drawn as thumbnails in your browser.",
        "Click the pages to keep, type ranges like 1-3, 6, or split the whole file every N pages.",
        "Split, then download one PDF or a ZIP with every part.",
      ],
      benefits: [
        "Pages are copied, not re-rendered, so text, links and image quality stay intact.",
        "Three ways to split: picked pages, even chunks, or odd and even sides.",
        "Runs on your device with no account, no upload and no watermark.",
      ],
      faq: [
        {
          q: "Is Split PDF free?",
          a: "Yes. Extracting pages and splitting a document are free and unlimited, with no account.",
        },
        {
          q: "Is my PDF uploaded?",
          a: "No. The file is opened and split inside your browser, and the new PDFs are created on your device.",
        },
        {
          q: "How do I extract just a few pages?",
          a: "Choose Extract pages, then click the thumbnails or type ranges such as 1-3, 6. Turn on One file per page to save each picked page separately.",
        },
        {
          q: "Can I split a PDF into single pages?",
          a: "Yes. Choose Split every N pages and set it to 1. You get one PDF per page in a single ZIP.",
        },
        {
          q: "Does splitting reduce quality?",
          a: "No. Pages are copied as they are, so nothing is recompressed.",
        },
        {
          q: "Can I split a password-protected PDF?",
          a: "Not directly. Remove the password first, then add the file again.",
        },
        {
          q: "Is there a size limit?",
          a: "No. Split PDFs of any size and length, into as many files as you need. Very large files depend on your device's memory, because the work happens in your browser.",
        },
      ],
      related: ["merge-pdf", "pdf-to-jpg", "ocr"],
    },
  },
  {
    slug: "pdf-to-jpg",
    category: "document",
    path: "/document/pdf-to-jpg",
    name: "PDF to JPG",
    shortName: "PDF to JPG",
    h1: "PDF to JPG",
    tagline: "Turn PDF pages into JPG, PNG or WebP images.",
    description: "Export selected PDF pages as high-quality JPG images.",
    keywords: ["pdf to jpg", "pdf to image", "convert pdf to jpeg"],
    icon: FileImage,
    tier: "free",
    engine: "browser",
    status: "live",
    limits: { formats: ["PDF"] },
    resumeBehavior: "auto",
    seo: {
      title: "PDF to JPG — Convert PDF Pages to Images Free",
      metaDescription:
        "Convert PDF pages into JPG, PNG or WebP images in your browser at up to 300 DPI. Pick pages, download one image or a ZIP. Free, private and no sign-up.",
      howItWorks: [
        "Add a PDF. Every page appears as a thumbnail, all selected by default.",
        "Choose JPG, PNG or WebP, a resolution from 72 to 300 DPI, and the pages you want.",
        "Convert, preview the images, then download one file or a ZIP.",
      ],
      benefits: [
        "Screen, standard and print resolutions, with the exact pixel size shown before you run.",
        "Transparent PNG and WebP output, plus an option to trim empty page margins.",
        "Runs on your device with no account, no upload and no watermark.",
      ],
      faq: [
        {
          q: "Is PDF to JPG free?",
          a: "Yes. Converting PDF pages to images is free and unlimited, with no account.",
        },
        {
          q: "Is my PDF uploaded?",
          a: "No. Pages are rendered inside your browser and the images are created on your device.",
        },
        {
          q: "Which resolution should I choose?",
          a: "Standard (150 DPI) suits sharing and slides. Use Print (300 DPI) for paper or zooming in, and Screen (72 DPI) for the smallest files.",
        },
        {
          q: "Can I convert only some pages?",
          a: "Yes. Click thumbnails to include or skip pages, or type ranges such as 1-3, 6.",
        },
        {
          q: "JPG, PNG or WebP?",
          a: "JPG works everywhere. PNG is lossless and keeps text crisp. WebP gives the smallest files and supports transparency.",
        },
        {
          q: "How do I download every page at once?",
          a: "When more than one page is converted, the download button saves all images in a single ZIP. Each image can also be saved on its own.",
        },
        {
          q: "Is there a size limit?",
          a: "No. Convert PDFs of any size, and as many pages as you like. Very large files depend on your device's memory, because the pages are drawn in your browser.",
        },
      ],
      related: ["merge-pdf", "split-pdf", "ocr"],
    },
  },
  {
    slug: "ocr",
    category: "document",
    path: "/document/ocr",
    name: "OCR",
    shortName: "OCR",
    h1: "OCR",
    tagline: "Make a scanned PDF searchable, or copy its text.",
    description: "Make scanned PDFs searchable, or copy the text out of them.",
    keywords: ["ocr online", "searchable pdf", "make pdf searchable", "image to text", "scan to text", "pdf ocr"],
    icon: ScanText,
    tier: "free",
    engine: "browser",
    status: "live",
    limits: { formats: ["JPG", "PNG", "PDF"] },
    resumeBehavior: "auto",
    seo: {
      title: "OCR PDF Online — Make Scans Searchable or Copy Text",
      metaDescription:
        "Turn a scanned PDF or photo into a searchable PDF with selectable text, or copy the plain text out of it. Free, and it runs in your browser.",
      howItWorks: [
        "Drop a scanned PDF, a photo or a screenshot (JPG, PNG or WebP).",
        "Choose a searchable PDF or plain text, and the language of the pages.",
        "Download the PDF with its new text, or copy the words and paste them anywhere.",
      ],
      benefits: [
        "The searchable PDF looks the same as your scan: the text sits unseen over the words.",
        "Crooked, sideways and upside-down pages are read too.",
        "The reading runs on your device, so the file itself is not uploaded.",
      ],
      faq: [
        {
          q: "Can I make a PDF searchable?",
          a: "Yes. Choose Searchable PDF. The pages keep their look, and the words on them can be searched, selected and copied in any PDF reader.",
        },
        {
          q: "Is my document uploaded?",
          a: "No. The text reader downloads to your browser once and reads the pages on your device, so the file stays with you.",
        },
        {
          q: "Which languages can it read?",
          a: "English, Hindi, Marathi, Nepali, Sanskrit, Tamil, Telugu, French, German, Spanish, Portuguese, Italian and other languages in Latin letters, Russian, Chinese, Japanese and Korean.",
        },
        {
          q: "How do I get the most accurate text?",
          a: "Use a sharp, well-lit scan and choose the language of the page. Blurred or very faint print and handwriting can still come out wrong, so check important figures.",
        },
      ],
      related: ["edit-pdf", "pdf-to-jpg", "merge-pdf"],
    },
  },
  {
    slug: "ai-editor",
    category: "document",
    path: "/document/ai-editor",
    name: "AI PDF Editor",
    shortName: "AI Editor",
    h1: "AI PDF Editor",
    tagline: "Edit PDF text by describing the change you want.",
    description: "Rewrite clauses, fix details and update text inside a PDF.",
    keywords: ["ai pdf editor", "edit pdf with ai", "change pdf text"],
    icon: FilePenLine,
    tier: "credits",
    engine: "api",
    status: "soon",
    limits: { maxSizeMB: 25, formats: ["PDF"], maxPages: 50 },
    resumeBehavior: "auto",
    seo: {
      title: "AI PDF Editor — Edit Text Inside a PDF",
      metaDescription:
        "Edit text in a PDF by describing the change you want. Clear credit pricing and automatic refunds on failure.",
      howItWorks: [],
      benefits: [],
      faq: [],
      related: ["ocr", "merge-pdf", "split-pdf"],
    },
  },
  {
    slug: "convert",
    category: "audio",
    path: "/audio/convert",
    name: "Audio Converter",
    shortName: "Convert",
    h1: "Audio Converter",
    tagline: "Turn MP3, WAV, M4A or OGG into the one you need.",
    description:
      "Preview the waveform and control bitrate, sample rate and channels in the browser.",
    keywords: ["audio converter", "mp3 to wav", "wav to mp3", "m4a converter", "ogg converter"],
    icon: AudioLines,
    tier: "free",
    engine: "browser",
    status: "live",
    limits: { formats: ["MP3", "WAV", "M4A", "OGG"] },
    resumeBehavior: "auto",
    seo: {
      title: "Audio Converter — Convert MP3, WAV, M4A & OGG Free",
      metaDescription:
        "Convert MP3, WAV, M4A and OGG in your browser. Preview the waveform and choose bitrate, sample rate and channels. Free, private, no file size limit.",
      howItWorks: [
        "Drop an MP3, WAV, M4A or OGG file. The waveform and player load locally.",
        "Pick the output format, bitrate, sample rate and channel mode.",
        "Play the source, check the estimated size, then download the converted file.",
      ],
      benefits: [
        "A real waveform player with scrubbing, so you can check the file before converting.",
        "Bitrate, sample rate and channel controls with a live size estimate.",
        "Runs on your device with no account, no upload and no watermark.",
      ],
      faq: [
        {
          q: "How do I convert an audio file?",
          a: "Choose an MP3, WAV, M4A or OGG file, set the output format and quality in the right rail, then select Convert audio. The original waveform is previewed before export.",
        },
        {
          q: "Which audio formats are supported?",
          a: "MP3, WAV, M4A and OGG, with no limit on file size or length. Very long files take longer and depend on your device's memory, because the work happens in your browser. WAV is lossless; the other formats use the bitrate you choose.",
        },
        {
          q: "Will converting reduce audio quality?",
          a: "MP3, M4A and OGG are lossy, so lower bitrates remove detail. WAV keeps the full PCM signal. Start at 192 kbps for speech and 256–320 kbps for music.",
        },
        {
          q: "Can I change the sample rate and channels?",
          a: "Yes. Choose 22.05, 44.1, 48 or 96 kHz and switch between stereo and mono. Mono is useful for voice recordings and smaller files.",
        },
        {
          q: "Are my audio files uploaded?",
          a: "No. Playback, waveform analysis and conversion all run in your browser. The audio engine downloads once on first use, and your audio never leaves your device.",
        },
        {
          q: "Does it work on my phone?",
          a: "Yes. The player and controls are responsive, and the waveform can be scrubbed with touch or a mouse.",
        },
      ],
      related: ["trim", "text-to-speech", "speech-to-text"],
    },
  },
  {
    slug: "trim",
    category: "audio",
    path: "/audio/trim",
    name: "Audio Trimmer",
    shortName: "Trim",
    h1: "Audio Trimmer",
    tagline: "Cut a clip to the exact moment.",
    description: "Drag a waveform selection, preview the loop and add fades.",
    keywords: ["audio trimmer", "trim mp3", "cut audio online", "trim wav", "fade audio"],
    icon: Scissors,
    tier: "free",
    engine: "browser",
    status: "live",
    limits: { formats: ["MP3", "WAV", "M4A", "OGG"] },
    resumeBehavior: "auto",
    seo: {
      title: "Audio Trimmer — Cut MP3 & WAV Clips Online Free",
      metaDescription:
        "Trim MP3, WAV, M4A and OGG audio in your browser. Drag the waveform selection, preview the loop and add fades. Free, private, any length.",
      howItWorks: [
        "Drop an audio file and let the real waveform load.",
        "Drag the two selection handles, or type exact start and end times.",
        "Preview the loop, add fades and export the trimmed clip.",
      ],
      benefits: [
        "A draggable waveform selection instead of typing blind timecodes.",
        "Loop preview, start and end time fields, and fade in/out control.",
        "Runs on your device with no account, no upload and no watermark.",
      ],
      faq: [
        {
          q: "How do I trim an audio file?",
          a: "Load a clip, drag the two orange handles across the waveform, and press play to preview the selection on loop. Enter exact times in the fields if you need precision.",
        },
        {
          q: "Does trimming re-encode the audio?",
          a: "The cut lands on the exact sample either way. A WAV trimmed to WAV keeps the original sound exactly, apart from any fades you add. MP3, M4A and OGG results are encoded once, at the bitrate you choose.",
        },
        {
          q: "Can I add fade in and fade out?",
          a: "Yes. Set each fade from 0 to 3 seconds. Fades are applied inside the selection so both ends end cleanly.",
        },
        {
          q: "Which formats can I trim?",
          a: "MP3, WAV, M4A and OGG of any size or length. Very long recordings depend on your device's memory, because the work happens in your browser. Choose MP3, WAV, M4A or OGG for the trimmed output.",
        },
        {
          q: "Is my audio uploaded?",
          a: "No. Everything runs on your device. The audio engine downloads once on first use, and your audio never leaves your device.",
        },
        {
          q: "Can I trim on my phone?",
          a: "Yes. The selection handles are touch targets, and the rest of the studio stacks below the player.",
        },
      ],
      related: ["convert", "text-to-speech", "speech-to-text"],
    },
  },
  {
    slug: "text-to-speech",
    category: "audio",
    path: "/audio/text-to-speech",
    name: "Text to Speech",
    shortName: "Text to speech",
    h1: "Text to Speech",
    tagline: "Turn text into natural-sounding voiceovers.",
    description: "Pick a voice, tune pace and pitch, and export MP3 or WAV.",
    keywords: ["text to speech", "tts online", "ai voice generator", "voiceover", "ai voice"],
    icon: Type,
    tier: "credits",
    creditCost: PRICE.ttsPerBlock,
    creditPer: "500 characters",
    engine: "api",
    status: "live",
    featured: true,
    limits: { formats: ["TXT"], maxChars: 10000 },
    resumeBehavior: "auto",
    seo: {
      title: "Free Text to Speech — Natural AI Voices Online",
      metaDescription:
        `Turn text into natural speech with AI voices. Tune pace and pitch, preview in the browser and download MP3 or WAV. ${credits(PRICE.ttsPerBlock)} per 500 characters.`,
      howItWorks: [
        "Paste your script, or load the sample to hear the flow.",
        "Choose a voice, language and style, then tune speed and pitch.",
        "Sign in and generate the voiceover. The exact credit cost is shown first.",
      ],
      benefits: [
        "23 voices with language, style, pace and pitch controls.",
        "Play a sample of any voice before spending a credit, or clone your own.",
        "MP3 or lossless WAV output with a live character count and cost estimate.",
      ],
      faq: [
        {
          q: "How much does text to speech cost?",
          a: `${priceSummary("tts")}. A 1,200-character script costs ${credits(PRICE.ttsExample)}. The current script's cost is shown before sign-in; failed runs are refunded.`,
        },
        {
          q: "Can I preview the voice before paying?",
          a: "Yes. Every voice has a sample you can play for free. Your own script is spoken when you run the tool.",
        },
        {
          q: "Which languages and voices are available?",
          a: "English (US and UK), Hindi, Spanish and French, with 23 built-in voices. You can also clone a voice from a short recording.",
        },
        {
          q: "How many characters can I generate?",
          a: "Up to 10,000 characters per run. Longer scripts can be split into sections; each run shows its exact cost first.",
        },
        {
          q: "What output formats are supported?",
          a: "MP3 at 128, 192 or 320 kbps, or lossless WAV. Metadata can be kept so the title and voice name travel with the file.",
        },
        {
          q: "Is my script uploaded before I sign in?",
          a: "No. The script stays in your browser while you configure the voice. It is sent only when the run starts, and the finished audio is kept in your account for 24 hours.",
        },
        {
          q: "Can I use the audio commercially?",
          a: "You are responsible for having the rights to the script and for how the audio is used. Keep a copy of the generated file and follow the terms of service.",
        },
      ],
      related: ["speech-to-text", "trim", "convert"],
    },
  },
  {
    slug: "speech-to-text",
    category: "audio",
    path: "/audio/speech-to-text",
    name: "Speech to Text",
    shortName: "Speech to text",
    h1: "Speech to Text",
    tagline: "Turn a recording into text, with speakers and timestamps.",
    description: "Timestamps, speaker labels and TXT, SRT or VTT export.",
    keywords: ["speech to text", "audio transcription", "transcribe mp3", "whisper online", "srt generator"],
    icon: Mic,
    tier: "credits",
    creditCost: PRICE.sttPerMinute,
    creditPer: "minute",
    engine: "api",
    status: "live",
    featured: true,
    limits: { maxSizeMB: 50, formats: ["MP3", "WAV", "M4A", "OGG"], maxDurationMin: 30 },
    resumeBehavior: "auto",
    seo: {
      title: "Speech to Text — Transcribe Audio Online",
      metaDescription:
        `Transcribe audio with AI. Add timestamps and speaker labels, then export TXT, SRT or VTT. ${credits(PRICE.sttPerMinute)} per started minute, no subscription.`,
      howItWorks: [
        "Add an audio file. The waveform and duration load locally.",
        "Choose the language, model, timestamps and speaker labels.",
        "Sign in and transcribe. Edit the result, then download TXT, SRT or VTT.",
      ],
      benefits: [
        "Word-level timestamps and speaker labels for interviews and meetings.",
        "Editable transcript output in TXT, SRT or VTT format.",
        `Clear pricing at ${credits(PRICE.sttPerMinute)} per started minute, with failed runs refunded.`,
      ],
      faq: [
        {
          q: "How much does transcription cost?",
          a: `${credits(PRICE.sttPerMinute)} per started minute, with a minimum of ${credits(PRICE.sttPerMinute)} per run. A 90-second clip costs ${credits(PRICE.sttExample)}. An estimate (≈) appears before sign-in; the server measures the file again when it runs.`,
        },
        {
          q: "Which formats and limits are supported?",
          a: "MP3, WAV, M4A and OGG, up to 50 MB and 30 minutes per file. Longer recordings can be split into parts.",
        },
        {
          q: "Can I get timestamps and speaker labels?",
          a: "Yes. Turn on timestamps for timecoded lines and speaker labels to separate voices. SRT and VTT always include timestamps.",
        },
        {
          q: "What can I export?",
          a: "TXT for plain transcript text, SRT for video subtitles, or VTT for the web. The transcript stays editable before download.",
        },
        {
          q: "Which languages are supported?",
          a: "Auto-detect plus English, Hindi, Spanish and French. More languages can be added with the transcription engine.",
        },
        {
          q: "Is my audio uploaded?",
          a: "Yes, when you run it. The audio goes to our server, which sends it to Deepgram to make the transcript. Our server does not keep the file.",
        },
        {
          q: "How accurate is the transcript?",
          a: "Accuracy is strongest on clear speech with little background noise. Choose the Precise model for accents, calls or noisy recordings, and review names and numbers.",
        },
      ],
      related: ["text-to-speech", "trim", "vocal-remover"],
    },
  },
  {
    slug: "vocal-remover",
    category: "audio",
    path: "/audio/vocal-remover",
    name: "Vocal Remover",
    shortName: "Vocal remover",
    h1: "Vocal Remover",
    tagline: "Split a song into clean vocals and an instrumental.",
    description:
      "Async BS-RoFormer ViperX & MDX-Net stem separation with phase-locked Mute/Solo mixer, custom WAV mixdown, and 24-hour cloud vault retention.",
    keywords: ["vocal remover", "remove vocals from song", "instrumental maker", "stem separation", "karaoke maker"],
    icon: Music,
    tier: "credits",
    creditCost: PRICE.vocalPerMinute,
    creditPer: "minute",
    engine: "worker",
    status: "live",
    featured: true,
    limits: { maxSizeMB: 50, formats: ["MP3", "WAV", "M4A", "OGG"], maxDurationMin: 30 },
    resumeBehavior: "auto",
    seo: {
      title: "Vocal Remover — Instrumental & Acapella Online",
      metaDescription:
        `Separate vocals and instrumentals with AI, rebalance them in a mixer, then download WAV or MP3 files. ${credits(PRICE.vocalPerMinute)} per started minute, no subscription.`,
      howItWorks: [
        "Add a song or recording. The waveform and duration load locally.",
        "Ask for both stems, or only the vocals or the instrumental.",
        "Sign in and run the separation, then download each stem.",
      ],
      benefits: [
        "Vocals and instrumental stems for karaoke, covers and practice.",
        "A mixer with mute, solo and volume for each stem, and a WAV of your own mix.",
        `WAV or MP3 output, at ${credits(PRICE.vocalPerMinute)} per started minute of the track.`,
      ],
      faq: [
        {
          q: "How much does vocal removal cost?",
          a: `${credits(PRICE.vocalPerMinute)} per started minute, with a minimum of ${credits(PRICE.vocalPerMinute)}, for tracks up to 30 minutes long. A 3½-minute song costs ${credits(PRICE.vocalExample)}. An estimate (≈) is shown before sign-in; the server measures the track again when it runs.`,
        },
        {
          q: "What do I get back?",
          a: "Two tracks, the vocals and the instrumental, or just the one you ask for. Play them together in the mixer, change the balance and export it.",
        },
        {
          q: "Which formats and limits are supported?",
          a: "MP3, WAV, M4A and OGG uploads up to 50 MB and 30 minutes. Stems download as lossless WAV or compressed MP3.",
        },
        {
          q: "Can I keep backing vocals in the instrumental?",
          a: "Use Keep backing vocals to include harmonies in the vocal stem; turn it off for a cleaner karaoke track. The exact result depends on the mix.",
        },
        {
          q: "Does separation always sound perfect?",
          a: "AI separation is very good on clear mixes but can leave artefacts on dense or live recordings. Preview each stem with mute and solo before using it.",
        },
        {
          q: "Is my track uploaded before I sign in?",
          a: "No. The file stays in your browser while you configure the stems. It uploads only when the run starts, and the stems are kept in your account for 24 hours.",
        },
        {
          q: "Can I use the stems commercially?",
          a: "You are responsible for holding the rights to the source recording and for how the separated stems are used.",
        },
      ],
      related: ["trim", "convert", "speech-to-text"],
    },
  },
  {
    slug: "dubbing",
    category: "video",
    path: "/video/dubbing",
    name: "AI Dubbing Studio",
    shortName: "AI Dubbing",
    h1: "AI Video & Audio Dubbing",
    tagline: "Dub a video or audio file into another language, up to 2 hours long.",
    description: "Transcribe, translate and dub a video or audio file. The video stays on your device; only its audio is sent.",
    keywords: [
      "video dubbing",
      "ai video translator",
      "translate video audio",
      "dub video another language",
      "voice clone video dubbing",
      "dual audio video dubbing",
    ],
    icon: Video,
    tier: "credits",
    creditCost: PRICE.dubPerMinute,
    creditPer: "minute per language",
    engine: "worker",
    status: "live",
    featured: true,
    limits: {
      maxSizeMB: 2048,
      formats: ["MP4", "MOV", "WebM", "MKV", "MP3", "WAV", "M4A"],
      maxDurationMin: 120,
    },
    resumeBehavior: "confirm",
    seo: {
      title: "AI Video Dubbing — Translate & Dub Videos Online",
      metaDescription:
        "Dub videos into Hindi, Spanish, French, German, Japanese and more, keeping the speaker's own voice. Get MP4 with new audio tracks and SRT subtitles.",
      howItWorks: [
        "Add a video or audio file, up to 2 hours long. Your browser takes the audio out of it, so the video itself is never uploaded.",
        "The speech is transcribed and translated into lines you can edit. About 20 seconds of clear speech becomes the voice sample, or you upload your own.",
        "Download the dubbed MP3 and the subtitles, or press Add to video to put both back on your video in the browser.",
      ],
      benefits: [
        "Only the audio is uploaded, never the multi-gigabyte video.",
        "The dub keeps the original speaker’s voice, or a voice you upload, or one of 23 ready-made voices.",
        "Add to video checks that the lengths match, and can keep both audio tracks with switchable or burned-in subtitles.",
      ],
      faq: [
        {
          q: "How much does dubbing cost and what is the maximum duration?",
          a: `Dubbing costs ${credits(PRICE.dubPerMinute)} per started minute for each language, for video or audio files up to 2 hours long. Each language is charged on its own, so a language that fails gives its credits back. Reading and editing the script first costs ${credits(PRICE.dubScriptPerMinute)} per started minute. Changing lines afterwards: ${DUB_REVOICE_PRICE}. Taking the audio out of your video happens in the browser and is free.`,
        },
        {
          q: "Are my large video files uploaded to the server?",
          a: "No. Your browser takes the audio track out and only that is uploaded. Adding the dub back to the video later also runs in your browser.",
        },
        {
          q: "Can I keep both the original audio and the dubbed audio in my final video?",
          a: "Yes. In Add to video you can keep both audio tracks and switch between them in your player, lay the dub over a quieter original, or replace the original. Subtitles can be original, translated or both.",
        },
        {
          q: "How does voice cloning pick the right speaker sample?",
          a: "It looks for about 20 seconds of one person speaking clearly, instead of taking whatever plays at the start. You can listen to the sample, pick a different line, or upload your own clip.",
        },
        {
          q: "Can I add a saved dub to my video later?",
          a: "Yes, for 24 hours. Press Add to video on any dub in the list, choose the original video, and the lengths are checked before the tracks are added.",
        },
      ],
      related: [],
    },
  },
];

export function getCategory(slug: string): Category | undefined {
  return categories.find((category) => category.slug === slug);
}

export function getTool(category: string, slug: string): Tool | undefined {
  return tools.find((tool) => tool.category === category && tool.slug === slug);
}

export function toolsForCategory(category: string): Tool[] {
  return tools.filter((tool) => tool.category === category);
}

export function getRelatedTools(tool: Tool): Tool[] {
  return tool.seo.related
    .map((slug) => tools.find((candidate) => candidate.category === tool.category && candidate.slug === slug))
    .filter((candidate): candidate is Tool => Boolean(candidate));
}

export const liveTools = tools.filter((tool) => tool.status === "live");
export const featuredTools = tools.filter((tool) => tool.featured);
