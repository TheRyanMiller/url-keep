import { ApiError } from "@url-keep/api-client";
import { emailSchema, PASSWORD_MIN_LENGTH } from "@url-keep/shared";
import { ArrowLeft, Copy, KeyRound, Mail } from "lucide-react";
import {
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useSearchParams,
  type Location,
} from "react-router-dom";
import {
  useEffect,
  useLayoutEffect,
  useState,
  type ComponentType,
  type FormEvent,
  type ReactNode,
} from "react";
import { haptic, installHaptics } from "./haptics";
import { useShownLocation } from "./screen-transition";
import { AuthProvider, OfflineProvider, useAuth } from "./session";
import { useTheme } from "./theme";
import { toast, Toaster } from "./toast";
import { BrandLogo, PasswordField, StandaloneControls, copyToClipboard, formatError } from "./ui";
import { Library } from "./Library";
import { Videos } from "./video/context";
import { onDemand } from "./on-demand";

const SettingsPage = onDemand(() => import("./settings/SettingsPage").then(m => m.SettingsPage));
const ReaderPage = onDemand(() => import("./Reader").then(m => m.ReaderPage));
const PublicSharePage = onDemand(() => import("./Reader").then(m => m.PublicSharePage));
const XReader = onDemand(() => import("./x/XReader").then(m => m.default));
const Watch = onDemand(() => import("./video/Watch").then(m => m.default));

/**
 * Narration plays on across screens, so its player lives beside them. It is an extra: where its
 * code cannot be fetched, as it can be offline, the app carries on without it and asks again as
 * the reader moves about.
 */
function NarrationPlayer({ location }: { location: Location }) {
  const [Player, setPlayer] = useState<ComponentType<{ location: Location }> | null>(null);
  useEffect(() => {
    if (Player) return;
    let current = true;
    import("./audio/ArticleAudio").then(
      (mod) => {
        if (current) setPlayer(() => mod.MiniPlayer);
      },
      () => {},
    );
    return () => {
      current = false;
    };
  }, [Player, location.pathname]);
  return Player ? <Player location={location} /> : null;
}

// The list and its add-url dialog are one screen at three addresses.
const libraryPaths = ["/", "/add", "/save"];

