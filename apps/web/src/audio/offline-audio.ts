import type { UrlKeepClient } from "@url-keep/api-client";
import type { ReadyNarrationSummary } from "@url-keep/shared";
import {
  getOfflineDb,
  getPrivateStorageGeneration,
  audioCacheName,
  isPrivateStorageGenerationCurrent,
  OFFLINE_AUDIO_LIMITS,
  type AudioSettings,
  type OfflineAudioRecord,
} from "../offline/db";

const DEFAULT_SETTINGS: AudioSettings = {
  key: "audio",
  enabled: true,
  byte_limit: OFFLINE_AUDIO_LIMITS[1],
};

function cacheKey(narrationId: string, sha256: string): string {
  return `${location.origin}/__audio/${narrationId}/${sha256}.mp3`;
}

async function sha256Hex(value: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", value);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

// Reading in pieces lets a download report how far along it is.
async function responseBytes(
  response: Response,
  size: number,
  onProgress?: (fraction: number) => void,
): Promise<ArrayBuffer> {
  if (!onProgress || !response.body) return response.arrayBuffer();
  const bytes = new Uint8Array(size);
  const reader = response.body.getReader();
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (loaded + value.byteLength > size) {
      await reader.cancel().catch(() => undefined);
      throw new Error("invalid audio response");
    }
    bytes.set(value, loaded);
    loaded += value.byteLength;
    onProgress(loaded / size);
  }
  return loaded === size ? bytes.buffer : bytes.buffer.slice(0, loaded);
}

async function verifiedAudioBytes(
  response: Response,
  narration: ReadyNarrationSummary,
  onProgress?: (fraction: number) => void,
): Promise<ArrayBuffer> {
  const declaredSize = Number(response.headers.get("content-length"));
  if (
    response.status !== 200 ||
    response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "audio/mpeg" ||
    declaredSize !== narration.byte_size ||
    response.headers.get("x-content-sha256") !== narration.sha256
  )
    throw new Error("invalid audio response");

  const bytes = await responseBytes(response, narration.byte_size, onProgress);
  if (bytes.byteLength !== narration.byte_size || (await sha256Hex(bytes)) !== narration.sha256) {
    throw new Error("invalid audio response");
  }
  return bytes;
}

export async function getAudioSettings(): Promise<AudioSettings> {
  return (await (await getOfflineDb()).get("audio_settings", "audio")) ?? DEFAULT_SETTINGS;
}

export async function updateAudioSettings(
  changes: Partial<Pick<AudioSettings, "enabled" | "byte_limit">>,
): Promise<AudioSettings> {
  const generation = getPrivateStorageGeneration();
  const current = await getAudioSettings();
  const next = { ...current, ...changes };
  if (!OFFLINE_AUDIO_LIMITS.includes(next.byte_limit as never)) {
    throw new Error("invalid audio storage limit");
  }
  if (!isPrivateStorageGenerationCurrent(generation)) return current;
  await (await getOfflineDb()).put("audio_settings", next);
  if (!isPrivateStorageGenerationCurrent(generation)) return current;
  if (!next.enabled) await clearOfflineAudio();
  else await enforceAudioLimit(next.byte_limit);
  return next;
}

async function deleteRecord(record: OfflineAudioRecord, generation: number): Promise<void> {
  if (!isPrivateStorageGenerationCurrent(generation)) return;
  const db = getOfflineDb();
  await (await caches.open(audioCacheName())).delete(record.cache_key);
  await (await db).delete("offline_audio", record.narration_id);
}

export async function clearOfflineAudio(): Promise<void> {
  // A download shared with playback may finish, but it must not refill the cleared cache.
  cacheWrites.abort();
  cacheWrites = new AbortController();
  transfers.clear();
  const db = getOfflineDb();
  await caches.delete(audioCacheName());
  await (await db).clear("offline_audio");
}

export async function getOfflineAudioUsage(): Promise<{
  bytes: number;
  count: number;
}> {
  const rows = await (await getOfflineDb()).getAll("offline_audio");
  return {
    bytes: rows.reduce((total, row) => total + row.byte_size, 0),
    count: rows.length,
  };
}

async function enforceAudioLimit(limit: number, incomingBytes = 0): Promise<boolean> {
  const generation = getPrivateStorageGeneration();
  if (incomingBytes > limit) return false;
  const db = await getOfflineDb();
  const rows = await db.getAllFromIndex("offline_audio", "by-accessed");
  let total = rows.reduce((sum, row) => sum + row.byte_size, 0);
  for (const row of rows) {
    if (total + incomingBytes <= limit) break;
    await deleteRecord(row, generation);
    total -= row.byte_size;
  }
  return total + incomingBytes <= limit;
}

