import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Readable } from "node:stream";
import { toSafeOwnerSegment } from "@/lib/auth/owner";
import { ClientError, tooLarge } from "@/lib/security/errors";
import {
  getR2Config,
  isOwnStorageUrl,
  r2CreateSignedDownloadUrl,
  r2CreateSignedUploadUrl,
  r2DeleteObjects,
  r2GetObjectBuffer,
  r2GetObjectStream,
  r2GetObjectText,
  r2ListObjects,
  r2PutObject,
} from "@/lib/storage/r2-client";
import { DEFAULT_GENERATION_TTL_HOURS, DEFAULT_GENERATION_TTL_MS } from "@/lib/storage/retention";

export type StorageProviderKind = "r2" | "local";

export type StoredGenerationRecord<TMeta = Record<string, unknown>> = {
  id: string;
  toolSlug: string;
  ownerId: string;
  fileName: string;
  mimeType: string;
  byteLength: number;
  storageProvider: StorageProviderKind;
  storageKey: string;
  metaKey: string;
  createdAt: number;
  completedAt: number;
  expiresAt: number;
  ttlMs: number;
  durationSeconds?: number | null;
  meta?: TMeta;
  /**
   * Saved while its paid run was still working (the id was withheld, see GenerationStore.withhold): the run
   * has not completed or been charged yet. Cleared, also in storage, when the run reveals it. A record still
   * marked when the worker starts belongs to a run that never completed: it is deleted then, never served.
   */
  pending?: true;
};

export type GenerationStorageStats = {
  provider: StorageProviderKind;
  bucketName: string | null;
  ttlHours: number;
  ttlMs: number;
  usedBytes: number;
  maxBytes: number;
  ownerMaxBytes: number | null;
  usedPercent: number;
  totalItems: number;
  ownerUsedBytes: number;
  ownerItems: number;
  evictedCount: number;
  expiredDeletedCount: number;
  lastEvictedAt: number | null;
};

export type SaveGenerationInput<TMeta = Record<string, unknown>> = {
  id: string;
  toolSlug: string;
  ownerId: string;
  fileName: string;
  mimeType: string;
  buffer: Buffer;
  createdAt?: number;
  completedAt?: number;
  ttlMs?: number;
  durationSeconds?: number | null;
  meta?: TMeta;
};

export type SaveGenerationResult<TMeta = Record<string, unknown>> = {
  record: StoredGenerationRecord<TMeta>;
  evictedIds: string[];
  expiredIds: string[];
};

/** A stored file opened for sending (see GenerationStore.openArtifactStream). */
export type ArtifactStream = {
  record: StoredGenerationRecord;
  /** 200: the whole file; 206: the byte range asked for; 416: that range starts past the end (no body). */
  status: 200 | 206 | 416;
  /** Bytes in `body`. */
  length: number;
  /** `bytes a-b/total` for a 206, `bytes *\/total` for a 416. */
  contentRange: string | null;
  body: Readable | null;
};

const STORE_REVISION = 2;
const DEFAULT_R2_MAX_BYTES = 9_500_000_000; // 9.5 GB safety headroom under 10 GB R2 tier
const DEFAULT_TIGRIS_MAX_BYTES = 4_700 * 1024 * 1024; // ~4.7 GB safety headroom under 5 GB Tigris free tier
const DEFAULT_OWNER_MAX_STORAGE_MB = 1024;
const LAZY_PRUNE_INTERVAL_MS = 30_000;
/** Files saved this recently are never removed to make room for someone else's. */
const FRESH_FILE_KEEP_MS = 15 * 60_000;
/** A withheld id stays withheld at most this much longer than a stored file can live. */
const WITHHOLD_SLACK_MS = 6 * 60 * 60_000;
/** Withheld ids kept in memory at most (expired ones go first, then the oldest). */
const MAX_WITHHELD_IDS = 50_000;

/** Thrown when the shared bucket is full of other people's files that are still inside their retention window. */
export const storageFull = () =>
  new ClientError(507, "STORAGE_FULL", "Storage is full right now. Please try again later.");

/**
 * Content types a stored file may carry. Anything else is stored as application/octet-stream, so a
 * file can never be served back as HTML, SVG or script.
 */
const STORED_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/bmp",
  "image/tiff",
  "image/avif",
  "image/heic",
  "image/heif",
  "audio/mpeg",
  "audio/wav",
  "audio/flac",
  "audio/ogg",
  "audio/opus",
  "audio/webm",
  "audio/mp4",
  "audio/aac",
  "video/mp4",
  "video/webm",
  "video/quicktime",
  "video/x-matroska",
  "video/ogg",
]);

const MIME_ALIASES: Record<string, string> = {
  "image/jpg": "image/jpeg",
  "image/pjpeg": "image/jpeg",
  "image/x-png": "image/png",
  "image/x-ms-bmp": "image/bmp",
  "audio/mp3": "audio/mpeg",
  "audio/mpeg3": "audio/mpeg",
  "audio/x-mp3": "audio/mpeg",
  "audio/x-mpeg": "audio/mpeg",
  "audio/x-wav": "audio/wav",
  "audio/wave": "audio/wav",
  "audio/vnd.wave": "audio/wav",
  "audio/x-pn-wav": "audio/wav",
  "audio/x-flac": "audio/flac",
  "audio/x-m4a": "audio/mp4",
  "audio/m4a": "audio/mp4",
  "audio/x-aac": "audio/aac",
  "audio/x-ogg": "audio/ogg",
  "video/x-m4v": "video/mp4",
  "video/mkv": "video/x-matroska",
};

export const FALLBACK_STORED_MIME_TYPE = "application/octet-stream";