function RequireAuth({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const location = useLocation();

  if (!auth.user) {
    const redirect = `${location.pathname}${location.search}`;
    return <Navigate replace to={`/login?redirect=${encodeURIComponent(redirect)}`} />;
  }

  return <>{children}</>;
}

function SetupHelp() {
  const commands = [
    ["Source", "npm start -- setup"],
    ["Docker Compose", "docker compose exec keep url-keep setup"],
    ["Executable", "./url-keep setup"],
    ["Installed CLI", "url-keep setup"],
    ["Development", "npm run dev:setup"],
  ];
  return (
    <details className="setup-help muted">
      <summary>Get a setup code</summary>
      <p>Run the command for your installation. It replaces the previous link or code.</p>
      <dl>
        {commands.map(([label, command]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>
              <code>{command}</code>
              <button
                aria-label={`Copy ${label} setup command`}
                className="icon-button"
                type="button"
                onClick={() => {
                  void copyToClipboard(command).then(
                    () => toast("command copied"),
                    () => toast.error("couldn’t copy"),
                  );
                }}
              >
                <Copy aria-hidden="true" size={16} />
              </button>
            </dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

function LoginPage() {
  const auth = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { hash, pathname, search } = useLocation();
  const [redeemed, setRedeemed] = useState(false);
  const setup = auth.instance.setup_required && !redeemed;
  const [linkCode, setLinkCode] = useState(() =>
    setup ? /^#setup=(uk_[a-f0-9]{64})$/.exec(hash)?.[1] : undefined,
  );
  // Keep the code in this form only. A reload or Back must not replay the link.
  useEffect(() => {
    if (hash.startsWith("#setup=")) navigate({ pathname, search }, { replace: true });
  }, [hash, navigate, pathname, search]);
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
    if (!emailSchema.safeParse(email).success) {
      setError("Enter a valid email address, such as you@example.com.");
      return;
    }
    setBusy(true);
    setError(null);

    let accepted = false;
    try {
      if (usingCode) {
        await auth.client.redeem(email, password, linkCode ?? code.trim());
        accepted = true;
      }
      const response = await auth.client.webLogin({
        email,
        password,
        client_name: "web app",
      });
      await auth.setSession(response.user);
      navigate(redirect, { replace: true });
    } catch (caught) {
      haptic("error");
      setBusy(false);
      if (accepted) {
        setLinkCode(undefined);
        setCode("");
        setRedeemed(true);
        setUsingCode(false);
        setError("Your password was saved. Sign in to open your library.");
      } else if (setup && caught instanceof ApiError && caught.code === "invalid_code") {
        setLinkCode(undefined);
        setError("Use the latest setup link or code. If you already created the account, reload to sign in.");
      } else {
        setError(formatError(caught, "login failed"));
      }
    }
  };

  return (
    <main className="page login-page">
      <header className="page-header">
        <BrandLogo />
        <StandaloneControls />
      </header>
      <form className="stack" onSubmit={onSubmit}>
        <h1 className="page-title">
          {setup ? "Create owner account" : usingCode ? "Set a password" : "Sign in to your library"}
        </h1>
        {setup && (
          <p className="muted">
            {linkCode
              ? "You’ll use this account to sign in and invite others. No verification email is sent."
              : "Open the private link in your server terminal or paste a one-time setup code below."}
          </p>
        )}
        {usingCode && !linkCode && (
          <>
            {setup ? <SetupHelp /> : (
              <p className="muted">
                Enter your invitation or recovery code, the matching email and a new password.
              </p>
            )}
            <label className="field">
              <span>{setup ? "Setup code" : "One-time code"}</span>
              <input
                autoCapitalize="none"
                autoComplete="one-time-code"
                autoCorrect="off"
                minLength={16}
                maxLength={256}
                onChange={(e) => setCode(e.target.value)}
                required
                spellCheck={false}
                type="password"
                value={code}
              />
            </label>
          </>
        )}
        <label className="field">
          <span>Email</span>
          <span className="input-affix">
            <Mail aria-hidden="true" size={17} />
            <input
              autoCapitalize="none"
              autoComplete="email"
              autoCorrect="off"
              maxLength={254}
              name="email"
              placeholder="you@example.com"
              onChange={(event) => setEmail(event.target.value)}
              required
              spellCheck={false}
              type="email"
              value={email}
            />
          </span>
        </label>
        <PasswordField
          autoComplete={usingCode ? "new-password" : "current-password"}
          key={usingCode ? "new" : "current"}
          label={usingCode ? "New password" : "Password"}
          minLength={usingCode ? PASSWORD_MIN_LENGTH : 1}
          maxLength={512}
          name="password"
          onChange={(event) => setPassword(event.target.value)}
          placeholder={usingCode ? `At least ${PASSWORD_MIN_LENGTH} characters` : undefined}
          required
          value={password}
        />
        {error ? (
          <p role="alert" className="error">
            {error}
          </p>
        ) : null}
        <button className="button button-block" data-haptic="light" disabled={busy} type="submit">
          {busy && <span aria-hidden="true" className="spinner" />}
          {busy
            ? "Signing in…"
            : setup
              ? "Create account"
              : usingCode
                ? "Set password and sign in"
                : "Sign in"}
        </button>
        {!setup && (
          <button
            type="button"
            className="login-alternative"
            disabled={busy}
            onClick={() => {
              setUsingCode(!usingCode);
              setCode("");
              setPassword("");
              setError(null);
            }}
          >
            {usingCode ? <ArrowLeft aria-hidden size={16} /> : <KeyRound aria-hidden size={16} />}
            {usingCode ? "Back to sign in" : "Use an invitation or recovery code"}
          </button>
        )}
      </form>
    </main>
  );
}

// Screens restore their own place: the list where it was left, an article at its saved position.
if ("scrollRestoration" in history) history.scrollRestoration = "manual";

const screenOf = (pathname: string) => (libraryPaths.includes(pathname) ? "/" : pathname);

// Rendered ahead of the routes so it runs first and a screen can then restore its own position.
function StartAtTop({ screen }: { screen: string }) {
  useLayoutEffect(() => {
    window.scrollTo(0, 0);
  }, [screen]);
  return null;
}

function AppRoutes() {
  const auth = useAuth();
  const location = useShownLocation(useLocation(), screenOf);

  return (
    <>
      <StartAtTop screen={screenOf(location.pathname)} />
      <Routes location={location}>
        <Route path="/login" element={<LoginPage />} />
        <Route
          element={
            <RequireAuth>
              <Library />
            </RequireAuth>
          }
        >
          {libraryPaths.map((path) => (
            <Route key={path} path={path} element={null} />
          ))}
        </Route>
        <Route
          path="/read/:id"
          element={
            <RequireAuth>
              <ReaderPage />
            </RequireAuth>
          }
        />
        <Route path="/x/:id" element={
          <RequireAuth>
            <XReader />
          </RequireAuth>
        } />
        <Route
          path="/watch/:id"
          element={
            <RequireAuth>
              <Watch />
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
      {auth.user && auth.instance.capabilities.narration ? <NarrationPlayer location={location} /> : null}
    </>
  );
}

export function App() {
  // Keeps the page in step with the saved theme and the system setting.
  useTheme();
  useEffect(() => installHaptics(), []);

  return (
    <>
      <AuthProvider>
        <OfflineProvider>
          <Videos>
            <AppRoutes />
          </Videos>
        </OfflineProvider>
      </AuthProvider>
      <Toaster />
    </>
  );
}