export async function readVerifiedCachedAudio(
  narration: ReadyNarrationSummary,
  signal?: AbortSignal,
  storageGeneration = getPrivateStorageGeneration(),
): Promise<ArrayBuffer | null> {
  let db: Awaited<ReturnType<typeof getOfflineDb>>;
  let record: OfflineAudioRecord | undefined;
  try {
    db = await getOfflineDb();
    record = await db.get("offline_audio", narration.id);
  } catch {
    return null;
  }
  if (!record || !isPrivateStorageGenerationCurrent(storageGeneration)) return null;
  if (record.article_id !== narration.article_id || record.sha256 !== narration.sha256) {
    await deleteRecord(record, storageGeneration).catch(() => undefined);
    return null;
  }
  let response: Response | undefined;
  try {
    response = await (await caches.open(audioCacheName())).match(record.cache_key);
  } catch {
    return null;
  }
  if (!response) {
    await db.delete("offline_audio", narration.id).catch(() => undefined);
    return null;
  }
  let bytes: ArrayBuffer;
  try {
    bytes = await verifiedAudioBytes(response, narration);
  } catch {
    await deleteRecord(record, storageGeneration).catch(() => undefined);
    return null;
  }
  const canTouch =
    !signal?.aborted &&
    (storageGeneration === undefined || isPrivateStorageGenerationCurrent(storageGeneration));
  if (canTouch) {
    await db
      .put("offline_audio", {
        ...record,
        last_accessed_at: new Date().toISOString(),
      })
      .catch(() => undefined);
    if (
      signal?.aborted ||
      (storageGeneration !== undefined && !isPrivateStorageGenerationCurrent(storageGeneration))
    )
      await db.delete("offline_audio", narration.id).catch(() => undefined);
  }
  return isPrivateStorageGenerationCurrent(storageGeneration) ? bytes : null;
}

export async function downloadVerifiedAudio(
  client: UrlKeepClient,
  bookmarkId: string,
  narration: ReadyNarrationSummary,
  signal?: AbortSignal,
  onProgress?: (fraction: number) => void,
): Promise<ArrayBuffer> {
  const response = await client.getNarrationAudio(bookmarkId, signal);
  return verifiedAudioBytes(response, narration, onProgress);
}

/** No copy on this device and no connection to fetch one. */
export class OfflineAudioUnavailable extends Error {}

type Recording = { bytes: ArrayBuffer; saved: Promise<boolean> };

type Transfer = {
  key: string;
  promise: Promise<Recording>;
  fraction: number | null;
  watchers: Set<(fraction: number) => void>;
};

// The reader warming a recording and a tap on Listen share one transfer.
const transfers = new Map<string, Transfer>();
let cacheWrites = new AbortController();

function transferAudio(
  client: UrlKeepClient,
  bookmarkId: string,
  narration: ReadyNarrationSummary,
  onProgress?: (fraction: number) => void,
): Promise<Recording> {
  const generation = getPrivateStorageGeneration();
  const key = `${generation}:${narration.id}:${narration.sha256}`;
  let transfer = transfers.get(key);
  if (!transfer) {
    const { signal } = cacheWrites;
    const created: Transfer = {
      key: cacheKey(narration.id, narration.sha256),
      fraction: null,
      watchers: new Set(),
      promise: (async () => {
        const cached = await readVerifiedCachedAudio(narration, signal, generation);
        if (cached) return { bytes: cached, saved: Promise.resolve(!signal.aborted) };
        if (!navigator.onLine) throw new OfflineAudioUnavailable();
        const bytes = await downloadVerifiedAudio(client, bookmarkId, narration, undefined, (fraction) => {
          created.fraction = fraction;
          for (const watch of created.watchers) watch(fraction);
        });
        const saved = persistVerifiedAudio(narration, bytes, signal, generation).catch(() => false);
        return { bytes, saved };
      })(),
    };
    transfer = created;
    transfers.set(key, created);
    const forget = () => {
      if (transfers.get(key) === created) transfers.delete(key);
    };
    // Keep sharing the verified bytes until the offline copy is actually readable.
    created.promise.then(({ saved }) => saved).then(forget, forget);
  }
  if (onProgress) {
    transfer.watchers.add(onProgress);
    if (transfer.fraction !== null) onProgress(transfer.fraction);
  }
  return transfer.promise;
}

/** Playback can start as soon as the bytes are verified, even while the cache is writing. */
export async function loadVerifiedAudio(
  client: UrlKeepClient,
  bookmarkId: string,
  narration: ReadyNarrationSummary,
  onProgress?: (fraction: number) => void,
): Promise<ArrayBuffer> {
  return (await transferAudio(client, bookmarkId, narration, onProgress)).bytes;
}

export async function hasOfflineAudio(narration: ReadyNarrationSummary): Promise<boolean> {
  const generation = getPrivateStorageGeneration();
  try {
    const record = await (await getOfflineDb()).get("offline_audio", narration.id);
    if (record?.sha256 !== narration.sha256 || record.article_id !== narration.article_id ||
        !isPrivateStorageGenerationCurrent(generation)) return false;
    // Browsers may evict the media cache independently of IndexedDB.
    const stored = await (await caches.open(audioCacheName())).match(record.cache_key);
    return !!stored && isPrivateStorageGenerationCurrent(generation);
  } catch {
    return false;
  }
}