/** Maps any client- or tool-supplied content type onto the stored allowlist. */
export function normalizeStoredMimeType(raw: string | null | undefined): string {
  const base = String(raw ?? "").split(";")[0].trim().toLowerCase();
  const mapped = MIME_ALIASES[base] ?? base;
  return STORED_MIME_TYPES.has(mapped) ? mapped : FALLBACK_STORED_MIME_TYPE;
}

function sanitizeSegment(raw: string, fallback = "item"): string {
  // Leading dots are dropped too, so a segment can never be "." or "..".
  return raw.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/^[_.]+|_+$/g, "").slice(0, 64) || fallback;
}

function resolveTtlHours(): number {
  const raw = Number.parseFloat(process.env.GENERATION_TTL_HOURS ?? "");
  if (Number.isFinite(raw) && raw > 0) {
    return raw;
  }
  return DEFAULT_GENERATION_TTL_HOURS;
}

function resolveTtlMs(): number {
  const hours = resolveTtlHours();
  return Math.max(60_000, Math.round(hours * 60 * 60 * 1000));
}

function resolveMaxStorageBytes(): number {
  const exactBytes = Number.parseInt(process.env.GENERATION_MAX_STORAGE_BYTES ?? "", 10);
  if (Number.isFinite(exactBytes) && exactBytes > 0) {
    return exactBytes;
  }
  const mbRaw =
    Number.parseFloat(process.env.GENERATION_MAX_STORAGE_MB ?? process.env.R2_MAX_STORAGE_MB ?? "");
  if (Number.isFinite(mbRaw) && mbRaw > 0) {
    return Math.round(mbRaw * 1024 * 1024);
  }
  const cfg = getR2Config();
  if (cfg.endpoint.includes("storage.dev") || cfg.endpoint.includes("tigris")) {
    return DEFAULT_TIGRIS_MAX_BYTES;
  }
  return DEFAULT_R2_MAX_BYTES;
}

/** Per-owner storage cap. Always on: GENERATION_OWNER_MAX_STORAGE_MB defaults to 1024 when unset or 0. */
function resolveOwnerMaxStorageBytes(): number {
  const exactBytes = Number.parseInt(process.env.GENERATION_OWNER_MAX_STORAGE_BYTES ?? "", 10);
  if (Number.isFinite(exactBytes) && exactBytes > 0) {
    return exactBytes;
  }
  const mbRaw = Number.parseFloat(process.env.GENERATION_OWNER_MAX_STORAGE_MB ?? "");
  if (Number.isFinite(mbRaw) && mbRaw > 0) {
    return Math.round(mbRaw * 1024 * 1024);
  }
  return DEFAULT_OWNER_MAX_STORAGE_MB * 1024 * 1024;
}

async function runWithConcurrency<T>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let cursor = 0;
  const count = Math.min(limit, items.length);
  const runners = Array.from({ length: count }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      await worker(items[idx]);
    }
  });
  await Promise.all(runners);
}

export class GenerationStore {
  public readonly revision = STORE_REVISION;

  private readonly localRoot: string;
  private activeProvider: StorageProviderKind | null = null;
  private initPromise: Promise<void> | null = null;
  private writeLock: Promise<void> = Promise.resolve();
  private lastLazyPruneAt = 0;

  private records = new Map<string, StoredGenerationRecord>();
  /** Ids that are not served right now (see withhold), with the time the mark lapses. */
  private readonly withheld = new Map<string, number>();
  private orphanR2Objects = new Map<string, { key: string; size: number; lastModified: number }>();
  private evictedCount = 0;
  private expiredDeletedCount = 0;
  private lastEvictedAt: number | null = null;
  private evictionListeners = new Set<(removedIds: string[], reason: "expired" | "quota") => void>();

  constructor() {
    this.localRoot = path.join(os.tmpdir(), "frebies-generations");
  }

  /**
   * Stops serving these ids at once, before anything is awaited: the results of a paid run that is still
   * saving them (the run calls `reveal` once it is done) or of a run that is being deleted. Reads (getRecord,
   * readArtifact, openArtifactStream, getSignedDownloadUrl, listGenerations) act as if the ids were not
   * stored; deleteGeneration still removes them. A mark ends with `reveal`, or a few hours after the longest a
   * stored file can live. A file saved under a withheld id is saved as `pending`, so the mark outlives a
   * restart: such a file is deleted when the worker starts again (see hydrateFromBackend).
   */
  public withhold(ids: ReadonlyArray<string | null | undefined>): void {
    const now = Date.now();
    const until = now + resolveTtlMs() + WITHHOLD_SLACK_MS;
    for (const id of ids) {
      if (!id) continue;
      this.withheld.delete(id);
      this.withheld.set(id, until);
    }
    if (this.withheld.size <= MAX_WITHHELD_IDS) return;
    for (const [id, at] of this.withheld) if (at <= now) this.withheld.delete(id);
    for (const id of this.withheld.keys()) {
      if (this.withheld.size <= Math.floor(MAX_WITHHELD_IDS * 0.9)) break;
      this.withheld.delete(id);
    }
  }

  /**
   * Serves these ids again: their run is done. They are served from now on; the returned promise settles once
   * their stored records lost the `pending` mark too, so a restart after that keeps them. Never rejects (a
   * failed write is logged: the file is then served until the worker restarts, and deleted at that start).
   * Runs await it before they are charged, so a restart can't leave a charged run without its result.
   */
  public reveal(ids: ReadonlyArray<string | null | undefined>): Promise<void> {
    const marked: string[] = [];
    for (const id of ids) {
      if (!id) continue;
      this.withheld.delete(id);
      const rec = this.records.get(id);
      if (rec?.pending) {
        const { pending: _pending, ...done } = rec;
        this.records.set(id, done);
        marked.push(id);
      }
    }
    if (marked.length === 0) return Promise.resolve();
    return this.withWriteLock(async () => {
      for (const id of marked) {
        // Deleted meanwhile (nothing to keep), or saved again under a new withhold: left as it is.
        const rec = this.records.get(id);
        if (!rec || rec.pending) continue;
        await this.writeRecordMeta(rec);
      }
    }).catch((err: unknown) => {
      console.warn(
        `[storage] could not mark ${marked.join(", ")} as done: ${err instanceof Error ? err.message.slice(0, 200) : String(err)}`,
      );
    });
  }

