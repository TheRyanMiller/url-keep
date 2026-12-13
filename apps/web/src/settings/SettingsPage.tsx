import { PASSWORD_MIN_LENGTH, type TokenItem } from "@url-keep/shared";
import { lazy, Suspense, useEffect, useState, type FormEvent } from "react";
import { haptic } from "../haptics";
import { useAuth, useOffline } from "../session";
import { toast } from "../toast";
import { PageHeader, PasswordField, formatDate, formatError } from "../ui";
import { AppearanceSettings } from "./AppearanceSettings";
import { ConfirmButton, Section } from "./controls";
import {
  Connection,
  DeleteAccount,
  LibraryTransfer,
  ManageAccess,
  OfflineReading,
  copyWithToast,
} from "./LibrarySettings";

const OfflineAudioSettings = lazy(() =>
  import("./OfflineAudioSettings").then((m) => ({ default: m.OfflineAudioSettings })),
);

const TOKEN_KINDS: Record<TokenItem["kind"], string> = {
  device: "device",
  web: "browser",
  read: "read token",
  save: "save token",
};

function Account() {
  const auth = useAuth();
  const { online } = useOffline();
  const [editing, setEditing] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setError(null);

    if (newPassword !== confirmPassword) {
      haptic("error");
      setError("passwords do not match");
      return;
    }

    setBusy(true);
    try {
      await auth.client.changePassword({
        current_password: currentPassword,
        new_password: newPassword,
      });
      toast("password updated · sign in again");
      await auth.logout();
    } catch (caught) {
      haptic("error");
      setError(formatError(caught, "update failed"));
      setBusy(false);
    }
  };

  return (
    <Section title="account">
      <div className="setting-row setting-row-wrap">
        <span className="setting-value">{auth.user?.email ?? "signed in"}</span>
        <div className="inline-actions">
          <button
            aria-expanded={editing}
            className="button button-secondary button-small"
            onClick={() => {
              setEditing((value) => !value);
              setCurrentPassword("");
              setNewPassword("");
              setConfirmPassword("");
              setError(null);
            }}
            type="button"
          >
            {editing ? "cancel" : "change password"}
          </button>
          <button
            className="button button-secondary button-small"
            onClick={() => void auth.logout()}
            type="button"
          >
            sign out
          </button>
        </div>
      </div>
      {editing ? (
        <form className="settings-form" onSubmit={onSubmit}>
          <p className="settings-note">
            At least {PASSWORD_MIN_LENGTH} characters. Changing it signs out every device and
            revokes all tokens.
          </p>
          <PasswordField
            autoComplete="current-password"
            label="current password"
            onChange={(event) => setCurrentPassword(event.target.value)}
            required
            value={currentPassword}
          />
          <PasswordField
            autoComplete="new-password"
            label="new password"
            minLength={PASSWORD_MIN_LENGTH}
            onChange={(event) => setNewPassword(event.target.value)}
            required
            value={newPassword}
          />
          <PasswordField
            autoComplete="new-password"
            label="confirm new password"
            minLength={PASSWORD_MIN_LENGTH}
            onChange={(event) => setConfirmPassword(event.target.value)}
            required
            value={confirmPassword}
          />
          {error ? (
            <p className="error" role="alert">
              {error}
            </p>
          ) : null}
          <div>
            <button className="button" disabled={!online || busy} type="submit">
              {busy ? "updating…" : "update password"}
            </button>
          </div>
        </form>
      ) : null}
    </Section>
  );
}

function TokenRow({
  online,
  token,
  onRevoke,
}: {
  online: boolean;
  token: TokenItem;
  onRevoke: (id: string) => void;
}) {
  return (
    <li className="token-row">
      <span className="token-copy">
        <span>{token.name}</span>
        <small>
          {TOKEN_KINDS[token.kind]}
          {token.last_used_at ? ` · used ${formatDate(token.last_used_at)}` : ""} · expires{" "}
          {formatDate(token.expires_at)}
        </small>
      </span>
      {token.current ? (
        <span className="badge">this session</span>
      ) : (
        <ConfirmButton
          confirmLabel="confirm revoke"
          disabled={!online}
          label="revoke"
          onConfirm={() => onRevoke(token.id)}
          subject={token.name}
        />
      )}
    </li>
  );
}

