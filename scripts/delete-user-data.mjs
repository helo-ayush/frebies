#!/usr/bin/env node
/**
 * Deletes one person's files from object storage (Tigris), for an account deletion request. Step 1 of
 * docs/data-deletion.md. A dry run by default: it lists what it found (counts and sizes) and deletes only with --yes.
 *
 *   node scripts/delete-user-data.mjs <user_id>           list what would be deleted
 *   node scripts/delete-user-data.mjs <user_id> --list    ... with every file name
 *   node scripts/delete-user-data.mjs <user_id> --yes     delete it, then check that nothing is left
 *   --env-file PATH                                       read the storage keys from this file (default .env.local)
 *
 * What belongs to a user (key layout of lib/storage/generation-store.ts and lib/video/dub-edit.ts):
 *   gen/<owner>/<tool>/<id>/<file>   every result a paid tool stored for them; <owner> is "user:<user id>" with
 *                                    anything but letters, digits, _ and - turned into _ (lib/auth/owner.ts)
 *   meta/<id>.json                   the record of each of those results (file name, settings, text preview);
 *                                    deleted only when it names this user as the owner
 *   dub-edit/<dub id>/...            the voice tracks and voice samples kept to change single lines of their dubs
 * Temporary files of a run that is still going (tmp/) carry no owner; the worker removes them when the run ends.
 *
 * Reads only the S3_* (or TIGRIS_* / R2_*) storage settings, the way lib/storage/r2-client.ts does, and never prints
 * them. Uses @aws-sdk/client-s3 from the repo's node_modules.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DeleteObjectsCommand, GetObjectCommand, HeadObjectCommand, ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const USER_ID_RE = /^user_[A-Za-z0-9]{1,60}$/;
/** Tool segments of the dubbing results; their ids are dub job ids, which name the dub-edit folders. */
const DUB_TOOLS = new Set(["video_dubbing", "video_dubbing-video"]);
const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

const USAGE = `Usage: node scripts/delete-user-data.mjs <user_id> [--list] [--yes] [--env-file PATH]

Lists every file the user has in storage (a dry run). Add --yes to delete them.`;

class CliError extends Error {
  constructor(message, exitCode = 1) {
    super(message);
    this.exitCode = exitCode;
  }
}
const fail = (message, exitCode = 1) => {
  throw new CliError(message, exitCode);
};

function parseArgs(argv) {
  const out = { _: [], yes: false, list: false, help: false, envFile: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--yes" || a === "-y") out.yes = true;
    else if (a === "--list") out.list = true;
    else if (a === "--help" || a === "-h") out.help = true;
    else if (a === "--env-file") out.envFile = argv[++i] ?? fail("--env-file needs a path.", 2);
    else if (a.startsWith("--env-file=")) out.envFile = a.slice("--env-file=".length);
    else if (a.startsWith("-")) fail(`Unknown option ${a}.\n${USAGE}`, 2);
    else out._.push(a);
  }
  return out;
}

function readEnvFile(file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
  const out = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let value = m[2];
    if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) value = value.slice(1, -1);
    else value = value.replace(/\s+#.*$/, "");
    out[m[1]] = value.trim();
  }
  return out;
}

/** The same settings and fallbacks as getR2Config() in lib/storage/r2-client.ts. */
function storageConfig(env) {
  const first = (...names) => {
    for (const n of names) {
      const v = (env[n] ?? "").trim();
      if (v) return v;
    }
    return "";
  };
  const accountId = first("R2_ACCOUNT_ID");
  const accessKeyId = first("S3_ACCESS_KEY_ID", "TIGRIS_ACCESS_KEY_ID", "R2_ACCESS_KEY_ID", "AWS_ACCESS_KEY_ID");
  const secretAccessKey = first("S3_SECRET_ACCESS_KEY", "TIGRIS_SECRET_ACCESS_KEY", "R2_SECRET_ACCESS_KEY", "AWS_SECRET_ACCESS_KEY");
  const bucket = first("S3_BUCKET_NAME", "TIGRIS_BUCKET_NAME", "R2_BUCKET_NAME");
  const explicitEndpoint = first("S3_ENDPOINT", "TIGRIS_ENDPOINT", "R2_ENDPOINT", "AWS_ENDPOINT_URL_S3", "AWS_ENDPOINT_URL").replace(/\/+$/, "");
  const tigris = Boolean(first("TIGRIS_ACCESS_KEY_ID", "TIGRIS_SECRET_ACCESS_KEY", "TIGRIS_BUCKET_NAME", "TIGRIS_ENDPOINT") || accessKeyId.startsWith("tid_"));
  const endpoint = explicitEndpoint || (accountId ? `https://${accountId}.r2.cloudflarestorage.com` : "") || (tigris ? "https://t3.storage.dev" : "");
  const region = first("S3_REGION", "R2_REGION", "AWS_REGION") || "auto";
  const pathStyle = first("S3_FORCE_PATH_STYLE", "R2_FORCE_PATH_STYLE").toLowerCase();
  const label = endpoint.includes("storage.dev") || endpoint.includes("tigris") ? "Tigris" : endpoint.includes("r2.cloudflarestorage.com") ? "Cloudflare R2" : "S3-compatible storage";
  return {
    configured: Boolean(endpoint && accessKeyId && secretAccessKey && bucket),
    label,
    bucket,
    client: () =>
      new S3Client({
        region,
        endpoint,
        forcePathStyle: pathStyle === "1" || pathStyle === "true",
        credentials: { accessKeyId, secretAccessKey },
        // As lib/storage/r2-client.ts: no extra checksum headers that Tigris / S3-compatible stores may refuse.
        requestChecksumCalculation: "WHEN_REQUIRED",
        responseChecksumValidation: "WHEN_REQUIRED",
      }),
  };
}