  /** True while `id` is withheld (see withhold). */
  public isWithheld(id: string): boolean {
    const until = this.withheld.get(id);
    if (until === undefined) return false;
    if (until > Date.now()) return true;
    this.withheld.delete(id);
    return false;
  }

  public onRemoved(listener: (removedIds: string[], reason: "expired" | "quota") => void): () => void {
    this.evictionListeners.add(listener);
    return () => {
      this.evictionListeners.delete(listener);
    };
  }

  private emitRemoved(ids: string[], reason: "expired" | "quota"): void {
    if (ids.length === 0) return;
    for (const listener of this.evictionListeners) {
      try {
        listener(ids, reason);
      } catch {
        // Ignore listener errors
      }
    }
  }

  private currentProvider(): StorageProviderKind {
    return getR2Config().configured ? "r2" : "local";
  }

  private withWriteLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.writeLock.then(fn, fn);
    this.writeLock = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  public async ensureInitialized(): Promise<void> {
    const desired = this.currentProvider();
    if (this.activeProvider && this.activeProvider !== desired) {
      this.records.clear();
      this.orphanR2Objects.clear();
      this.initPromise = null;
    }
    this.activeProvider = desired;

    if (!this.initPromise) {
      this.initPromise = this.hydrateFromBackend(desired).catch((err) => {
        this.initPromise = null;
        throw err;
      });
    }
    return this.initPromise;
  }

  private localMetaDir(): string {
    return path.join(this.localRoot, "meta");
  }

  private localArtifactPath(storageKey: string): string {
    const safeRel = storageKey.replace(/^\/+/, "").split("/").join(path.sep);
    return path.join(this.localRoot, safeRel);
  }

  private localMetaPath(metaKey: string): string {
    const fileName = path.basename(metaKey);
    return path.join(this.localMetaDir(), fileName);
  }

  /** Writes a record's metadata file again (where its provider keeps it). */
  private async writeRecordMeta(record: StoredGenerationRecord): Promise<void> {
    if (record.storageProvider === "r2") {
      await r2PutObject({
        key: record.metaKey,
        body: JSON.stringify(record),
        contentType: "application/json",
        cacheControl: "private, no-store",
      });
      return;
    }
    await fsp.writeFile(this.localMetaPath(record.metaKey), JSON.stringify(record), "utf-8");
  }

  /**
   * Loads what storage holds. Records saved for a run that never completed (`pending`: the worker stopped
   * while that run was still working) are deleted here, file and all: that run was never charged, so its
   * result is never served.
   */
  private async hydrateFromBackend(provider: StorageProviderKind): Promise<void> {
    const now = Date.now();
    const defaultTtlMs = resolveTtlMs();
    this.records.clear();
    this.orphanR2Objects.clear();
    let unfinished = 0;

    if (provider === "r2") {
      const [metaObjects, artifactObjects] = await Promise.all([
        r2ListObjects("meta/"),
        r2ListObjects("gen/"),
      ]);

      const artifactMap = new Map(artifactObjects.map((o) => [o.key, o]));
      const keysToDelete: string[] = [];
      const referencedArtifactKeys = new Set<string>();

      await runWithConcurrency(metaObjects, 8, async (metaObj) => {
        if (!metaObj.key.endsWith(".json")) return;
        try {
          const text = await r2GetObjectText(metaObj.key);
          if (!text) return;
          const parsed = JSON.parse(text) as StoredGenerationRecord;
          if (!parsed?.id || !parsed.storageKey) {
            keysToDelete.push(metaObj.key);
            return;
          }
          const artifact = artifactMap.get(parsed.storageKey);
          const expired = !parsed.expiresAt || parsed.expiresAt <= now;
          if (expired || !artifact || parsed.pending) {
            keysToDelete.push(metaObj.key);
            if (artifact) keysToDelete.push(parsed.storageKey);
            if (expired) this.expiredDeletedCount += 1;
            else if (parsed.pending) unfinished += 1;
            return;
          }
          referencedArtifactKeys.add(parsed.storageKey);
          this.records.set(parsed.id, {
            ...parsed,
            mimeType: normalizeStoredMimeType(parsed.mimeType),
            byteLength: artifact.size || parsed.byteLength,
            storageProvider: "r2",
          });
        } catch {
          // Ignore malformed JSON metadata
        }
      });

      for (const obj of artifactObjects) {
        if (referencedArtifactKeys.has(obj.key) || keysToDelete.includes(obj.key)) continue;
        if (obj.lastModified + defaultTtlMs <= now) {
          keysToDelete.push(obj.key);
          this.expiredDeletedCount += 1;
        } else {
          this.orphanR2Objects.set(obj.key, obj);
        }
      }

      if (keysToDelete.length > 0) {
        await r2DeleteObjects(keysToDelete).catch(() => {});
      }
      if (unfinished > 0) console.info(`[storage] deleted ${unfinished} result(s) of runs a restart cut short`);
      return;
    }

    // Local disk fallback mode
    await fsp.mkdir(this.localMetaDir(), { recursive: true });
    await fsp.mkdir(path.join(this.localRoot, "gen"), { recursive: true });
    const metaFiles = await fsp.readdir(this.localMetaDir()).catch(() => []);
    for (const file of metaFiles) {
      if (!file.endsWith(".json")) continue;
      const metaFull = path.join(this.localMetaDir(), file);
      try {
        const raw = await fsp.readFile(metaFull, "utf-8");
        const parsed = JSON.parse(raw) as StoredGenerationRecord;
        if (!parsed?.id || !parsed.storageKey) {
          await fsp.unlink(metaFull).catch(() => {});
          continue;
        }
        const artFull = this.localArtifactPath(parsed.storageKey);
        const expired = !parsed.expiresAt || parsed.expiresAt <= now;
        if (expired || parsed.pending) {
          await fsp.unlink(artFull).catch(() => {});
          await fsp.unlink(metaFull).catch(() => {});
          if (expired) this.expiredDeletedCount += 1;
          else unfinished += 1;
          continue;
        }
        const stat = await fsp.stat(artFull).catch(() => null);
        if (!stat) {
          await fsp.unlink(metaFull).catch(() => {});
          continue;
        }
        this.records.set(parsed.id, {
          ...parsed,
          mimeType: normalizeStoredMimeType(parsed.mimeType),
          byteLength: stat.size,
          storageProvider: "local",
        });
      } catch {
        // Ignore corrupt local file
      }
    }
    if (unfinished > 0) console.info(`[storage] deleted ${unfinished} result(s) of runs a restart cut short`);
  }

