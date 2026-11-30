import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  serverExternalPackages: ["ffmpeg-static", "onnxruntime-node"],
  outputFileTracingIncludes: {
    "/api/**": ["./node_modules/ffmpeg-static/**/*"],
  },
  turbopack: { root },
  experimental: {
    proxyClientMaxBodySize: "120mb",
  },
  // Allow WASM files to be served with correct MIME type and COOP/COEP headers
  // required for SharedArrayBuffer used by onnxruntime-web SIMD threads.
  async headers() {
    return [
      {
        source: "/ort-wasm/:path*",
        headers: [
          { key: "Cross-Origin-Opener-Policy",   value: "same-origin" },
          { key: "Cross-Origin-Embedder-Policy",  value: "require-corp" },
          { key: "Cross-Origin-Resource-Policy",  value: "cross-origin" },
          { key: "Cache-Control",                 value: "public, max-age=31536000, immutable" },
        ],
      },
    ];
  },
  webpack(config, { isServer }) {
    if (!isServer) {
      // Let webpack handle .wasm files as assets (browser only)
      config.resolve.fallback = { ...config.resolve.fallback, fs: false };
    }
    return config;
  },
};

export default nextConfig;
