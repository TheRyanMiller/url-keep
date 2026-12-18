import { ArrowDownToLine, ArrowUpFromLine, Check, CloudCheck, Copy, QrCode, Trash2 } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { QRCodeSVG } from "qrcode.react";
import { haptic } from "../haptics";
import { useAuth, useOffline } from "../session";
import { toast } from "../toast";
import { Dialog, PasswordField, Segmented, copyToClipboard, formatError } from "../ui";
import { Section, SettingSwitch } from "./controls";
import { importLibrary } from "./transfer";

export async function copyWithToast(value: string, message: string) {
  try {
    await copyToClipboard(value);
    toast(message);
  } catch {
    toast.error("couldn’t copy");
  }
}

export function OfflineReading() {
  const { coverage, full, setFull } = useOffline();
  // An IndexedDB download count alone can't tell someone whether the app itself
  // will reopen on the train. The worker only takes control after all routes install.
  const [installed, setInstalled] = useState(() => !!navigator.serviceWorker?.controller);
  useEffect(() => {
    const worker = navigator.serviceWorker;
    if (!worker) return;
    const check = () => setInstalled(!!worker.controller);
    worker.addEventListener("controllerchange", check);
    check();
    return () => worker.removeEventListener("controllerchange", check);
  }, []);

  return (
    <Section title="offline reading">
      <div className="download-coverage">
        <div className="setting-row">
          <span>{coverage
          ? `${coverage.stored} of ${coverage.total} items on this device`
          : "Checking this device…"}</span>
          {coverage && coverage.total > 0 && coverage.stored === coverage.total &&
            <CloudCheck aria-label="All downloaded" role="img" size={20} />}
        </div>
        {coverage && coverage.total > 0 && coverage.stored < coverage.total &&
          <progress aria-label="Downloaded items" value={coverage.stored} max={coverage.total} />}
      </div>
      {!installed && (
        <p className="settings-note" role="status">
          {navigator.serviceWorker
            ? "Offline launch isn’t ready yet. Stay online until this message disappears. If it stays, allow site storage and reload."
            : "This browser can’t reopen URL Keep offline. Use HTTPS or localhost and allow site storage."}
        </p>
      )}
      <SettingSwitch
        checked={full}
        description="When off, this device keeps the latest 20 articles and X reads, plus any you open. Turning this on also asks the browser to keep downloads when space runs low. Some images still need a connection."
        label="Download the entire library"
        onChange={(enabled) => {
          setFull(enabled);
          // Only ask on an explicit download. A denial must never block the transfer.
          if (enabled) void navigator.storage?.persist?.().catch(() => {});
        }}
      />
    </Section>
  );
}

export function Connection() {
  const [showCode, setShowCode] = useState(false);
  const [copied, setCopied] = useState(false);
  const secure = location.protocol === "https:";

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1800);
    return () => window.clearTimeout(timer);
  }, [copied]);

  async function copyAddress() {
    try {
      await copyToClipboard(location.origin);
      setCopied(true);
      haptic("success");
    } catch {
      toast.error("Couldn’t copy the server address");
    }
  }

  return (
    <Section
      id="connect"
      info="Enter this address in the iPhone app or Chrome extension and sign in. Safari and Chrome can send the loaded page, including personalized text, to this server. Its operator can read saved articles. On iPhone, choose Share → URL Keep to save a page."
      title="connect a device"
    >
      <div className="server-address">
        <div className="setting-copy">
          <strong>{location.origin}</strong>
          <small className="settings-note" role="status">
            {copied ? "Address copied" : secure ? "iPhone app and Chrome extension" : "iPhone sharing needs HTTPS."}
          </small>
        </div>
        <div className="address-actions">
          <button className="icon-button" aria-label="Copy server address" title="Copy server address"
            onClick={() => void copyAddress()} type="button">
            {copied ? <Check className="copied" aria-hidden size={19} /> : <Copy aria-hidden size={18} />}
          </button>
          {secure && (
            <button aria-expanded={showCode} aria-label={showCode ? "Hide setup QR code" : "Show setup QR code"}
              className="icon-button" title="Setup QR code" data-haptic="light"
              onClick={() => setShowCode(value => !value)} type="button">
              <QrCode aria-hidden size={20} />
            </button>
          )}
        </div>
      </div>
      {showCode && secure && (
        <div className="qr-setup">
          <QRCodeSVG className="qr-code" marginSize={4} size={180} title="Server URL" value={location.origin} />
          <p className="settings-note">Scan with the URL Keep app on your iPhone.</p>
        </div>
      )}
    </Section>
  );
}

