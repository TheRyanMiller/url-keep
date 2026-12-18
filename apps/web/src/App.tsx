import { PASSWORD_MIN_LENGTH } from "@url-keep/shared";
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
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useState,
  type ComponentType,
  type FormEvent,
  type ReactNode,
} from "react";
import { haptic, installHaptics } from "./haptics";
import { TransitionHold, useShownLocation } from "./screen-transition";
import { AuthProvider, OfflineProvider, useAuth } from "./session";
import { useTheme } from "./theme";
import { Toaster } from "./toast";
import { BrandLogo, PasswordField, StandaloneControls, formatError } from "./ui";
import { Library } from "./Library";
import { Videos } from "./video/context";
import { ReaderPage, PublicSharePage } from "./Reader";
import { freshImport } from "./fresh-import";

const SettingsPage = lazy(() =>
  freshImport(() => import("./settings/SettingsPage")).then(({ SettingsPage }) => ({ default: SettingsPage })),
);
const XReader = lazy(() => freshImport(() => import("./x/XReader")));
const Watch = lazy(() => freshImport(() => import("./video/Watch")));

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
      haptic("error");
      setBusy(false);
      setError(formatError(caught, "login failed"));
    }
  };

  return (
    <div className="page login-page">
      <header className="page-header">
        <BrandLogo />
        <StandaloneControls />
      </header>
      <form className="stack" onSubmit={onSubmit}>
        <h1 className="page-title">
          {setup ? "create owner account" : usingCode ? "use a code" : "sign in"}
        </h1>
        {usingCode && (
          <>
            <p className="muted">
              {setup
                ? "Enter the one-time code shown in your server terminal. Run ./url-keep setup for a new code."
                : "Enter your invitation or recovery code, the matching email and a new password."}
            </p>
            <label className="field">
              <span>{setup ? "setup code" : "one-time code"}</span>
              <input
                autoCapitalize="none"
                autoComplete="one-time-code"
                autoCorrect="off"
                minLength={16}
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
          <span>email</span>
          <input
            autoCapitalize="none"
            autoComplete="email"
            autoCorrect="off"
            name="email"
            onChange={(event) => setEmail(event.target.value)}
            required
            spellCheck={false}
            type="email"
            value={email}
          />
        </label>
        <PasswordField
          autoComplete={usingCode ? "new-password" : "current-password"}
          key={usingCode ? "new" : "current"}
          label={usingCode ? "new password" : "password"}
          minLength={usingCode ? PASSWORD_MIN_LENGTH : 1}
          name="password"
          onChange={(event) => setPassword(event.target.value)}
          placeholder={usingCode ? `at least ${PASSWORD_MIN_LENGTH} characters` : undefined}
          required
          value={password}
        />
        {error ? (
          <p role="alert" className="error">
            {error}
          </p>
        ) : null}
        <button className="button button-block" data-haptic="light" disabled={busy} type="submit">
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
            disabled={busy}
            onClick={() => {
              setUsingCode(!usingCode);
              setCode("");
              setPassword("");
              setError(null);
            }}
          >
            {usingCode ? "back to sign in" : "use an invitation or recovery code"}
          </button>
        )}
      </form>
    </div>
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
            <Suspense fallback={<TransitionHold />}><XReader /></Suspense>
          </RequireAuth>
        } />
        <Route
          path="/watch/:id"
          element={
            <RequireAuth>
              <Suspense fallback={<TransitionHold />}>
                <Watch />
              </Suspense>
            </RequireAuth>
          }
        />
        <Route path="/s/:token" element={<PublicSharePage />} />
        <Route
          path="/settings"
          element={
            <RequireAuth>
              <Suspense fallback={<TransitionHold />}>
                <SettingsPage />
              </Suspense>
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
