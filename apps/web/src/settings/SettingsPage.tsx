import { PASSWORD_MIN_LENGTH, type TokenItem } from "@url-keep/shared";
import { Trash2 } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { useAuth, useOffline } from "../session";
import { PageHeader, copyToClipboard, formatDate, formatError } from "../ui";
import { lazy, Suspense } from "react";
import { LibrarySettings, AccountActions, Connection } from "./LibrarySettings";
const OfflineAudioSettings = lazy(() =>
  import("./OfflineAudioSettings").then((m) => ({ default: m.OfflineAudioSettings })),
);

function TokenRow({
  online,
  token,
  onRevoke,
}: {
  online: boolean;
  token: TokenItem;
  onRevoke: (id: string) => Promise<void>;
}) {
  const [armed, setArmed] = useState(false);

  useEffect(() => {
    if (!armed) {
      return;
    }

    const id = setTimeout(() => setArmed(false), 3000);
    return () => clearTimeout(id);
  }, [armed]);

  return (
    <div className="token-row">
      <span>
        {token.name} · {token.kind}
      </span>
      <span className="muted">expires {formatDate(token.expires_at)}</span>
      {token.current ? <span className="muted">current</span> : null}
      {!token.current ? (
        <button
          aria-label={armed ? "confirm revoke" : "revoke token"}
          className={`icon-action${armed ? " icon-action--danger" : ""}`}
          disabled={!online}
          onClick={() => {
            if (armed) {
              setArmed(false);
              void onRevoke(token.id);
            } else {
              setArmed(true);
            }
          }}
          title={
            online ? (armed ? "Confirm revoke" : "Revoke token") : "Revoking requires a connection"
          }
          type="button"
        >
          {armed ? "revoke?" : <Trash2 aria-hidden="true" size={16} strokeWidth={1.75} />}
        </button>
      ) : (
        <span className="icon-action-spacer" />
      )}
    </div>
  );
}

