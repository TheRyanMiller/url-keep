import { PASSWORD_MIN_LENGTH } from "@url-keep/shared";
import { Navigate, Route, Routes, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useLayoutEffect, useState, type FormEvent, type ReactNode } from "react";
import { AuthProvider, OfflineProvider, useAuth } from "./session";
import { BrandLogo, StandaloneControls, formatError } from "./ui";
import { Library } from "./Library";
import { SavePage } from "./SavePage";
import { ReaderPage, PublicSharePage } from "./Reader";
import { SettingsPage } from "./settings/SettingsPage";

function RequireAuth({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const location = useLocation();

  if (!auth.user) {
    const redirect = `${location.pathname}${location.search}`;
    return <Navigate replace to={`/login?redirect=${encodeURIComponent(redirect)}`} />;
  }

  return <>{children}</>;
}

function LoginPage() {
  const auth = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const setup = auth.instance.setup_required;
  const [usingCode, setUsingCode] = useState(setup);
  const [code, setCode] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const next = searchParams.get("redirect") || "/";
  const redirect = /^\/(?![\\/])/.test(next) ? next : "/";
  if (auth.user) return <Navigate replace to={redirect} />;

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);

    try {
      if (usingCode) await auth.client.redeem(email, password, code);
      const response = await auth.client.webLogin({
        email,
        password,
        client_name: "web app",
      });
      auth.setSession(response.user);
      navigate(redirect, { replace: true });
    } catch (caught) {
      setBusy(false);
      setError(formatError(caught, "login failed"));
    }
  };

  return (
    <div className="page narrow login-page">
      <header className="page-header standalone-header">
        <BrandLogo />
        <StandaloneControls />
      </header>
      <form className="stack" onSubmit={onSubmit}>
        {usingCode && (
          <>
            <h1 className="page-title">{setup ? "create owner account" : "use a code"}</h1>
            <p className="muted">
              {setup
                ? "Enter the one-time code shown in your server terminal. Run ./url-keep setup for a new code."
                : "Enter your invitation or recovery code, the matching email and a new password."}
            </p>
            <label className="field">
              <span>{setup ? "setup code" : "one-time code"}</span>
              <input
                autoComplete="one-time-code"
                type="password"
                required
                minLength={16}
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
            </label>
          </>
        )}
        <label className="field">
          <span>email</span>
          <input
            autoComplete="email"
            required
            name="email"
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </label>
        <label className="field">
          <span>password</span>
          <input
            autoComplete={usingCode ? "new-password" : "current-password"}
            minLength={usingCode ? PASSWORD_MIN_LENGTH : 1}
            placeholder={usingCode ? `at least ${PASSWORD_MIN_LENGTH} characters` : undefined}
            required
            name="password"
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </label>
        <button className="button" disabled={busy} type="submit">
          {busy
            ? "signing in…"
            : setup
              ? "create account"
              : usingCode
                ? "set password and sign in"
                : "sign in"}
        </button>
        {!setup && (
          <button
            type="button"
            className="text-action"
            onClick={() => {
              setUsingCode(!usingCode);
              setPassword("");
              setError(null);
            }}
          >
            {usingCode ? "back to sign in" : "use an invitation or recovery code"}
          </button>
        )}
        {error ? (
          <p role="alert" className="error">
            {error}
          </p>
        ) : null}
      </form>
    </div>
  );
}

function AppRoutes() {
  const location = useLocation();

  useLayoutEffect(() => {
    window.scrollTo(0, 0);
    if (!/^\/(?:read|s)\//.test(location.pathname)) {
      delete document.documentElement.dataset.readerTheme;
    }
  }, [location.pathname]);

  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route
        path="/"
        element={
          <RequireAuth>
            <Library />
          </RequireAuth>
        }
      />
      <Route
        path="/add"
        element={
          <RequireAuth>
            <SavePage />
          </RequireAuth>
        }
      />
      <Route
        path="/save"
        element={
          <RequireAuth>
            <SavePage shared />
          </RequireAuth>
        }
      />
      <Route
        path="/read/:id"
        element={
          <RequireAuth>
            <ReaderPage />
          </RequireAuth>
        }
      />
      <Route path="/s/:token" element={<PublicSharePage />} />
      <Route
        path="/settings"
        element={
          <RequireAuth>
            <SettingsPage />
          </RequireAuth>
        }
      />
      <Route path="*" element={<Navigate replace to="/" />} />
    </Routes>
  );
}

export function App() {
  return (
    <AuthProvider>
      <OfflineProvider>
        <AppRoutes />
      </OfflineProvider>
    </AuthProvider>
  );
}
