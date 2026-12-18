import "fake-indexeddb/auto";
import { createHash } from "node:crypto";
import type { UrlKeepClient } from "@url-keep/api-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearOfflineData,
  bindPrivateStorage,
  getOfflineDb,
  getPrivateStorageGeneration,
} from "../offline/db";
import {
  auditOfflineAudio,
  clearOfflineAudio,
  downloadVerifiedAudio,
  getAudioSettings,
  getOfflineAudioUsage,
  hasOfflineAudio,
  loadVerifiedAudio,
  OfflineAudioUnavailable,
  persistVerifiedAudio,
  readVerifiedCachedAudio,
  updateAudioSettings,
  warmAudio,
} from "./offline-audio";

class TestCache {
  readonly rows = new Map<string, Response>();

  async match(input: RequestInfo | URL) {
    return this.rows.get(String(input instanceof Request ? input.url : input))?.clone();
  }

  async put(input: RequestInfo | URL, response: Response) {
    const barrier = cachePutBarrier;
    cachePutBarrier = null;
    if (barrier) {
      barrier.started();
      await barrier.wait;
    }
    this.rows.set(String(input instanceof Request ? input.url : input), response.clone());
  }

  async delete(input: RequestInfo | URL) {
    return this.rows.delete(String(input instanceof Request ? input.url : input));
  }

  async keys() {
    return [...this.rows.keys()].map((url) => new Request(url));
  }
}

const stores = new Map<string, TestCache>();
let cachePutBarrier: {
  started: () => void;
  wait: Promise<void>;
} | null = null;
const articleId = "00000000-0000-4000-8000-000000000002";
const narrationId = "00000000-0000-4000-8000-000000000001";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

function holdCacheWrite() {
  const writing = deferred<void>();
  const release = deferred<void>();
  cachePutBarrier = { started: writing.resolve, wait: release.promise };
  return { started: writing.promise, release: release.resolve };
}

function audioFixture(value = "verified audio bytes") {
  const bytes = new TextEncoder().encode(value);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const summary = {
    id: narrationId,
    article_id: articleId,
    sha256,
    byte_size: bytes.byteLength,
    duration_ms: 1000,
  };
  const response = () =>
    new Response(bytes, {
      headers: {
        "Content-Type": "audio/mpeg",
        "Content-Length": String(bytes.byteLength),
        "X-Content-SHA256": sha256,
      },
    });
  return { bytes, response, sha256, summary };
}