export function SettingsPage() {
  const auth = useAuth();
  const offline = useOffline();

  const [showPasswordForm, setShowPasswordForm] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passwordError, setPasswordError] = useState<string | null>(null);

  const [showTokenList, setShowTokenList] = useState(false);
  const [tokens, setTokens] = useState<TokenItem[]>([]);
  const [kind, setKind] = useState<"read" | "save">("save");
  const [tokenName, setTokenName] = useState("");
  const [createdToken, setCreatedToken] = useState<string | null>(null);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [copied, setCopied] = useState(false);

  const loadTokens = async () => {
    if (!offline.online) {
      return;
    }

    try {
      const response = await auth.client.listTokens();
      setTokens(response.items);
    } catch (caught) {
      setTokenError(formatError(caught, "load failed"));
    }
  };

  useEffect(() => {
    void loadTokens();
  }, [offline.online]);

  const onChangePassword = async (event: FormEvent) => {
    event.preventDefault();
    setPasswordError(null);

    if (!offline.online) {
      setPasswordError("updating password requires a connection");
      return;
    }

    if (newPassword !== confirmPassword) {
      setPasswordError("passwords do not match");
      return;
    }

    try {
      await auth.client.changePassword({
        current_password: currentPassword,
        new_password: newPassword,
      });
      await auth.logout();
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
    } catch (caught) {
      setPasswordError(formatError(caught, "update failed"));
    }
  };

  const onCreateToken = async (event: FormEvent) => {
    event.preventDefault();
    if (creating) return;
    setTokenError(null);
    setCopied(false);

    if (!offline.online) {
      setTokenError("creating tokens requires a connection");
      return;
    }

    setCreating(true);
    try {
      const response = await auth.client.createToken({ name: tokenName, kind });
      setCreatedToken(response.token);
      setTokenName("");
      await loadTokens();
    } catch (caught) {
      setTokenError(formatError(caught, "create failed"));
    } finally {
      setCreating(false);
    }
  };

  const onCopyToken = async () => {
    if (!createdToken) {
      return;
    }

    try {
      await copyToClipboard(createdToken);
      setCopied(true);
    } catch {
      setTokenError("copy failed");
    }
  };

  const onRevoke = async (id: string) => {
    if (!offline.online) {
      setTokenError("revoking tokens requires a connection");
      return;
    }

    try {
      await auth.client.revokeToken(id);
      setCreatedToken(null);
      await loadTokens();
    } catch (caught) {
      setTokenError(formatError(caught, "revoke failed"));
    }
  };

  return (
    <div className="page settings-page">
      <PageHeader back />
      <h1 className="page-title">settings</h1>

      <main className="settings-sections">
        {!offline.online ? (
          <p className="muted block-muted settings-offline-notice">
            online settings require a connection
          </p>
        ) : null}

        <section className="profile-section">
          <h2 className="section-title">connect a device</h2>
          <Connection />
          <div className="settings-section-body">
            <p className="settings-note">
              On iPhone, sign in once, then tap Share → URL Keep. Other apps can send a link.
            </p>
            <p className="muted settings-note">
              To pin it, swipe to More in the app row, tap Edit and move URL Keep to the top of
              Favorites.
            </p>
          </div>
        </section>

        <LibrarySettings />
        {auth.instance.capabilities.narration && (
          <Suspense fallback={null}>
            <OfflineAudioSettings />
            <p className="settings-note">
              Generating audio sends the article text to the configured narration provider, which stores
              the recording.
            </p>
          </Suspense>
        )}

        <section className="profile-section">
          <h2 className="section-title">account</h2>
          <div className="settings-section-body">
            <div className="settings-account-row">
              <p className="settings-account-email">{auth.user?.email ?? "signed in"}</p>
              <div className="inline-actions">
                <button
                  className="button secondary-button settings-button"
                  onClick={() => {
                    setShowPasswordForm((value) => !value);
                    setCurrentPassword("");
                    setNewPassword("");
                    setConfirmPassword("");
                    setPasswordError(null);
                  }}
                  type="button"
                >
                  {showPasswordForm ? "cancel" : "change password"}
                </button>
                <button
                  className="button secondary-button settings-button"
                  type="button"
                  onClick={() => void auth.logout()}
                >
                  sign out
                </button>
              </div>
            </div>
            {showPasswordForm ? (
              <form className="stack settings-form" onSubmit={onChangePassword}>
                <p className="settings-note">
                  Use at least {PASSWORD_MIN_LENGTH} characters. Changing your password signs out all
                  devices and revokes all tokens.
                </p>
                <label className="field">
                  <span>current password</span>
                  <input
                    autoComplete="current-password"
                    required
                    type="password"
                    value={currentPassword}
                    onChange={(event) => setCurrentPassword(event.target.value)}
                  />
                </label>
                <label className="field">
                  <span>new password</span>
                  <input
                    autoComplete="new-password"
                    minLength={PASSWORD_MIN_LENGTH}
                    required
                    type="password"
                    value={newPassword}
                    onChange={(event) => setNewPassword(event.target.value)}
                  />
                </label>
                <label className="field">
                  <span>confirm new password</span>
                  <input
                    autoComplete="new-password"
                    minLength={PASSWORD_MIN_LENGTH}
                    required
                    type="password"
                    value={confirmPassword}
                    onChange={(event) => setConfirmPassword(event.target.value)}
                  />
                </label>
                <button className="button settings-button" disabled={!offline.online} type="submit">
                  update password
                </button>
                {passwordError ? <p className="error">{passwordError}</p> : null}
              </form>
            ) : null}
          </div>
        </section>

        <AccountActions />
        <section className="profile-section">
          <h2 className="section-title">access tokens</h2>
          <div className="settings-section-body">
            <p className="muted settings-note">
              Manage signed-in devices and create tokens for integrations.
            </p>
            {createdToken ? (
              <section className="token-output">
                <p className="settings-note">copy this token now. it is shown once.</p>
                <code>{createdToken}</code>
                <div className="inline-actions">
                  <button
                    className="button settings-button"
                    onClick={() => void onCopyToken()}
                    type="button"
                  >
                    {copied ? "copied" : "copy token"}
                  </button>
                  <button
                    className="button secondary-button settings-button"
                    type="button"
                    onClick={() => setCreatedToken(null)}
                  >
                    done
                  </button>
                </div>
              </section>
            ) : null}

            {tokenError ? <p className="error">{tokenError}</p> : null}

            <button
              className="button secondary-button settings-button"
              onClick={() => setShowTokenList((value) => !value)}
              type="button"
            >
              {showTokenList ? "close token manager" : `manage tokens (${tokens.length})`}
            </button>

            {showTokenList ? (
              <div className="token-manager">
                <form className="settings-token-form" onSubmit={onCreateToken}>
                  <label className="field">
                    <span>token name</span>
                    <input
                      required
                      maxLength={80}
                      placeholder="e.g. import script"
                      value={tokenName}
                      onChange={(event) => setTokenName(event.target.value)}
                    />
                  </label>
                  <label className="field">
                    <span>permission</span>
                    <select
                      value={kind}
                      onChange={(e) => setKind(e.target.value === "save" ? "save" : "read")}
                    >
                      <option value="save">save links</option>
                      <option value="read">read library</option>
                    </select>
                  </label>
                  <button
                    className="button settings-button"
                    disabled={!offline.online || creating || !tokenName.trim()}
                    type="submit"
                  >
                    create token
                  </button>
                </form>
                <section className="token-list">
                  {tokens.map((token) => (
                    <TokenRow
                      key={token.id}
                      online={offline.online}
                      token={token}
                      onRevoke={onRevoke}
                    />
                  ))}
                </section>
              </div>
            ) : null}
          </div>
        </section>
      </main>
    </div>
  );
}
