import { useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { useAuth, useOffline } from "../session";
import { formatError, copyToClipboard } from "../ui";
import { importLibrary } from "./transfer";

export function LibrarySettings() {
  const auth = useAuth();
  const { online, coverage, full, setFull, refresh } = useOffline();
  const [message, status] = useState("");
  const [busy, setBusy] = useState(false);
  async function run(action: () => Promise<string>) {
    if (busy) return;
    setBusy(true);
    try {
      status(await action());
    } catch (error) {
      status(formatError(error, "Transfer failed. Previously imported records are safe to retry."));
    } finally {
      setBusy(false);
    }
  }
  function download(format: "html" | "ndjson") {
    if (!auth.user) return;
    const query = new URLSearchParams({ format, account: auth.user.id, epoch: auth.instance.epoch });
    const link = document.createElement("a");
    link.href = "/api/account/export?" + query;
    link.target = "_blank";
    link.rel = "noopener";
    link.click();
    status("Check downloads for progress or to cancel.");
  }
  return (
    <>
      <section className="profile-section">
        <h2 className="section-title">offline reading</h2>
        <div className="settings-section-body">
          <div className="settings-inline-row">
            <span>
              {coverage.stored} of {coverage.total} articles on this device
            </span>
            <button className="text-action" disabled={!online} onClick={() => void refresh()}>
              retry downloads
            </button>
          </div>
          <label className="settings-inline-row">
            download the entire library
            <input type="checkbox" checked={full} onChange={(e) => setFull(e.target.checked)} />
          </label>
          <p className="muted settings-note">
            By default, this device downloads the 20 most recently updated articles and anything you
            open. Images may require a connection.
          </p>
        </div>
      </section>
      <section className="profile-section">
        <h2 className="section-title">library transfer</h2>
        <div className="settings-section-body">
          <p className="settings-note">
            The private export includes saved text and links. Images and audio stay on their original
            servers. Keep the file private.
          </p>
          <div className="inline-actions">
            <button
              className="button secondary-button"
              disabled={busy || !online}
              onClick={() => download("ndjson")}
            >
              export library
            </button>
            <button className="text-action" disabled={busy || !online} onClick={() => download("html")}>
              bookmarks HTML
            </button>
          </div>
          <label className="field">
            <span>import a URL Keep .ndjson file · skip existing URLs</span>
            <input
              type="file"
              accept=".ndjson"
              disabled={busy || !online}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file)
                  void run(async () => {
                    try {
                      return await importLibrary(auth.client, file, status);
                    } finally {
                      await refresh(true);
                    }
                  });
              }}
            />
          </label>
          <span role="status" className="muted settings-note">
            {message}
          </span>
        </div>
      </section>
    </>
  );
}

export function Connection() {
  return (
    <div className="settings-section-body">
      <p className="settings-note">
        Enter this server in URL Keep on iPhone or in the Chrome extension.
      </p>
      <strong className="server-name">{location.origin}</strong>
      {location.protocol === "https:" ? (
        <details>
          <summary>show setup QR code</summary>
          <QRCodeSVG value={location.origin} size={152} marginSize={4} title="Server URL" />
        </details>
      ) : (
        <p className="muted settings-note">
          Use an HTTPS address reachable by your phone to connect iPhone sharing.
        </p>
      )}
      <p className="muted settings-note">
        Safari and Chrome can send the loaded page, including personalized text, to this server. Its
        operator can read saved articles.
      </p>
    </div>
  );
}

export function AccountActions() {
  const { user, client, logout } = useAuth();
  const { online } = useOffline();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [kind, setKind] = useState<"invite" | "recover">("invite");
  const [code, setCode] = useState("");
  const [notice, setNotice] = useState("");
  return (
    <section className="profile-section">
      <h2 className="section-title">{user?.owner ? "manage access" : "delete account"}</h2>
      <div className="settings-section-body">
        {user?.owner ? (
          <form
            className="stack"
            onSubmit={async (e) => {
              e.preventDefault();
              setCode("");
              setNotice("");
              try {
                const result = await client.issueCode(email, kind);
                setCode(result.code);
                setNotice(
                  `Give this code privately to ${email}. Expires ${new Date(result.expires_at).toLocaleString()}.`,
                );
              } catch (error) {
                setNotice(formatError(error, "Couldn’t create a code."));
              }
            }}
          >
            <label className="field">
              <span>one-time code</span>
              <select
                value={kind}
                onChange={(e) => {
                  setKind(e.target.value === "invite" ? "invite" : "recover");
                  setCode("");
                  setNotice("");
                }}
              >
                <option value="invite">invite a new member</option>
                <option value="recover">reset a member’s password</option>
              </select>
            </label>
            <input
              aria-label="member email"
              type="email"
              required
              value={email}
              placeholder="member email"
              onChange={(e) => {
                setEmail(e.target.value);
                setCode("");
                setNotice("");
              }}
            />
            <button className="button secondary-button" disabled={!online}>
              create code
            </button>
            {code && (
              <>
                <input
                  readOnly
                  aria-label="one-time code"
                  value={code}
                  onFocus={(e) => e.target.select()}
                />
                <button
                  type="button"
                  className="text-action"
                  onClick={() => void copyToClipboard(code)}
                >
                  copy code
                </button>
              </>
            )}
          </form>
        ) : (
          <details>
            <summary>permanently delete my library</summary>
            <form
              className="stack settings-form"
              onSubmit={async (e) => {
                e.preventDefault();
                if (!confirm("Permanently delete your account, articles, shared links and recordings?"))
                  return;
                try {
                  await client.deleteAccount(password);
                  await logout();
                } catch (error) {
                  setNotice(formatError(error, "Couldn’t delete the account."));
                }
              }}
            >
              <input
                required
                type="password"
                autoComplete="current-password"
                placeholder="confirm password"
                aria-label="confirm password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
              <button className="button" disabled={!online}>
                delete my account
              </button>
            </form>
          </details>
        )}
        {notice && (
          <p className="settings-note" role="status">
            {notice}
          </p>
        )}
      </div>
    </section>
  );
}