function AccessTokens() {
  const auth = useAuth();
  const { online } = useOffline();
  const [open, setOpen] = useState(false);
  const [tokens, setTokens] = useState<TokenItem[]>([]);
  const [kind, setKind] = useState<"read" | "save">("save");
  const [name, setName] = useState("");
  const [created, setCreated] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const load = async () => {
    if (!online) return;
    try {
      const response = await auth.client.listTokens();
      setTokens(response.items);
    } catch (caught) {
      setError(formatError(caught, "load failed"));
    }
  };

  useEffect(() => {
    void load();
  }, [online]);

  const onCreate = async (event: FormEvent) => {
    event.preventDefault();
    if (creating) return;
    setError(null);
    setCreating(true);
    try {
      const response = await auth.client.createToken({ name, kind });
      setCreated(response.token);
      setName("");
      haptic("success");
      await load();
    } catch (caught) {
      haptic("error");
      setError(formatError(caught, "create failed"));
    } finally {
      setCreating(false);
    }
  };

  const onRevoke = async (id: string) => {
    setError(null);
    try {
      await auth.client.revokeToken(id);
      setCreated(null);
      toast("revoked");
      await load();
    } catch (caught) {
      haptic("error");
      setError(formatError(caught, "revoke failed"));
    }
  };

  return (
    <Section
      info="Signed-in devices, and tokens you create for scripts and integrations."
      title="access tokens"
    >
      {created ? (
        <div className="secret-output" role="status">
          <p className="settings-note">Copy this token now. It is shown once.</p>
          <code>{created}</code>
          <div className="inline-actions">
            <button
              className="button button-small"
              onClick={() => void copyWithToast(created, "token copied")}
              type="button"
            >
              copy token
            </button>
            <button
              className="button button-secondary button-small"
              onClick={() => setCreated(null)}
              type="button"
            >
              done
            </button>
          </div>
        </div>
      ) : null}
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
      <div>
        <button
          aria-expanded={open}
          className="button button-secondary button-small"
          onClick={() => setOpen((value) => !value)}
          type="button"
        >
          {open ? "close token manager" : `manage tokens (${tokens.length})`}
        </button>
      </div>
      {open ? (
        <>
          <form className="settings-form" onSubmit={onCreate}>
            <div className="settings-form-row">
              <label className="field">
                <span>token name</span>
                <input
                  maxLength={80}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="e.g. import script"
                  required
                  value={name}
                />
              </label>
              <label className="field">
                <span>permission</span>
                <select
                  onChange={(event) => setKind(event.target.value === "save" ? "save" : "read")}
                  value={kind}
                >
                  <option value="save">save links</option>
                  <option value="read">read library</option>
                </select>
              </label>
              <button
                className="button button-secondary"
                disabled={!online || creating || !name.trim()}
                type="submit"
              >
                create token
              </button>
            </div>
          </form>
          {tokens.length ? (
            <ul className="token-list">
              {tokens.map((token) => (
                <TokenRow
                  key={token.id}
                  online={online}
                  onRevoke={(id) => void onRevoke(id)}
                  token={token}
                />
              ))}
            </ul>
          ) : null}
        </>
      ) : null}
    </Section>
  );
}

export function SettingsPage() {
  const auth = useAuth();
  const { online } = useOffline();

  return (
    <div className="page settings-page">
      <PageHeader back />
      <h1 className="page-title">settings</h1>
      {!online ? (
        <p className="settings-note settings-offline" role="status">
          You’re offline. Settings that need the server are paused until you reconnect.
        </p>
      ) : null}

      <main className="settings-sections">
        <AppearanceSettings />
        <OfflineReading />
        {auth.instance.capabilities.narration ? (
          <Suspense fallback={null}>
            <OfflineAudioSettings />
          </Suspense>
        ) : null}
        <Connection />
        <LibraryTransfer />
        <Account />
        <AccessTokens />
        {auth.user?.owner ? <ManageAccess /> : <DeleteAccount />}
      </main>
    </div>
  );
}