/** toSafeOwnerSegment() of lib/auth/owner.ts for "user:<id>". */
const ownerSegment = (userId) => `user:${userId}`.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 80);

const statusOf = (err) => err?.$metadata?.httpStatusCode;
const isMissing = (err) => err?.name === "NoSuchKey" || err?.name === "NotFound" || statusOf(err) === 404;

/** Storage errors in plain words, without request details. */
function storageProblem(err, doing) {
  const status = statusOf(err);
  if (err?.name === "InvalidAccessKeyId" || err?.name === "SignatureDoesNotMatch" || status === 403) {
    return `Storage refused the keys in .env.local while ${doing} (${err?.name ?? status}). Nothing was deleted by this step.`;
  }
  if (err?.name === "NoSuchBucket") return `The bucket in .env.local does not exist (while ${doing}).`;
  return `Storage did not answer properly while ${doing}: ${err?.name ?? "error"}${status ? ` ${status}` : ""}. Try again in a minute.`;
}

async function listAll(s3, bucket, prefix) {
  const out = [];
  let token;
  do {
    let res;
    try {
      res = await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token, MaxKeys: 1000 }));
    } catch (err) {
      fail(storageProblem(err, `listing ${prefix}`));
    }
    for (const o of res.Contents ?? []) if (o.Key) out.push({ key: o.Key, size: Number(o.Size ?? 0) });
    token = res.IsTruncated ? res.NextContinuationToken : undefined;
  } while (token);
  return out;
}

/** A meta record, or null when it does not exist. */
async function readMeta(s3, bucket, key) {
  try {
    const res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    const text = await res.Body.transformToString("utf8");
    let record = null;
    try {
      record = JSON.parse(text);
    } catch {
      record = null;
    }
    return { size: Number(res.ContentLength ?? Buffer.byteLength(text)), record };
  } catch (err) {
    if (isMissing(err)) return null;
    fail(storageProblem(err, `reading ${key}`));
  }
}

async function exists(s3, bucket, key) {
  try {
    await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    return true;
  } catch (err) {
    if (isMissing(err)) return false;
    fail(storageProblem(err, `checking ${key}`));
  }
}