  private computeTotalUsedBytes(): number {
    let total = 0;
    for (const rec of this.records.values()) {
      total += rec.byteLength;
    }
    for (const orphan of this.orphanR2Objects.values()) {
      total += orphan.size;
    }
    return total;
  }

  private computeOwnerUsedBytes(ownerId: string): { bytes: number; count: number } {
    let bytes = 0;
    let count = 0;
    for (const rec of this.records.values()) {
      if (rec.ownerId === ownerId) {
        bytes += rec.byteLength;
        count += 1;
      }
    }
    return { bytes, count };
  }

  private async deleteBackendRecord(record: StoredGenerationRecord, keepKey?: string): Promise<void> {
    if (record.storageProvider === "r2") {
      await r2DeleteObjects([record.storageKey, record.metaKey].filter((key) => key !== keepKey)).catch(() => {});
      return;
    }
    if (record.storageKey !== keepKey) {
      await fsp.unlink(this.localArtifactPath(record.storageKey)).catch(() => {});
    }
    await fsp.unlink(this.localMetaPath(record.metaKey)).catch(() => {});
  }

  /**
   * Frees room for `incomingBytes` more bytes from `ownerId`, deciding everything before deleting anything.
   *
   * In order: the owner's own oldest files once they pass their per-owner cap; untracked leftovers (objects
   * with no record, e.g. from an interrupted upload); then, if the bucket is still full, the oldest files of
   * the owners who hold more of it than this owner will after the save, heaviest owner first. So a few
   * accounts filling the bucket can't lock everyone else out until their files expire: everybody can keep
   * about an equal share. Files saved in the last 15 minutes are never taken from others. If there is still
   * no room, the save fails with STORAGE_FULL and nothing has been deleted.
   */
  private async makeRoomLocked(params: {
    ownerId: string;
    incomingBytes: number;
    now: number;
    /** Existing record with the same id that the new file replaces. */
    replacing?: StoredGenerationRecord | null;
    /** Object that must survive (an already uploaded direct artifact). */
    keepKey?: string;
  }): Promise<string[]> {
    const { ownerId, incomingBytes, now, replacing, keepKey } = params;
    const maxBytes = resolveMaxStorageBytes();
    const ownerMaxBytes = resolveOwnerMaxStorageBytes();
    if (incomingBytes > maxBytes || incomingBytes > ownerMaxBytes) {
      throw tooLarge("This file is too large to keep.");
    }

    const ownerVictims: StoredGenerationRecord[] = [];
    const ownerQueue = Array.from(this.records.values())
      .filter((r) => r.ownerId === ownerId && r.id !== replacing?.id)
      .sort((a, b) => a.createdAt - b.createdAt || a.completedAt - b.completedAt || a.id.localeCompare(b.id));
    let ownerUsed = ownerQueue.reduce((sum, r) => sum + r.byteLength, 0);
    for (const victim of ownerQueue) {
      if (ownerUsed + incomingBytes <= ownerMaxBytes) break;
      ownerVictims.push(victim);
      ownerUsed -= victim.byteLength;
    }

    let totalUsed =
      this.computeTotalUsedBytes() -
      (replacing?.byteLength ?? 0) -
      ownerVictims.reduce((sum, r) => sum + r.byteLength, 0);
    const orphanVictims: { key: string; size: number }[] = [];
    if (totalUsed + incomingBytes > maxBytes) {
      const orphans = Array.from(this.orphanR2Objects.values()).sort(
        (a, b) => a.lastModified - b.lastModified || a.key.localeCompare(b.key),
      );
      for (const orphan of orphans) {
        if (totalUsed + incomingBytes <= maxBytes) break;
        if (orphan.key === keepKey) continue;
        orphanVictims.push(orphan);
        totalUsed -= orphan.size;
      }
    }
    const sharedVictims: StoredGenerationRecord[] = [];
    if (totalUsed + incomingBytes > maxBytes) {
      const saverAfter = ownerUsed + incomingBytes;
      const byOwner = new Map<string, { used: number; queue: StoredGenerationRecord[] }>();
      for (const rec of this.records.values()) {
        if (rec.ownerId === ownerId || rec.id === replacing?.id) continue;
        let entry = byOwner.get(rec.ownerId);
        if (!entry) {
          entry = { used: 0, queue: [] };
          byOwner.set(rec.ownerId, entry);
        }
        entry.used += rec.byteLength;
        const savedAt = Math.max(rec.createdAt, rec.completedAt);
        if (now - savedAt >= FRESH_FILE_KEEP_MS && rec.storageKey !== keepKey) entry.queue.push(rec);
      }
      for (const entry of byOwner.values()) {
        entry.queue.sort((a, b) => a.createdAt - b.createdAt || a.completedAt - b.completedAt || a.id.localeCompare(b.id));
      }
      while (totalUsed + incomingBytes > maxBytes) {
        let heaviest: { used: number; queue: StoredGenerationRecord[] } | null = null;
        for (const entry of byOwner.values()) {
          if (entry.queue.length === 0 || entry.used <= saverAfter) continue;
          if (!heaviest || entry.used > heaviest.used) heaviest = entry;
        }
        if (!heaviest) break;
        const victim = heaviest.queue.shift()!;
        sharedVictims.push(victim);
        heaviest.used -= victim.byteLength;
        totalUsed -= victim.byteLength;
      }
    }
    if (totalUsed + incomingBytes > maxBytes) {
      console.warn(
        `[storage] bucket full: ${totalUsed} of ${maxBytes} bytes used, refusing ${incomingBytes} more bytes`,
      );
      throw storageFull();
    }
    if (sharedVictims.length > 0) {
      const freed = sharedVictims.reduce((sum, r) => sum + r.byteLength, 0);
      console.warn(`[storage] bucket full: removing ${sharedVictims.length} older files (${freed} bytes) of the heaviest owners`);
    }

    if (replacing) {
      this.records.delete(replacing.id);
      await this.deleteBackendRecord(replacing, keepKey);
    }

    const evictedIds: string[] = [];
    const r2Batch: string[] = [];
    for (const victim of [...ownerVictims, ...sharedVictims]) {
      this.records.delete(victim.id);
      this.evictedCount += 1;
      this.lastEvictedAt = now;
      evictedIds.push(victim.id);
      if (victim.storageProvider === "r2") {
        r2Batch.push(victim.storageKey, victim.metaKey);
      } else {
        await fsp.unlink(this.localArtifactPath(victim.storageKey)).catch(() => {});
        await fsp.unlink(this.localMetaPath(victim.metaKey)).catch(() => {});
      }
    }
    for (const orphan of orphanVictims) {
      this.orphanR2Objects.delete(orphan.key);
      this.evictedCount += 1;
      this.lastEvictedAt = now;
      r2Batch.push(orphan.key);
    }
    if (r2Batch.length > 0) {
      await r2DeleteObjects(r2Batch).catch(() => {});
    }
    return evictedIds;
  }

