import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));

/**
 * The site is exported as plain files (out/) and served by Cloudflare. Everything that needs a server
 * (sign-in checks, jobs, saved files) is on the Hugging Face worker; see lib/worker/client.ts.
 * @type {import('next').NextConfig}
 */
const nextConfig = {
  reactStrictMode: true,
  output: "export",
  images: { unoptimized: true },
  turbopack: { root },
};

export default nextConfig;