/**
 * Brings a recording onto this device ahead of the tap that plays it. The reader asked for this
 * audio, so opening the article is reason enough, unless the browser is saving data.
 */
export async function warmAudio(
  client: UrlKeepClient,
  bookmarkId: string,
  narration: ReadyNarrationSummary,
): Promise<boolean> {
  const { signal } = cacheWrites;
  const generation = getPrivateStorageGeneration();
  if (await hasOfflineAudio(narration)) return persistenceActive(signal, generation);
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  if (!navigator.onLine || connection?.saveData) return false;
  const settings = await getAudioSettings().catch(() => null);
  if (!settings?.enabled || narration.byte_size > settings.byte_limit || !persistenceActive(signal, generation))
    return false;
  return (await transferAudio(client, bookmarkId, narration)).saved;
}

function persistenceActive(signal: AbortSignal, storageGeneration: number): boolean {
  return !signal.aborted && isPrivateStorageGenerationCurrent(storageGeneration);
}

export async function persistVerifiedAudio(
  narration: ReadyNarrationSummary,
  bytes: ArrayBuffer,
  signal: AbortSignal,
  storageGeneration: number,
): Promise<boolean> {
  if (!persistenceActive(signal, storageGeneration)) return false;
  let settings;
  try {
    settings = await getAudioSettings();
  } catch {
    return false;
  }
  if (!settings.enabled || !persistenceActive(signal, storageGeneration)) return false;
  if (
    bytes.byteLength !== narration.byte_size ||
    (await sha256Hex(bytes)) !== narration.sha256 ||
    !persistenceActive(signal, storageGeneration)
  )
    return false;

  const db = await getOfflineDb().catch(() => null);
  if (!db || !persistenceActive(signal, storageGeneration)) return false;
  const existing = await db.get("offline_audio", narration.id).catch(() => undefined);
  if (!persistenceActive(signal, storageGeneration)) return false;
  if (existing) await deleteRecord(existing, storageGeneration).catch(() => undefined);
  if (
    !persistenceActive(signal, storageGeneration) ||
    !(await enforceAudioLimit(settings.byte_limit, narration.byte_size).catch(() => false))
  )
    return false;

  if (!persistenceActive(signal, storageGeneration)) return false;
  const key = cacheKey(narration.id, narration.sha256);
  let cache;
  try {
    cache = await caches.open(audioCacheName());
    await cache.put(
      key,
      new Response(bytes, {
        headers: {
          "Content-Type": "audio/mpeg",
          "Content-Length": String(bytes.byteLength),
          "X-Content-SHA256": narration.sha256,
        },
      }),
    );
  } catch {
    return false;
  }
  if (!persistenceActive(signal, storageGeneration)) {
    await cache.delete(key).catch(() => undefined);
    return false;
  }

  try {
    await db.put("offline_audio", {
      narration_id: narration.id,
      article_id: narration.article_id,
      cache_key: key,
      sha256: narration.sha256,
      byte_size: narration.byte_size,
      last_accessed_at: new Date().toISOString(),
    });
  } catch {
    await cache.delete(key).catch(() => undefined);
    return false;
  }
  if (!persistenceActive(signal, storageGeneration)) {
    await cache.delete(key).catch(() => undefined);
    await db.delete("offline_audio", narration.id).catch(() => undefined);
    return false;
  }
  return true;
}

export async function auditOfflineAudio(): Promise<void> {
  const generation = getPrivateStorageGeneration();
  const cacheName = audioCacheName();
  const [db, cache] = await Promise.all([getOfflineDb(), caches.open(cacheName)]);
  // Listing the cache is one operation, even for a library with hundreds of recordings.
  // Take that snapshot first so a concurrent download isn't mistaken for an orphan.
  const keys = new Set((await cache.keys()).map(request => request.url));
  const rows = await db.getAll("offline_audio");
  for (const row of rows) {
    if (!isPrivateStorageGenerationCurrent(generation)) return;
    if (keys.delete(row.cache_key)) continue;
    // A new recording may have landed between the two snapshots.
    if (!await cache.match(row.cache_key)) await db.delete("offline_audio", row.narration_id);
  }
  for (const transfer of transfers.values()) keys.delete(transfer.key);
  for (const key of keys) {
    if (!isPrivateStorageGenerationCurrent(generation)) return;
    await cache.delete(key);
  }
}

export async function retainCurrentNarrations(narrations: ReadyNarrationSummary[]): Promise<void> {
  const generation = getPrivateStorageGeneration();
  const current = new Set(narrations.map((item) => `${item.id}:${item.sha256}`));
  const rows = await (await getOfflineDb()).getAll("offline_audio");
  for (const row of rows) {
    if (!current.has(`${row.narration_id}:${row.sha256}`)) await deleteRecord(row, generation);
  }
}