  private async pruneExpiredLocked(now = Date.now()): Promise<string[]> {
    const expiredRecords: StoredGenerationRecord[] = [];
    for (const rec of this.records.values()) {
      if (rec.expiresAt <= now) {
        expiredRecords.push(rec);
      }
    }

    const r2DeleteBatch: string[] = [];
    const expiredIds: string[] = [];

    for (const rec of expiredRecords) {
      this.records.delete(rec.id);
      expiredIds.push(rec.id);
      this.expiredDeletedCount += 1;
      if (rec.storageProvider === "r2") {
        r2DeleteBatch.push(rec.storageKey, rec.metaKey);
      } else {
        await fsp.unlink(this.localArtifactPath(rec.storageKey)).catch(() => {});
        await fsp.unlink(this.localMetaPath(recordMetaName(rec.metaKey))).catch(() => {});
      }
    }

    const defaultTtlMs = resolveTtlMs();
    for (const [key, orphan] of this.orphanR2Objects.entries()) {
      if (orphan.lastModified + defaultTtlMs <= now) {
        this.orphanR2Objects.delete(key);
        r2DeleteBatch.push(key);
        this.expiredDeletedCount += 1;
      }
    }

    if (r2DeleteBatch.length > 0) {
      await r2DeleteObjects(r2DeleteBatch).catch(() => {});
    }

    this.lastLazyPruneAt = now;
    if (expiredIds.length > 0) {
      this.emitRemoved(expiredIds, "expired");
    }
    return expiredIds;
  }

  private async maybeLazyPrune(): Promise<void> {
    const now = Date.now();
    if (now - this.lastLazyPruneAt < LAZY_PRUNE_INTERVAL_MS) return;
    await this.withWriteLock(async () => {
      if (Date.now() - this.lastLazyPruneAt >= LAZY_PRUNE_INTERVAL_MS) {
        await this.pruneExpiredLocked(Date.now());
      }
    });
  }