function size(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

const sum = (items) => items.reduce((n, o) => n + o.size, 0);
const files = (n) => `${n} ${n === 1 ? "file" : "files"}`;

/** Everything of this user: results, their records, and the dub editing files. */
async function findUserObjects(s3, bucket, userId) {
  const owner = ownerSegment(userId);
  const prefix = `gen/${owner}/`;
  const results = await listAll(s3, bucket, prefix);
  const ids = new Map(); // id -> tool segment
  for (const o of results) {
    const [, , tool, id] = o.key.split("/");
    if (tool && id) ids.set(id, tool);
  }
  const metas = [];
  const skipped = [];
  const dubJobs = new Set();
  for (const [id, tool] of ids) {
    const key = `meta/${id}.json`;
    const meta = await readMeta(s3, bucket, key);
    if (meta) {
      const rec = meta.record;
      const mine = rec && (rec.ownerId === `user:${userId}` || (typeof rec.storageKey === "string" && rec.storageKey.startsWith(prefix)));
      if (mine) {
        metas.push({ key, size: meta.size });
        const parent = rec?.meta?.parentDubJobId;
        if (typeof parent === "string" && SAFE_ID_RE.test(parent)) dubJobs.add(parent);
      } else skipped.push(key);
    }
    if (DUB_TOOLS.has(tool)) dubJobs.add(tool === "video_dubbing-video" ? id.replace(/_mp4$/, "") : id);
  }
  const dubFiles = [];
  for (const job of dubJobs) {
    if (!SAFE_ID_RE.test(job)) continue;
    dubFiles.push(...(await listAll(s3, bucket, `dub-edit/${job}/`)));
  }
  return { owner, prefix, results, metas, dubFiles, dubJobs: [...dubJobs], skipped };
}

function report(found, { list }) {
  const byTool = new Map();
  for (const o of found.results) {
    const tool = o.key.split("/")[2] ?? "?";
    const t = byTool.get(tool) ?? { count: 0, size: 0 };
    t.count += 1;
    t.size += o.size;
    byTool.set(tool, t);
  }
  const lines = [];
  lines.push(`  Results                ${files(found.results.length).padEnd(10)} ${size(sum(found.results))}`);
  for (const [tool, t] of [...byTool].sort()) lines.push(`    ${tool.padEnd(20)} ${files(t.count).padEnd(10)} ${size(t.size)}`);
  lines.push(`  Their records (meta)   ${files(found.metas.length).padEnd(10)} ${size(sum(found.metas))}`);
  lines.push(`  Dub editing files      ${files(found.dubFiles.length).padEnd(10)} ${size(sum(found.dubFiles))}${found.dubJobs.length ? `  (${found.dubJobs.length} ${found.dubJobs.length === 1 ? "dub" : "dubs"})` : ""}`);
  const all = [...found.results, ...found.metas, ...found.dubFiles];
  lines.push(`  Total                  ${files(all.length).padEnd(10)} ${size(sum(all))}`);
  const n = found.skipped.length;
  if (n) lines.push(`  (${n} ${n === 1 ? "record under meta/ has" : "records under meta/ have"} the id of one of their results but another owner: left alone)`);
  console.log(lines.join("\n"));
  if (list && all.length) console.log(`\n${all.map((o) => `  ${o.key}  ${size(o.size)}`).join("\n")}`);
  return all;
}

async function deleteKeys(s3, bucket, keys) {
  let deleted = 0;
  const errors = [];
  for (let i = 0; i < keys.length; i += 1000) {
    const chunk = keys.slice(i, i + 1000);
    let res;
    try {
      res = await s3.send(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: chunk.map((Key) => ({ Key })), Quiet: true } }));
    } catch (err) {
      fail(`${storageProblem(err, "deleting")}\n${deleted} of ${keys.length} files were deleted before that. Run the command again to finish.`);
    }
    const failed = res.Errors ?? [];
    errors.push(...failed);
    deleted += chunk.length - failed.length;
  }
  return { deleted, errors };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(USAGE);
    return;
  }
  const userId = args._[0];
  if (args._.length !== 1 || !userId) fail(USAGE, 2);
  if (!USER_ID_RE.test(userId)) fail(`"${userId}" is not a Clerk user id (user_ followed by letters and digits).`, 2);

  const envFile = path.resolve(args.envFile ?? path.join(REPO, ".env.local"));
  const fileEnv = readEnvFile(envFile);
  if (!fileEnv) fail(`Can't read ${envFile}.`, 2);
  const cfg = storageConfig(fileEnv);
  if (!cfg.configured) fail(`Storage is not set up in ${path.basename(envFile)} (S3_ENDPOINT, S3_BUCKET_NAME, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY).`);
  const s3 = cfg.client();

  console.log(`${cfg.label}: the files of ${userId}`);
  const found = await findUserObjects(s3, cfg.bucket, userId);
  const all = report(found, { list: args.list });
  if (all.length === 0) {
    console.log("\nNothing stored for this user. Nothing to delete.");
    return;
  }
  if (!args.yes) {
    console.log(`\nDry run: nothing was deleted. To delete these ${files(all.length)}, run the same command with --yes.`);
    return;
  }

  // Records and dub editing files first, results last: the results are what links the rest to this person, so if
  // anything in the first step fails they stay, and running the command again finds everything again.
  const first = await deleteKeys(s3, cfg.bucket, [...found.dubFiles, ...found.metas].map((o) => o.key));
  const second = first.errors.length === 0 ? await deleteKeys(s3, cfg.bucket, found.results.map((o) => o.key)) : { deleted: 0, errors: [] };
  const deleted = first.deleted + second.deleted;
  const errors = [...first.errors, ...second.errors];
  console.log(`\nDeleted ${deleted === all.length ? `${files(deleted)} (${size(sum(all))})` : `${deleted} of ${files(all.length)}`}.`);
  if (errors.length) {
    const codes = [...new Set(errors.map((e) => e.Code ?? "error"))].join(", ");
    console.log(`${files(errors.length)} could not be deleted (${codes})${first.errors.length ? "; their results were kept so that the next run finds everything again" : ""}.`);
  }
  // Check: nothing left under their folder, in their dubs' folders, or of their records.
  const leftResults = await listAll(s3, cfg.bucket, found.prefix);
  const leftDub = [];
  for (const job of found.dubJobs) if (SAFE_ID_RE.test(job)) leftDub.push(...(await listAll(s3, cfg.bucket, `dub-edit/${job}/`)));
  let leftMeta = 0;
  for (const m of found.metas) if (await exists(s3, cfg.bucket, m.key)) leftMeta += 1;
  const left = leftResults.length + leftDub.length + leftMeta;
  if (left === 0) console.log("Checked: nothing of theirs is left in storage.");
  else {
    const newResults = first.errors.length === 0 && leftResults.length > 0;
    console.log(`Still there: ${files(left)}.${newResults ? " New results appeared meanwhile: are they still using a paid tool?" : ""} Run the command again.`);
    process.exitCode = 1;
  }
  if (errors.length) process.exitCode = 1;
}

main().catch((err) => {
  if (err instanceof CliError) {
    console.error(err.message);
    process.exitCode = err.exitCode;
  } else {
    console.error(`Something went wrong: ${err?.name ?? "error"}${err?.message ? `: ${err.message}` : ""}`);
    process.exitCode = 1;
  }
});