beforeEach(async () => {
  bindPrivateStorage("test");
  stores.clear();
  cachePutBarrier = null;
  vi.stubGlobal("location", { origin: "https://url-keep.test" });
  vi.stubGlobal("navigator", { onLine: true });
  vi.stubGlobal("caches", {
    open: vi.fn(async (name: string) => {
      if (!stores.has(name)) stores.set(name, new TestCache());
      return stores.get(name)!;
    }),
    delete: vi.fn(async (name: string) => stores.delete(name)),
  });
  await clearOfflineData();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("offline narration audio", () => {
  it("audits intact recordings in one cache listing and repairs evicted bytes when reopened", async () => {
    const fixture = audioFixture();
    const client = { getNarrationAudio: vi.fn(async () => fixture.response()) } as unknown as UrlKeepClient;
    expect(await warmAudio(client, "bookmark-1", fixture.summary)).toBe(true);
    const cache = stores.get("url-keep-audio:test")!;
    const match = vi.spyOn(cache, "match");
    await cache.put("https://url-keep.test/orphan", fixture.response());
    await auditOfflineAudio();
    expect(match).not.toHaveBeenCalled();
    expect(await cache.keys()).toHaveLength(1);
    cache.rows.clear();
    expect(await hasOfflineAudio(fixture.summary)).toBe(false);
    expect(await warmAudio(client, "bookmark-1", fixture.summary)).toBe(true);
    expect(client.getNarrationAudio).toHaveBeenCalledTimes(2);
    expect(await hasOfflineAudio(fixture.summary)).toBe(true);
    cache.rows.clear();
    await auditOfflineAudio();
    expect((await getOfflineAudioUsage()).count).toBe(0);
  });

  it("downloads once, verifies the response, and persists the same bytes", async () => {
    const fixture = audioFixture();
    const client = {
      getNarrationAudio: vi.fn(async () => fixture.response()),
    } as unknown as UrlKeepClient;
    const controller = new AbortController();

    const bytes = await downloadVerifiedAudio(client, "bookmark-1", fixture.summary, controller.signal);
    expect(client.getNarrationAudio).toHaveBeenCalledTimes(1);
    expect(new TextDecoder().decode(bytes)).toBe("verified audio bytes");

    expect((await getAudioSettings()).enabled).toBe(true);
    await updateAudioSettings({ enabled: false });
    expect(
      await persistVerifiedAudio(
        fixture.summary,
        bytes,
        controller.signal,
        getPrivateStorageGeneration(),
      ),
    ).toBe(false);
    await updateAudioSettings({ enabled: true });
    expect(
      await persistVerifiedAudio(
        fixture.summary,
        bytes,
        controller.signal,
        getPrivateStorageGeneration(),
      ),
    ).toBe(true);
    expect(client.getNarrationAudio).toHaveBeenCalledTimes(1);
    expect(await getOfflineAudioUsage()).toEqual({ bytes: fixture.bytes.byteLength, count: 1 });
    expect(new TextDecoder().decode((await readVerifiedCachedAudio(fixture.summary))!)).toBe(
      "verified audio bytes",
    );
  });

  it("rejects a response whose declared integrity does not match its body", async () => {
    const fixture = audioFixture("wrong audio");
    const client = {
      getNarrationAudio: vi.fn(
        async () =>
          new Response(fixture.bytes, {
            headers: {
              "Content-Type": "audio/mpeg",
              "Content-Length": String(fixture.bytes.byteLength),
              "X-Content-SHA256": "0".repeat(64),
            },
          }),
      ),
    } as unknown as UrlKeepClient;

    await expect(
      downloadVerifiedAudio(client, "bookmark-1", {
        ...fixture.summary,
        sha256: "0".repeat(64),
      }),
    ).rejects.toThrow("invalid audio response");
    expect(await getOfflineAudioUsage()).toEqual({ bytes: 0, count: 0 });
  });

  it("removes invalid cached bytes and treats LRU updates as best effort", async () => {
    const fixture = audioFixture();
    const controller = new AbortController();
    await updateAudioSettings({ enabled: true });
    await persistVerifiedAudio(
      fixture.summary,
      fixture.bytes.buffer as ArrayBuffer,
      controller.signal,
      getPrivateStorageGeneration(),
    );

    const db = await getOfflineDb();
    vi.spyOn(db, "put").mockRejectedValueOnce(new Error("touch failed"));
    expect(await readVerifiedCachedAudio(fixture.summary)).not.toBeNull();

    const key = `https://url-keep.test/__audio/${narrationId}/${fixture.sha256}.mp3`;
    await stores.get("url-keep-audio:test")!.put(
      key,
      new Response("corrupt", {
        headers: {
          "Content-Type": "audio/mpeg",
          "Content-Length": "7",
          "X-Content-SHA256": fixture.sha256,
        },
      }),
    );
    expect(await readVerifiedCachedAudio(fixture.summary)).toBeNull();
    expect(await getOfflineAudioUsage()).toEqual({ bytes: 0, count: 0 });
  });

  it("cleans up a cache object when its ledger write fails", async () => {
    const fixture = audioFixture();
    const controller = new AbortController();
    await updateAudioSettings({ enabled: true });
    const db = await getOfflineDb();
    vi.spyOn(db, "put").mockRejectedValueOnce(new Error("ledger failed"));

    expect(
      await persistVerifiedAudio(
        fixture.summary,
        fixture.bytes.buffer as ArrayBuffer,
        controller.signal,
        getPrivateStorageGeneration(),
      ),
    ).toBe(false);
    expect(await stores.get("url-keep-audio:test")?.keys()).toEqual([]);
    expect(await getOfflineAudioUsage()).toEqual({ bytes: 0, count: 0 });
  });

  it("does not persist after the private-storage generation changes", async () => {
    const fixture = audioFixture();
    const controller = new AbortController();
    await updateAudioSettings({ enabled: true });
    const oldGeneration = getPrivateStorageGeneration();
    await clearOfflineData();

    expect(
      await persistVerifiedAudio(
        fixture.summary,
        fixture.bytes.buffer as ArrayBuffer,
        controller.signal,
        oldGeneration,
      ),
    ).toBe(false);
    expect(await getOfflineAudioUsage()).toEqual({ bytes: 0, count: 0 });
  });

  it("removes an in-flight cache write that loses a logout race", async () => {
    const fixture = audioFixture();
    const controller = new AbortController();
    await updateAudioSettings({ enabled: true });
    const oldGeneration = getPrivateStorageGeneration();
    const write = holdCacheWrite();

    const persistence = persistVerifiedAudio(
      fixture.summary,
      fixture.bytes.buffer as ArrayBuffer,
      controller.signal,
      oldGeneration,
    );
    await write.started;
    const staleCache = stores.get("url-keep-audio:test")!;
    await clearOfflineData();
    write.release();

    expect(await persistence).toBe(false);
    expect(await staleCache.keys()).toEqual([]);
    expect(await getOfflineAudioUsage()).toEqual({ bytes: 0, count: 0 });
  });

  it("shares one download between warming a recording and playing it, then plays from this device", async () => {
    const fixture = audioFixture();
    let respond!: (response: Response) => void;
    const client = {
      getNarrationAudio: vi.fn(() => new Promise<Response>((resolve) => (respond = resolve))),
    } as unknown as UrlKeepClient;

    const warming = warmAudio(client, "bookmark-1", fixture.summary);
    await vi.waitFor(() => expect(client.getNarrationAudio).toHaveBeenCalledTimes(1));
    const progress: number[] = [];
    const playing = loadVerifiedAudio(client, "bookmark-1", fixture.summary, (fraction) =>
      progress.push(fraction),
    );
    respond(fixture.response());

    expect(new TextDecoder().decode(await playing)).toBe("verified audio bytes");
    expect(await warming).toBe(true);
    expect(client.getNarrationAudio).toHaveBeenCalledTimes(1);
    expect(progress.at(-1)).toBe(1);

    await vi.waitFor(async () => expect(await hasOfflineAudio(fixture.summary)).toBe(true));
    expect(await warmAudio(client, "bookmark-1", fixture.summary)).toBe(true);
    expect(new TextDecoder().decode(await loadVerifiedAudio(client, "bookmark-1", fixture.summary))).toBe(
      "verified audio bytes",
    );
    expect(client.getNarrationAudio).toHaveBeenCalledTimes(1);
  });

  it("plays the verified bytes immediately while the offline copy is still being written", async () => {
    const fixture = audioFixture();
    const download = vi.fn(async () => fixture.response());
    const client = { getNarrationAudio: download } as unknown as UrlKeepClient;
    const write = holdCacheWrite();
    const warming = warmAudio(client, "bookmark-1", fixture.summary);
    await write.started;
    try {
      const playing = await loadVerifiedAudio(client, "bookmark-1", fixture.summary);
      expect(new Uint8Array(playing)).toEqual(fixture.bytes);
      expect(download).toHaveBeenCalledTimes(1);
    } finally {
      write.release();
      await warming;
    }
    expect(await hasOfflineAudio(fixture.summary)).toBe(true);
  });

  it("keeps audio cleared when an earlier download finishes, even if someone is listening", async () => {
    const fixture = audioFixture();
    const response = deferred<Response>();
    const download = vi.fn(() => response.promise);
    const client = { getNarrationAudio: download } as unknown as UrlKeepClient;
    const warming = warmAudio(client, "bookmark-1", fixture.summary);
    await vi.waitFor(() => expect(download).toHaveBeenCalledOnce());
    const playing = loadVerifiedAudio(client, "bookmark-1", fixture.summary);
    await clearOfflineAudio();
    response.resolve(fixture.response());
    expect(new Uint8Array(await playing)).toEqual(fixture.bytes);
    expect(await warming).toBe(false);
    expect(await getOfflineAudioUsage()).toEqual({ bytes: 0, count: 0 });
    expect([...stores.values()].every((cache) => !cache.rows.size)).toBe(true);

    download.mockResolvedValueOnce(fixture.response());
    expect(await warmAudio(client, "bookmark-1", fixture.summary)).toBe(true);
    expect(await hasOfflineAudio(fixture.summary)).toBe(true);
    expect(download).toHaveBeenCalledTimes(2);
  });

  it("cleans up an offline write already in progress when audio is cleared", async () => {
    const fixture = audioFixture();
    const client = { getNarrationAudio: async () => fixture.response() } as unknown as UrlKeepClient;
    const write = holdCacheWrite();
    const warming = warmAudio(client, "bookmark-1", fixture.summary);
    await write.started;
    const oldCache = stores.get("url-keep-audio:test")!;
    await clearOfflineAudio();
    write.release();
    expect(await warming).toBe(false);
    expect(await oldCache.keys()).toEqual([]);
    expect(await hasOfflineAudio(fixture.summary)).toBe(false);
  });

  it("does not fetch ahead when offline copies are off, data is being saved, or there is no connection", async () => {
    const fixture = audioFixture();
    const client = {
      getNarrationAudio: vi.fn(async () => fixture.response()),
    } as unknown as UrlKeepClient;

    await updateAudioSettings({ enabled: false });
    expect(await warmAudio(client, "bookmark-1", fixture.summary)).toBe(false);
    await updateAudioSettings({ enabled: true });

    vi.stubGlobal("navigator", { onLine: true, connection: { saveData: true } });
    expect(await warmAudio(client, "bookmark-1", fixture.summary)).toBe(false);

    vi.stubGlobal("navigator", { onLine: false });
    expect(await warmAudio(client, "bookmark-1", fixture.summary)).toBe(false);
    await expect(loadVerifiedAudio(client, "bookmark-1", fixture.summary)).rejects.toBeInstanceOf(
      OfflineAudioUnavailable,
    );
    expect(client.getNarrationAudio).not.toHaveBeenCalled();

    // A tap on Listen still plays with offline copies off. It just keeps nothing.
    vi.stubGlobal("navigator", { onLine: true });
    await updateAudioSettings({ enabled: false });
    expect(new TextDecoder().decode(await loadVerifiedAudio(client, "bookmark-1", fixture.summary))).toBe(
      "verified audio bytes",
    );
    expect(await hasOfflineAudio(fixture.summary)).toBe(false);
  });

  it("rejects a download that is longer or shorter than the recording", async () => {
    const fixture = audioFixture();
    const headers = fixture.response().headers;
    for (const body of ["verified audio bytes and more", "verified"]) {
      const client = {
        getNarrationAudio: vi.fn(async () => new Response(body, { headers })),
      } as unknown as UrlKeepClient;
      await expect(
        downloadVerifiedAudio(client, "bookmark-1", fixture.summary, undefined, () => {}),
      ).rejects.toThrow("invalid audio response");
    }
  });
});
