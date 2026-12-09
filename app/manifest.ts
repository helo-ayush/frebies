import type { MetadataRoute } from "next";
import { HOME_DESCRIPTION } from "@/lib/seo/metadata";

export const dynamic = "force-static";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "frebies: free online tools",
    short_name: "frebies",
    description: HOME_DESCRIPTION,
    start_url: "/",
    display: "standalone",
    background_color: "#e9e9e6",
    theme_color: "#e9e9e6",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
