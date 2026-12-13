import { ApiError, type UrlKeepClient } from "@url-keep/api-client";
import { checkpointSchema, type Checkpoint } from "@url-keep/shared";
import { activeScope } from "../offline/db";

type Local = Checkpoint & { pending?: boolean };
export const initial: Checkpoint = { sequence: 0, position: 0, duration: 0, watched: false };

export function formatTime(seconds: number) {
  const h = Math.floor(seconds / 3600);
  return [h || null, Math.floor((seconds % 3600) / 60), Math.floor(seconds % 60)]
    .filter((x) => x !== null)
    .map((v, i) => (i ? String(v).padStart(2, "0") : v))
    .join(":");
}

// Only store the latest position. A server version is also the base for
// disconnected edits, so an older device cannot erase a newer checkpoint.
export class WatchHistory {
  private cursor = 0;
  private key = "url_keep_watch:" + activeScope();
  private scope = activeScope();
  private pending = new Set<string>();
  private entries = new Map<string, Local>();
  private syncing?: Promise<void>;
  private writing = new Map<string, Promise<void>>();
  constructor(
    private client: UrlKeepClient,
    private changed: () => void,
  ) {
    try {
      const data = JSON.parse(localStorage.getItem(this.key) ?? "null");
      for (const [id, row] of data?.rows ?? []) {
        this.entries.set(id, checkpointSchema.parse(row));
        if (row.pending) this.pending.add(id);
      }
      this.cursor = data?.cursor ?? 0;
    } catch {}
  }
  private emit() {
    if (!this.scope || activeScope() !== this.scope) return;
    try {
      const rows = Array.from(this.entries, ([id, row]) => [
        id,
        { ...row, pending: this.pending.has(id) || undefined },
      ]);
      localStorage.setItem(this.key, JSON.stringify({ cursor: this.cursor, rows }));
    } catch {}
    this.changed();
  }
  reconcile(ids: Set<string>) {
    let removed = false;
    for (const id of this.entries.keys()) {
      if (ids.has(id)) continue;
      this.entries.delete(id);
      this.pending.delete(id);
      removed = true;
    }
    if (removed) this.emit();
  }
  get(id: string) {
    return this.entries.get(id) ?? initial;
  }
  set(id: string, position: number, duration: number, watched = false) {
    if (this.scope !== activeScope()) return;
    const next = {
      sequence: this.get(id).sequence,
      position: watched ? 0 : Math.floor(position),
      duration: Math.floor(duration),
      watched,
    };
    if (!checkpointSchema.safeParse(next).success) return;
    const current = this.get(id);
    if (
      current.position === next.position &&
      current.duration === next.duration &&
      current.watched === next.watched
    )
      return;
    this.entries.set(id, next);
    this.pending.add(id);
    this.emit();
    if (typeof navigator === "undefined" || navigator.onLine !== false) void this.flush(id);
  }
  private flush(id: string) {
    const active = this.writing.get(id);
    if (active) return active;
    const run = async () => {
      while (this.pending.has(id) && activeScope() === this.scope) {
        const sent = this.get(id);
        try {
          const { state, applied } = await this.client.saveWatch(id, sent);
          if (!this.pending.has(id)) return;
          if (!applied || sent === this.get(id)) {
            this.entries.set(id, state);
            this.pending.delete(id);
          } else this.entries.set(id, { ...this.get(id), sequence: state.sequence });
          this.emit();
        } catch (error) {
          if (error instanceof ApiError && error.status === 404) {
            this.entries.delete(id);
            this.pending.delete(id);
            this.emit();
          }
          return;
        }
      }
    };
    const work = run().finally(() => this.writing.delete(id));
    this.writing.set(id, work);
    return work;
  }
  sync() {
    return (this.syncing ??= this.pull().finally(() => {
      this.syncing = undefined;
    }));
  }
  private async pull() {
    for (const id of this.pending) await this.flush(id);
    while (activeScope() === this.scope) {
      const { items } = await this.client.watchChanges(this.cursor);
      if (!items.length) break;
      for (const { bookmark_id, ...row } of items) {
        if (!this.pending.has(bookmark_id) && row.sequence > this.get(bookmark_id).sequence)
          this.entries.set(bookmark_id, row);
      }
      const after = items.at(-1)!.sequence;
      if (after <= this.cursor) break;
      this.cursor = after;
      this.emit();
      if (items.length < 100) break;
    }
  }
}
