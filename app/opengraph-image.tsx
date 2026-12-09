import { OG_CONTENT_TYPE, OG_SIZE, ogImage } from "@/lib/seo/og-card";

export const alt = "frebies: free online PDF, image, audio and video tools";
export const size = OG_SIZE;
export const contentType = OG_CONTENT_TYPE;
export const dynamic = "force-static";

export default function Image() {
  return ogImage({
    eyebrow: "Free online tools",
    title: "Every tool you need, mostly free",
    subtitle: "Edit, merge and split PDFs. Convert, compress and upscale images. Trim audio, dub video.",
    badge: "No sign-up, no watermark",
  });
}