  /**
   * Stores a generated artifact on Cloudflare R2 (or local fallback) with a 24h retention window.
   * Over the per-owner cap, the owner's own oldest files make room first. Other owners' files are never
   * removed before their retention window ends: when the bucket is full the save fails with STORAGE_FULL.
   */
  public async saveArtifact<TMeta = Record<string, unknown>>(
    input: SaveGenerationInput<TMeta>,
  ): Promise<SaveGenerationResult<TMeta>> {
    await this.ensureInitialized();

    return this.withWriteLock(async () => {
      const now = Date.now();
      const expiredIds = await this.pruneExpiredLocked(now);

      const provider = this.currentProvider();
      const incomingBytes = input.buffer.length;
      const mimeType = normalizeStoredMimeType(input.mimeType);

      const evictedIds = await this.makeRoomLocked({
        ownerId: input.ownerId,
        incomingBytes,
        now,
        replacing: this.records.get(input.id) ?? null,
      });

      const ttlMs = input.ttlMs ?? resolveTtlMs();
      const completedAt = input.completedAt ?? now;
      const createdAt = input.createdAt ?? completedAt;
      const expiresAt = completedAt + ttlMs;

      const ownerSeg = toSafeOwnerSegment(input.ownerId);
      const toolSeg = sanitizeSegment(input.toolSlug.replace(/\//g, "_"), "tool");
      const safeId = sanitizeSegment(input.id, "gen");
      const safeFileName = sanitizeSegment(input.fileName, "output.bin");

      const storageKey = `gen/${ownerSeg}/${toolSeg}/${safeId}/${safeFileName}`;
      const metaKey = `meta/${safeId}.json`;

      const record: StoredGenerationRecord<TMeta> = {
        id: input.id,
        toolSlug: input.toolSlug,
        ownerId: input.ownerId,
        fileName: safeFileName,
        mimeType,
        byteLength: incomingBytes,
        storageProvider: provider,
        storageKey,
        metaKey,
        createdAt,
        completedAt,
        expiresAt,
        ttlMs,
        durationSeconds: input.durationSeconds ?? null,
        meta: input.meta,
        // Its run is still working on it: kept from being served until the run reveals it, also after a restart.
        ...(this.isWithheld(input.id) ? { pending: true as const } : {}),
      };

      if (provider === "r2") {
        await r2PutObject({
          key: storageKey,
          body: input.buffer,
          contentType: mimeType,
          metadata: {
            "owner-id": ownerSeg,
            "tool-slug": toolSeg,
            "generation-id": safeId,
            "created-at": String(createdAt),
            "expires-at": String(expiresAt),
          },
          cacheControl: `private, max-age=${Math.max(60, Math.round(ttlMs / 1000))}`,
        });
        await r2PutObject({
          key: metaKey,
          body: JSON.stringify(record),
          contentType: "application/json",
          cacheControl: "private, no-store",
        });
      } else {
        const artPath = this.localArtifactPath(storageKey);
        const metaPath = this.localMetaPath(metaKey);
        await fsp.mkdir(path.dirname(artPath), { recursive: true });
        await fsp.mkdir(path.dirname(metaPath), { recursive: true });
        await fsp.writeFile(artPath, input.buffer);
        await fsp.writeFile(metaPath, JSON.stringify(record), "utf-8");
      }

      this.records.set(record.id, record as StoredGenerationRecord);

      if (evictedIds.length > 0) {
        this.emitRemoved(evictedIds, "quota");
      }

      return { record, evictedIds, expiredIds };
    });
  }

  /**
   * Generate a short-lived presigned PUT URL so an external GPU studio (e.g. ModelScope)
   * can upload a large result straight to Tigris S3 without bouncing it through Compiler2.
   */
  public async prepareDirectUploadTarget(params: {
    id: string;
    toolSlug: string;
    ownerId: string;
    fileName: string;
    mimeType: string;
    ttlMs?: number;
  }): Promise<{ storageKey: string; metaKey: string; putUrl: string; safeFileName: string } | null> {
    await this.ensureInitialized();
    if (this.currentProvider() !== "r2") return null;

    const ownerSeg = toSafeOwnerSegment(params.ownerId);
    const toolSeg = sanitizeSegment(params.toolSlug.replace(/\//g, "_"), "tool");
    const safeId = sanitizeSegment(params.id, "gen");
    const safeFileName = sanitizeSegment(params.fileName, "output.bin");
    const storageKey = `gen/${ownerSeg}/${toolSeg}/${safeId}/${safeFileName}`;
    const metaKey = `meta/${safeId}.json`;
    const ttlMs = params.ttlMs ?? resolveTtlMs();

    const putUrl = await r2CreateSignedUploadUrl({
      key: storageKey,
      contentType: normalizeStoredMimeType(params.mimeType),
      cacheControl: `private, max-age=${Math.max(60, Math.round(ttlMs / 1000))}`,
      expiresInSeconds: 900,
    });
    // Only ever hand a GPU studio a URL on our own bucket.
    if (!putUrl || !isOwnStorageUrl(putUrl)) return null;
    return { storageKey, metaKey, putUrl, safeFileName };
  }

  /**
   * Commit metadata and run FIFO quota eviction for an artifact already uploaded directly to Tigris S3.
   */
  public async commitDirectArtifact<TMeta = Record<string, unknown>>(input: {
    id: string;
    toolSlug: string;
    ownerId: string;
    fileName: string;
    mimeType: string;
    byteLength: number;
    storageKey: string;
    metaKey: string;
    createdAt?: number;
    completedAt?: number;
    ttlMs?: number;
    durationSeconds?: number | null;
    meta?: TMeta;
  }): Promise<{
    record: StoredGenerationRecord<TMeta>;
    evictedIds: string[];
    expiredIds: string[];
  }> {
    await this.ensureInitialized();

    return this.withWriteLock(async () => {
      const now = Date.now();
      const expiredIds = await this.pruneExpiredLocked(now);
      const incomingBytes = Math.max(0, Math.round(input.byteLength));

      // The object is already in the bucket. It must sit under this owner's prefix, and if it cannot be
      // kept it is removed again so it does not linger as untracked bytes.
      const ownerPrefix = `gen/${toSafeOwnerSegment(input.ownerId)}/`;
      let evictedIds: string[];
      try {
        if (!input.storageKey.startsWith(ownerPrefix)) {
          throw new Error("Direct artifact key is outside the owner's prefix.");
        }
        evictedIds = await this.makeRoomLocked({
          ownerId: input.ownerId,
          incomingBytes,
          now,
          replacing: this.records.get(input.id) ?? null,
          keepKey: input.storageKey,
        });
      } catch (err) {
        if (input.storageKey.startsWith(ownerPrefix)) {
          await r2DeleteObjects([input.storageKey]).catch(() => {});
        }
        throw err;
      }

      const ttlMs = input.ttlMs ?? resolveTtlMs();
      const completedAt = input.completedAt ?? now;
      const createdAt = input.createdAt ?? completedAt;
      const expiresAt = completedAt + ttlMs;

      const record: StoredGenerationRecord<TMeta> = {
        id: input.id,
        toolSlug: input.toolSlug,
        ownerId: input.ownerId,
        fileName: sanitizeSegment(input.fileName, "output.bin"),
        mimeType: normalizeStoredMimeType(input.mimeType),
        byteLength: incomingBytes,
        storageProvider: "r2",
        storageKey: input.storageKey,
        metaKey: input.metaKey,
        createdAt,
        completedAt,
        expiresAt,
        ttlMs,
        durationSeconds: input.durationSeconds ?? null,
        meta: input.meta,
        ...(this.isWithheld(input.id) ? { pending: true as const } : {}),
      };

      await r2PutObject({
        key: input.metaKey,
        body: JSON.stringify(record),
        contentType: "application/json",
        cacheControl: "private, no-store",
      });

      this.records.set(record.id, record as StoredGenerationRecord);
      if (evictedIds.length > 0) {
        this.emitRemoved(evictedIds, "quota");
      }

      return { record, evictedIds, expiredIds };
    });
  }

  public async getRecord<TMeta = Record<string, unknown>>(
    id: string,
    ownerId?: string,
  ): Promise<StoredGenerationRecord<TMeta> | null> {
    await this.ensureInitialized();
    // Checked before and after the lookup below, which may await storage.
    if (this.isWithheld(id)) return null;
    let rec = this.records.get(id);
    if (!rec && this.currentProvider() === "r2") {
      const metaKey = `meta/${sanitizeSegment(id, "gen")}.json`;
      try {
        const text = await r2GetObjectText(metaKey);
        if (text) {
          const parsed = JSON.parse(text) as StoredGenerationRecord;
          // A record still pending here was left by a run of an earlier process that never completed.
          if (parsed?.id && parsed.storageKey && parsed.expiresAt > Date.now() && !parsed.pending) {
            rec = { ...parsed, mimeType: normalizeStoredMimeType(parsed.mimeType), storageProvider: "r2" };
            this.records.set(rec.id, rec);
          }
        }
      } catch {
        // Ignore missing/invalid remote meta
      }
    }
    if (!rec || rec.pending || this.isWithheld(id)) return null;
    if (ownerId !== undefined && rec.ownerId !== ownerId) return null;
    if (rec.expiresAt <= Date.now()) {
      await this.deleteGeneration(id);
      return null;
    }
    return rec as StoredGenerationRecord<TMeta>;
  }

  public async readArtifact(
    id: string,
    ownerId?: string,
  ): Promise<{
    record: StoredGenerationRecord;
    buffer: Buffer;
  } | null> {
    const rec = await this.getRecord(id, ownerId);
    if (!rec) return null;

    if (rec.storageProvider === "r2") {
      const obj = await r2GetObjectBuffer(rec.storageKey);
      if (!obj) {
        // Object disappeared remotely; prune stale record cleanly
        await this.deleteGeneration(id);
        return null;
      }
      return { record: rec, buffer: obj.buffer };
    }

    const artPath = this.localArtifactPath(rec.storageKey);
    if (!fs.existsSync(artPath)) {
      await this.deleteGeneration(id);
      return null;
    }
    const buffer = await fsp.readFile(artPath);
    return { record: rec, buffer };
  }

  /**
   * Opens a stored file for sending without reading it into memory: the whole file, or the one byte range
   * an HTTP `Range: bytes=a-b` value asks for (any other value gets the whole file). Null when it is gone.
   */
  public async openArtifactStream(
    id: string,
    ownerId?: string,
    rangeHeader?: string | null,
  ): Promise<ArtifactStream | null> {
    const rec = await this.getRecord(id, ownerId);
    if (!rec) return null;
    const range = /^bytes=(\d*)-(\d*)$/.exec(String(rangeHeader ?? "").trim());
    const wanted = range && (range[1] || range[2]) ? range : null;

    if (rec.storageProvider === "r2") {
      const obj = await r2GetObjectStream(rec.storageKey, wanted ? wanted[0] : null);
      if (!obj) {
        // Object disappeared remotely; prune stale record cleanly
        await this.deleteGeneration(id);
        return null;
      }
      if ("unsatisfiable" in obj) {
        return { record: rec, status: 416, length: 0, contentRange: `bytes */${rec.byteLength}`, body: null };
      }
      return {
        record: rec,
        status: obj.contentRange ? 206 : 200,
        length: obj.contentLength,
        contentRange: obj.contentRange,
        body: obj.body,
      };
    }

    const artPath = this.localArtifactPath(rec.storageKey);
    let total: number;
    try {
      const stat = await fsp.stat(artPath);
      if (!stat.isFile()) throw new Error("The stored artifact is not a file.");
      total = stat.size;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      await this.deleteGeneration(id);
      return null;
    }
    if (wanted) {
      const start = wanted[1] ? Number(wanted[1]) : Math.max(0, total - Number(wanted[2]));
      const end = Math.min(wanted[1] && wanted[2] ? Number(wanted[2]) : total - 1, total - 1);
      if (start > end || start >= total) {
        return { record: rec, status: 416, length: 0, contentRange: `bytes */${total}`, body: null };
      }
      return {
        record: rec,
        status: 206,
        length: end - start + 1,
        contentRange: `bytes ${start}-${end}/${total}`,
        body: fs.createReadStream(artPath, { start, end }),
      };
    }
    return { record: rec, status: 200, length: total, contentRange: null, body: fs.createReadStream(artPath) };
  }

  public async getSignedDownloadUrl(
    id: string,
    opts?: { ownerId?: string; download?: boolean; expiresInSeconds?: number },
  ): Promise<string | null> {
    const rec = await this.getRecord(id, opts?.ownerId);
    if (!rec || rec.storageProvider !== "r2") return null;
    const remainingSec = Math.max(60, Math.floor((rec.expiresAt - Date.now()) / 1000));
    const expiresInSeconds = Math.min(remainingSec, opts?.expiresInSeconds ?? 3600);
    return r2CreateSignedDownloadUrl(rec.storageKey, {
      expiresInSeconds,
      fileName: rec.fileName,
      download: opts?.download,
    });
  }

  public async deleteGeneration(id: string, ownerId?: string): Promise<boolean> {
    await this.ensureInitialized();
    return this.withWriteLock(async () => {
      const rec = this.records.get(id);
      if (!rec) return false;
      if (ownerId !== undefined && rec.ownerId !== ownerId) return false;
      this.records.delete(id);
      await this.deleteBackendRecord(rec);
      return true;
    });
  }

  public async listGenerations<TMeta = Record<string, unknown>>(opts?: {
    ownerId?: string;
    toolSlug?: string;
    limit?: number;
  }): Promise<StoredGenerationRecord<TMeta>[]> {
    await this.ensureInitialized();
    await this.maybeLazyPrune();

    const now = Date.now();
    const limit = opts?.limit ?? 50;
    const items: StoredGenerationRecord<TMeta>[] = [];

    for (const rec of this.records.values()) {
      if (rec.expiresAt <= now || rec.pending || this.isWithheld(rec.id)) continue;
      if (opts?.ownerId !== undefined && rec.ownerId !== opts.ownerId) continue;
      if (opts?.toolSlug && rec.toolSlug !== opts.toolSlug) continue;
      items.push(rec as StoredGenerationRecord<TMeta>);
    }

    items.sort((a, b) => b.createdAt - a.createdAt || b.completedAt - a.completedAt);
    return items.slice(0, limit);
  }

  /**
   * Storage numbers for the status routes. By default only the caller's own usage against their own cap
   * comes back (as usedBytes/maxBytes/totalItems too); bucket name, bucket-wide totals and eviction
   * counters need `{ detailed: true }` (admins).
   */
  public getCachedStats(ownerId?: string, opts?: { detailed?: boolean }): GenerationStorageStats {
    const now = Date.now();
    const provider = this.currentProvider();
    const cfg = getR2Config();
    const maxBytes = resolveMaxStorageBytes();
    const ownerMaxRaw = resolveOwnerMaxStorageBytes();
    const ttlMs = resolveTtlMs();

    if (!opts?.detailed) {
      let ownUsed = 0;
      let ownItems = 0;
      if (ownerId) {
        for (const rec of this.records.values()) {
          if (rec.expiresAt <= now || rec.ownerId !== ownerId) continue;
          ownUsed += rec.byteLength;
          ownItems += 1;
        }
      }
      return {
        provider,
        bucketName: null,
        ttlHours: resolveTtlHours(),
        ttlMs: ttlMs || DEFAULT_GENERATION_TTL_MS,
        usedBytes: ownUsed,
        maxBytes: ownerMaxRaw,
        ownerMaxBytes: ownerMaxRaw,
        usedPercent: Math.min(100, Math.round((ownUsed / Math.max(1, ownerMaxRaw)) * 1000) / 10),
        totalItems: ownItems,
        ownerUsedBytes: ownUsed,
        ownerItems: ownItems,
        evictedCount: 0,
        expiredDeletedCount: 0,
        lastEvictedAt: null,
      };
    }

    let usedBytes = 0;
    let totalItems = 0;
    let ownerUsedBytes = 0;
    let ownerItems = 0;

    for (const rec of this.records.values()) {
      if (rec.expiresAt <= now) continue;
      usedBytes += rec.byteLength;
      totalItems += 1;
      if (ownerId && rec.ownerId === ownerId) {
        ownerUsedBytes += rec.byteLength;
        ownerItems += 1;
      }
    }

    for (const orphan of this.orphanR2Objects.values()) {
      usedBytes += orphan.size;
    }

    const effectiveCap = ownerId && ownerMaxRaw > 0 ? ownerMaxRaw : maxBytes;
    const denominator = Math.max(1, effectiveCap);
    const numerator = ownerId && ownerMaxRaw > 0 ? ownerUsedBytes : usedBytes;

    return {
      provider,
      bucketName: provider === "r2" ? cfg.bucketName : null,
      ttlHours: resolveTtlHours(),
      ttlMs: ttlMs || DEFAULT_GENERATION_TTL_MS,
      usedBytes,
      maxBytes,
      ownerMaxBytes: ownerMaxRaw > 0 ? ownerMaxRaw : null,
      usedPercent: Math.min(100, Math.round((numerator / denominator) * 1000) / 10),
      totalItems,
      ownerUsedBytes,
      ownerItems,
      evictedCount: this.evictedCount,
      expiredDeletedCount: this.expiredDeletedCount,
      lastEvictedAt: this.lastEvictedAt,
    };
  }

  public async getStorageStats(ownerId?: string, opts?: { detailed?: boolean }): Promise<GenerationStorageStats> {
    await this.ensureInitialized();
    await this.maybeLazyPrune();
    return this.getCachedStats(ownerId, opts);
  }
}

function recordMetaName(metaKey: string): string {
  return path.basename(metaKey);
}

declare global {
  // eslint-disable-next-line no-var
  var __frebiesGenerationStore: GenerationStore | undefined;
}

export function getGenerationStore(): GenerationStore {
  const existing = globalThis.__frebiesGenerationStore as
    | (GenerationStore & { revision?: number })
    | undefined;
  if (!existing || existing.revision !== STORE_REVISION) {
    const fresh = new GenerationStore();
    globalThis.__frebiesGenerationStore = fresh;
    return fresh;
  }
  return existing;
}
