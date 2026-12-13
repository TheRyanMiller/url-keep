import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { CircleArrowDown, Download, X, Trash2 } from "lucide-react";
import type { Bookmark } from "@url-keep/shared";
import { useVideos } from "./context";
import { useOffline } from "../session";
import { Dialog } from "../ui";
import { toast } from "../toast";
import { Section, ConfirmButton } from "../settings/controls";
import { GB, space } from "./files";

function Quality() {
  const { files } = useVideos();
  return (
    <select
      aria-label="quality"
      value={files.quality}
      onChange={(e) => {
        files.quality = Number(e.target.value);
        files.update();
      }}
    >
      {[480, 720, 1080].map((n) => (
        <option value={n} key={n}>
          up to {n}p
        </option>
      ))}
    </select>
  );
}
export function DownloadButton({ item, menu = false }: { item: Bookmark; menu?: boolean }) {
  const { files } = useVideos();
  const { online } = useOffline();
  const [open, setOpen] = useState(false);
  const [free, setFree] = useState(0);
  const job = files.transfer?.id === item.id ? files.transfer : null;
  const local = files.has(item.id);
  useEffect(() => {
    if (job?.error)
      void files
        .available()
        .catch(() => 0)
        .then((bytes) => {
          setFree(bytes);
          setOpen(true);
        });
  }, [files, job?.error]);
  if (!files.supported || (!item.downloadable && !local)) return null;
  const title = local ? "remove download" : job && !job.error ? "cancel download" : "download";
  function download() {
    files.confirmed = true;
    try {
      files.update();
    } catch {
      toast.error("Browser storage unavailable");
      return;
    }
    setOpen(false);
    void navigator.storage.persist?.().catch(() => {});
    void files.download(item);
  }
  async function select() {
    if (local) {
      setOpen(true);
      return;
    }
    if (job && !job.error) {
      files.cancel();
      return;
    }
    const bytes = await files.available().catch(() => 0);
    setFree(bytes);
    if (bytes && files.confirmed && !job?.error) download();
    else setOpen(true);
  }
  return (
    <>
      <button
        type="button"
        className={menu ? "menu-item" : "icon-button"}
        role={menu ? "menuitem" : undefined}
        title={title}
        aria-label={title}
        onClick={(event) => {
          if (menu) event.stopPropagation();
          void select();
        }}
        disabled={
          !local &&
          ((!online && (!job || !!job.error)) ||
            !!(files.transfer && !files.transfer.error && !job))
        }
      >
        {local ? (
          <CircleArrowDown size={19} />
        ) : job && !job.error ? (
          <>
            <X size={17} />
            <span role="status" className="video-percent">
              {job.total ? Math.floor((job.received * 100) / job.total) + "%" : "…"}
            </span>
          </>
        ) : (
          <Download size={19} />
        )}
        {menu && title}
      </button>
      {open && (
        <Dialog
          title={local ? "remove download?" : "download video"}
          onClose={() => setOpen(false)}
        >
          {local ? (
            <>
              <p>Keep the bookmark and watch progress.</p>
              <button
                className="button button-danger"
                onClick={() =>
                  void files
                    .remove([item.id])
                    .then(() => setOpen(false))
                    .catch((e) => toast.error(e.message))
                }
              >
                remove
              </button>
            </>
          ) : (
            <>
              {job?.error && (
                <p className="error" role="alert">
                  {job.error}
                </p>
              )}
              <div className="setting-row">
                <span>{space(free)} available</span>
                {/\.(mp4|m4v|webm)($|[?#])/i.test(item.url) ? <span>original</span> : <Quality />}
              </div>
              <div className="dialog-actions">
                <Link className="text-action" to="/settings#offline-video">
                  manage storage
                </Link>
                <button className="button" disabled={!free} onClick={download}>
                  download
                </button>
              </div>
            </>
          )}
        </Dialog>
      )}
    </>
  );
}

export function VideoSettings() {
  const { files, history } = useVideos();
  const [sort, setSort] = useState("largest");
  const [selected, setSelected] = useState<string[]>([]);
  const [custom, setCustom] = useState(false);
  const options = [1, 2, 5, 10, 20];
  useEffect(() => {
    if (location.hash === "#offline-video" && files.eligible)
      document.getElementById("offline-video")?.scrollIntoView();
  }, [files.eligible]);
  const gb = files.limit / GB;
  if (!files.supported || (!files.eligible && !files.copies.length)) return null;
  const watched = files.copies.filter((row) => history.get(row.id).watched).map((row) => row.id);
  const rows = files.copies
    .slice()
    .sort((a, b) =>
      sort === "largest"
        ? b.size - a.size
        : sort === "oldest"
          ? a.date - b.date
          : Number(history.get(b.id).watched) - Number(history.get(a.id).watched),
    );
  const busy = files.transfer && !files.transfer.error;
  const setLimit = (n: number) => {
    if (n >= 0.1 && n <= 1000) {
      files.limit = Math.round(n * GB);
      files.update();
    }
  };
  function remove(ids: string[]) {
    void files
      .remove(ids)
      .then(() => setSelected([]))
      .catch((e) => toast.error(e.message));
  }
  return (
    <Section
      title="offline video"
      info="This browser can reclaim storage. Removing a download keeps the bookmark."
    >
      <div className="setting-row" id="offline-video">
        <label htmlFor="video-limit">
          storage limit
          <small style={{ display: "block" }}>
            {space(files.used)} used · {files.copies.length} videos
          </small>
        </label>
        <select
          id="video-limit"
          value={custom || !options.includes(gb) ? "custom" : gb}
          disabled={!!busy}
          onChange={(e) => {
            setCustom(e.target.value === "custom");
            setLimit(Number(e.target.value));
          }}
        >
          {options.map((n) => (
            <option key={n} value={n}>
              {n} GB
            </option>
          ))}
          <option value="custom">custom</option>
        </select>
      </div>
      {(custom || !options.includes(gb)) && (
        <div className="setting-row">
          <label htmlFor="custom-limit">limit in GB</label>
          <input
            id="custom-limit"
            type="number"
            min=".1"
            step=".1"
            max="1000"
            disabled={!!busy}
            defaultValue={gb}
            onBlur={(e) => {
              setLimit(e.target.valueAsNumber);
              e.target.value = String(files.limit / GB);
            }}
          />
        </div>
      )}
      <div className="setting-row">
        <span>quality</span>
        <Quality />
      </div>
      {busy && (
        <button className="text-action" onClick={() => files.cancel()}>
          cancel download
        </button>
      )}
      {rows.length > 0 && (
        <details open={location.hash === "#offline-video" || undefined}>
          <summary>manage downloads</summary>
          <div className="setting-row">
            <label htmlFor="video-sort">sort by</label>
            <select id="video-sort" value={sort} onChange={(e) => setSort(e.target.value)}>
              {["largest", "oldest", "watched"].map((k) => (
                <option key={k}>{k}</option>
              ))}
            </select>
          </div>
          {rows.map((row) => (
            <div className="setting-row video-file" key={row.id}>
              <label>
                <input
                  type="checkbox"
                  checked={selected.includes(row.id)}
                  onChange={(e) =>
                    setSelected(
                      e.target.checked
                        ? [...selected, row.id]
                        : selected.filter((i) => i !== row.id),
                    )
                  }
                />
                {row.title}
              </label>
              <span>{space(row.size)}</span>
              <button
                className="icon-button"
                aria-label={"remove " + row.title}
                onClick={() => remove([row.id])}
              >
                <Trash2 size={16} />
              </button>
            </div>
          ))}
          <div className="setting-row">
            {selected.length > 0 && (
              <ConfirmButton
                label="remove selected"
                confirmLabel="confirm"
                onConfirm={() => remove(selected)}
              />
            )}
            {watched.length > 0 && (
              <ConfirmButton
                label="remove watched"
                confirmLabel="confirm"
                onConfirm={() => remove(watched)}
              />
            )}
          </div>
        </details>
      )}
    </Section>
  );
}
