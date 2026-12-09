// Deploys out/ to Cloudflare with the token in .env.local (CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID).
// Run after `npm run build`:  node scripts/cf-deploy.mjs
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const env = { ...process.env };
for (const line of fs.readFileSync(path.join(root, ".env.local"), "utf8").split(/\r?\n/)) {
  const m = line.match(/^\s*(CLOUDFLARE_API_TOKEN|CLOUDFLARE_ACCOUNT_ID)\s*=\s*(.*)$/);
  if (m && !env[m[1]]) env[m[1]] = m[2].trim().replace(/^"|"$/g, "");
}
const r = spawnSync("npx", ["wrangler", "deploy", ...process.argv.slice(2)], { cwd: root, env, stdio: "inherit", shell: true });
process.exit(r.status ?? 1);