export function LibraryTransfer() {
  const auth = useAuth();
  const { online, refresh } = useOffline();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const picker = useRef<HTMLInputElement>(null);

  function download(format: "html" | "ndjson") {
    if (!auth.user) return;
    const query = new URLSearchParams({
      format,
      account: auth.user.id,
      epoch: auth.instance.epoch,
    });
    const link = document.createElement("a");
    link.href = "/api/account/export?" + query;
    link.target = "_blank";
    link.rel = "noopener";
    link.click();
    setMessage("Check downloads for progress or to cancel.");
  }

  async function importFile(file: File) {
    if (busy || !online) return;
    setBusy(true);
    try {
      setMessage(await importLibrary(auth.client, file, setMessage));
      haptic("success");
    } catch (error) {
      haptic("error");
      setMessage(formatError(error, "Transfer failed. Previously imported records are safe to retry."));
    } finally {
      await refresh(true);
      setBusy(false);
    }
  }

  return (
    <Section
      info="Exports hold your saved text and links, so keep the file private. Images and audio stay on their original servers. Import reads a URL Keep .ndjson export and skips URLs you already have."
      id="transfer"
      title="library transfer"
    >
      <button
        className="setting-action"
        disabled={busy || !online}
        onClick={() => download("ndjson")}
        type="button"
      >
        <ArrowDownToLine aria-hidden /> Export library <span className="format-label">NDJSON</span>
      </button>
      <button
        className="setting-action"
        disabled={busy || !online}
        onClick={() => download("html")}
        type="button"
      >
        <ArrowDownToLine aria-hidden /> Export bookmarks <span className="format-label">HTML</span>
      </button>
      <button
        className="setting-action"
        disabled={busy || !online}
        onClick={() => picker.current?.click()}
        type="button"
      >
        <ArrowUpFromLine aria-hidden /> {busy ? "Importing…" : "Import library"} <span className="format-label">NDJSON</span>
      </button>
      <input
        accept=".ndjson"
        aria-label="import a URL Keep .ndjson file"
        className="visually-hidden"
        disabled={busy || !online}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void importFile(file);
        }}
        ref={picker}
        tabIndex={-1}
        type="file"
      />
      <p className="settings-note" role="status">
        {message}
      </p>
    </Section>
  );
}

const CODE_KINDS = [
  { value: "invite", label: "Invite member" },
  { value: "recover", label: "Reset password" },
] as const;

/** The owner hands out one-time codes: to invite a member, or to reset a password. */
export function ManageAccess() {
  const { client } = useAuth();
  const { online } = useOffline();
  const [kind, setKind] = useState<"invite" | "recover">("invite");
  const [email, setEmail] = useState("");
  const [issued, setIssued] = useState<{ code: string; note: string } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const reset = () => {
    setIssued(null);
    setError("");
  };

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !online) return;
    reset();
    setBusy(true);
    try {
      const result = await client.issueCode(email, kind);
      setIssued({
        code: result.code,
        note: `Give this code privately to ${email}. Expires ${new Date(
          result.expires_at,
        ).toLocaleString()}.`,
      });
      haptic("success");
    } catch (caught) {
      haptic("error");
      setError(formatError(caught, "Couldn’t create a code."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section
      info="A one-time code lets someone new create an account, or lets a locked-out member choose a new password. They enter it on the sign-in page."
      title="manage access"
    >
      <form className="settings-form" onSubmit={onSubmit}>
        <Segmented
          disabled={busy}
          label="one-time code"
          onChange={(next) => {
            setKind(next);
            reset();
          }}
          options={CODE_KINDS}
          value={kind}
        />
        <div className="settings-form-row access-code">
          <label className="field">
            <span>Member email</span>
            <input
              autoCapitalize="none"
              autoComplete="off"
              disabled={busy}
              onChange={(event) => {
                setEmail(event.target.value);
                reset();
              }}
              required
              spellCheck={false}
              type="email"
              value={email}
            />
          </label>
          <button className="button button-secondary" disabled={!online || busy} type="submit">
            Create code
          </button>
        </div>
      </form>
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
      {issued ? (
        <div className="secret-output" role="status">
          <p className="settings-note">{issued.note}</p>
          <code aria-label="one-time code">{issued.code}</code>
          <div className="inline-actions">
            <button
              className="button button-small"
              onClick={() => void copyWithToast(issued.code, "code copied")}
              type="button"
            >
              Copy code
            </button>
            <button className="button button-secondary button-small" onClick={reset} type="button">
              Done
            </button>
          </div>
        </div>
      ) : null}
    </Section>
  );
}

function DeleteAccountDialog({ onClose }: { onClose: () => void }) {
  const { client, logout } = useAuth();
  const { online } = useOffline();
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !online) return;
    setError("");
    setBusy(true);
    try {
      await client.deleteAccount(password);
      await logout();
    } catch (caught) {
      haptic("error");
      setError(formatError(caught, "Couldn’t delete the account."));
      setBusy(false);
    }
  };

  return (
    <Dialog busy={busy} onClose={onClose} placement="top" title="Delete account?">
      <form className="stack" onSubmit={onSubmit}>
        <p>
          This permanently deletes your account, saved articles, shared links and recordings. It can’t
          be undone.
        </p>
        <PasswordField
          autoComplete="current-password"
          data-autofocus
          label="Confirm your password"
          onChange={(event) => setPassword(event.target.value)}
          required
          value={password}
        />
        {error ? (
          <p className="error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="dialog-actions">
          <button className="button button-secondary" disabled={busy} onClick={onClose} type="button">
            Cancel
          </button>
          <button
            className="button button-danger"
            disabled={!online || busy || !password}
            type="submit"
          >
            {busy ? "deleting…" : "Delete my account"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

export function DeleteAccount() {
  const { online } = useOffline();
  const [confirming, setConfirming] = useState(false);
  return (
    <Section
      info="Permanently removes your account, saved articles, shared links and recordings from this server."
      title="Delete account"
    >
      <button
        className="setting-action destructive"
        data-haptic="warning"
        disabled={!online}
        onClick={() => setConfirming(true)}
        type="button"
      >
        <Trash2 aria-hidden /> Delete my account…
      </button>
      {confirming ? <DeleteAccountDialog onClose={() => setConfirming(false)} /> : null}
    </Section>
  );
}
