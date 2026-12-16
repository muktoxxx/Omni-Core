import { useEffect, useRef, useState } from "react";
import { api, ApiError, errorText, refreshAll, savedServer } from "../lib/api";
import { classifyLoginFailure, loginFailureMessage, normalizeServerUrl } from "../app/connection";
import { Logo } from "../app/ui";
import { importNativeConnection, isNative, nativeConnectionBackup, offerSaveCredential, pickNativeConnection, saveNativeConnection, savedPasswordCredential } from "../app/native";

type Mode = "password" | "token" | "setup";
const input = "min-h-12 w-full rounded-[12px] border border-line bg-raised px-4 py-3 text-[16px] text-fg outline-none focus:border-accent";
const label = "text-[15px] font-semibold";

export function Login({ onDone }: { onDone: () => void }) {
  const [mode, setMode] = useState<Mode>("password");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [token, setToken] = useState("");
  const [server, setServer] = useState(savedServer());
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [backup, setBackup] = useState<{ found: boolean; server?: string }>({ found: false });
  const [restoring, setRestoring] = useState(false);
  // After a reinstall there is no saved login: check Downloads for the
  // connection backup and offer one-tap restore before asking for a password.
  // Prefill the server field from the backup so the user sees where Restore
  // will sign in. (After uninstall/reinstall Android may hide the old
  // install's Downloads file; then found=false and Restore opens a picker.)
  useEffect(() => {
    void nativeConnectionBackup().then((b) => {
      setBackup(b);
      if (b.found && b.server) setServer((s) => s || (normalizeServerUrl(b.server!) ?? b.server!));
    });
    // No account yet on this server? Offer setup first. (Best-effort: the
    // server address may not be filled in yet on Android.)
    void api
      .me()
      .then((me) => {
        if (!me.authenticated && me.hasUser === false) setMode("setup");
      })
      .catch(() => {});
  }, []);

  const finish = async (base: string, credential: string) => {
    saveNativeConnection(base, credential);
    await refreshAll();
    onDone();
  };

  const signInToken = async (rawServer: string, tok: string) => {
    const base = normalizeServerUrl(rawServer);
    if (base === null) {
      setError(loginFailureMessage("bad-address", rawServer.trim()));
      return false;
    }
    setServer(base);
    setToken(tok);
    try {
      await api.login(tok, base);
      await finish(base, tok);
      return true;
    } catch (err) {
      setError(loginFailureMessage(classifyLoginFailure(err), base));
      return false;
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const base = normalizeServerUrl(server);
      if (base === null) {
        setError(loginFailureMessage("bad-address", server.trim()));
        return;
      }
      setServer(base);
      if (mode === "token") {
        await signInToken(base, token);
      } else if (mode === "password") {
        const r = await api.loginPassword(username.trim(), password, base);
        await offerSaveCredential(username.trim(), password);
        await finish(base, r.sessionToken);
      } else {
        if (password !== confirm) {
          setError("The two passwords don't match. Type the same password twice.");
          return;
        }
        const r = await api.setupUser(username.trim(), password, token.trim(), base);
        await offerSaveCredential(username.trim(), password);
        await finish(base, r.sessionToken);
      }
    } catch (err) {
      // Server messages (wrong password, validation, setup guard) are already
      // human; only network/address failures get the connection wording.
      if (err instanceof ApiError && err.status > 0) setError(errorText(err, "Sign-in didn't work. Check your details and try again."));
      else setError(loginFailureMessage(classifyLoginFailure(err), normalizeServerUrl(server) || server.trim()));
    } finally {
      setBusy(false);
    }
  };

  const restore = async () => {
    setRestoring(true);
    setError("");
    try {
      let c: { server: string; token: string };
      try {
        c = await importNativeConnection();
      } catch (err) {
        if (classifyLoginFailure(err) !== "backup-missing") throw err;
        c = await pickNativeConnection();
      }
      if (!c.token) throw Object.assign(new Error("backup has no password"), { code: "backup_unreadable" });
      // The backup holds either the main API token (old installs) or a signed
      // session token (username/password installs). Token login only accepts
      // the main token, so try that first, then use the credential as bearer.
      const ok = await signInToken(c.server, c.token);
      if (!ok) {
        const base = normalizeServerUrl(c.server);
        if (base !== null) {
          localStorage.setItem("oc-server", base);
          localStorage.setItem("oc-token", c.token);
          const me = await api.me().catch(() => null);
          if (me?.authenticated) {
            setError("");
            await finish(base, c.token);
          }
        }
      }
    } catch (err) {
      setError(loginFailureMessage(classifyLoginFailure(err), normalizeServerUrl(server) || server.trim()));
    } finally {
      setRestoring(false);
    }
  };

  // Keep the card inside the *visible* viewport. Android WebView pads the
  // IME inset natively, so 100dvh stays full-height while the visible area
  // shrinks; sizing the shell from visualViewport (and never scrollIntoView
  // "center", which shoved the form up over a void) anchors it above the
  // keyboard with no empty area below.
  const shellRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const vv = window.visualViewport;
    const shell = shellRef.current;
    if (!vv || !shell) return;
    const apply = () => shell.style.setProperty("--vv-h", `${vv.height}px`);
    apply();
    vv.addEventListener("resize", apply);
    return () => vv.removeEventListener("resize", apply);
  }, []);
  const keepVisible = (e: React.FocusEvent<HTMLInputElement>) => {
    const el = e.currentTarget;
    window.setTimeout(() => {
      const shell = shellRef.current;
      if (!shell) return;
      const r = el.getBoundingClientRect();
      const sr = shell.getBoundingClientRect();
      if (r.bottom > sr.bottom - 12) shell.scrollTop += r.bottom - sr.bottom + 24;
      else if (r.top < sr.top + 12) shell.scrollTop -= sr.top - r.top + 24;
    }, 300);
  };
  const switchMode = (m: Mode) => {
    setMode(m);
    setError("");
  };
  const canSubmit =
    !busy &&
    (mode === "token" ? !!token : mode === "password" ? !!username.trim() && !!password : !!username.trim() && password.length >= 10 && !!confirm);

  return (
    <main ref={shellRef} className="login-shell tg">
      <form method="post" action="#" onSubmit={submit} className="login-card flex w-full flex-col gap-3 rounded-[22px] bg-panel p-5 sm:p-7" style={{ boxShadow: "var(--tg-ring)" }}>
        <div className="flex items-center gap-2.5">
          <Logo size={36} />
          <h1 className="m-0 font-display text-[20px] font-extrabold">OmniCore</h1>
        </div>
        <label htmlFor="server" className={label}>
          Server address <span className="font-normal text-muted">(Android app only — leave empty in a browser)</span>
        </label>
        <input id="server" name="server" type="text" inputMode="url" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} placeholder="https://omnicore.example.com" value={server} onChange={(e) => setServer(e.target.value)} className={input} onFocus={keepVisible} />

        {mode !== "token" && (
          <>
            <label htmlFor="username" className={label}>{mode === "setup" ? "Choose a username" : "Username"}</label>
            <input id="username" name="username" type="text" autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={username} onChange={(e) => setUsername(e.target.value)} className={input} onFocus={keepVisible} />
            <label htmlFor="password" className={label}>{mode === "setup" ? "Choose a password (10+ characters)" : "Password"}</label>
            <input id="password" name="password" type="password" autoComplete={mode === "setup" ? "new-password" : "current-password"} value={password} onChange={(e) => setPassword(e.target.value)} className={input} onFocus={keepVisible} />
          </>
        )}
        {mode === "setup" && (
          <>
            <label htmlFor="confirm" className={label}>Repeat password</label>
            <input id="confirm" name="confirm-password" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} className={input} onFocus={keepVisible} />
            <label htmlFor="token" className={label}>
              Current API token <span className="font-normal text-muted">(proves this server is yours)</span>
            </label>
            <input id="token" name="api-token" type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} className={input} onFocus={keepVisible} />
            <p className="m-0 text-[13.5px] leading-snug text-muted">
              Find it on your server: <code className="font-mono">cat data/api-token</code> (or <code className="font-mono">API_TOKEN</code> in <code className="font-mono">.env</code>). After this, you sign in with your username and password; the token stays for scripts and giving someone read-only access.
            </p>
          </>
        )}
        {mode === "token" && (
          <>
            <label htmlFor="token" className={label}>API token</label>
            <input id="token" name="password" type="password" autoComplete="current-password" value={token} onChange={(e) => setToken(e.target.value)} className={input} onFocus={keepVisible} />
            <p className="m-0 text-[13.5px] leading-snug text-muted">
              Find it on your server: <code className="font-mono">cat data/api-token</code> (or <code className="font-mono">API_TOKEN</code> in <code className="font-mono">.env</code> if you set one).
            </p>
          </>
        )}
        {error && <p role="alert" className="m-0 text-sm text-danger">{error}</p>}
        {isNative() && mode === "password" && (
          <button type="button" className="h-11 rounded-[14px] text-[15px] font-medium" style={{ background: "var(--tg-chip)" }}
            onClick={async () => {
              const cred = await savedPasswordCredential();
              if (cred) { setUsername(cred.username); setPassword(cred.password); setError(""); }
              else setError("No saved password found for OmniCore in your password manager yet — sign in once and you'll be asked to save it.");
            }}>
            Use saved password
          </button>
        )}
        <button type="submit" disabled={!canSubmit} className="h-12 rounded-[14px] bg-accent text-[16px] font-semibold text-[var(--tg-accent-fg)] disabled:opacity-50">
          {mode === "setup" ? "Create account" : "Sign in"}
        </button>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {mode !== "password" && (
            <button type="button" className="text-[14px] font-medium" style={{ color: "var(--tg-link)" }} onClick={() => switchMode("password")}>
              Use username and password
            </button>
          )}
          {mode !== "token" && (
            <button type="button" className="text-[14px] font-medium" style={{ color: "var(--tg-link)" }} onClick={() => switchMode("token")}>
              Use API token instead
            </button>
          )}
          {mode !== "setup" && (
            <button type="button" className="text-[14px] font-medium" style={{ color: "var(--tg-link)" }} onClick={() => switchMode("setup")}>
              First time? Create your account
            </button>
          )}
        </div>
        {isNative() && (
          <div className="flex flex-col gap-1.5">
            {backup.found && (
              <p role="status" className="m-0 rounded-[12px] px-3.5 py-2.5 text-[13.5px] leading-snug" style={{ background: "var(--tg-note-bg)", color: "var(--tg-note-fg)" }}>
                Found your saved login in Downloads{backup.server ? <> for <b>{backup.server}</b></> : null}. Restore it instead of typing the password.
              </p>
            )}
            <button type="button" disabled={restoring} onClick={() => void restore()} className="h-11 rounded-[14px] text-[15px] font-medium disabled:opacity-50" style={{ background: "var(--tg-chip)" }}>
              {restoring ? "Restoring…" : "Restore connection from Downloads"}
            </button>
            <p className="m-0 text-[13px] leading-snug text-muted">After a reinstall, Android may ask you to pick <code className="font-mono">omnicore-connection.json</code> in Downloads — the old install's file is hidden from the new app until you pick it.</p>
          </div>
        )}
        <p className="m-0 text-[13.5px] leading-snug text-muted">You stay signed in for 30 days on this device.</p>
      </form>
    </main>
  );
}
