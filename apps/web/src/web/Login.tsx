import { useEffect, useState } from "react";
import { api, refreshAll, savedServer } from "../lib/api";
import { classifyLoginFailure, loginFailureMessage, normalizeServerUrl } from "../app/connection";
import { importNativeConnection, isNative, nativeConnectionBackup, pickNativeConnection, saveNativeConnection } from "../app/native";

export function Login({ onDone }: { onDone: () => void }) {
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
  }, []);
  const signIn = async (rawServer: string, password: string) => {
    const base = normalizeServerUrl(rawServer);
    if (base === null) {
      setError(loginFailureMessage("bad-address", rawServer.trim()));
      return false;
    }
    // Show exactly what will be used, and keep it filled on failure so
    // Sign in can be tapped again without re-restoring.
    setServer(base);
    setToken(password);
    try {
      await api.login(password, base);
      saveNativeConnection(base, password);
      await refreshAll();
      onDone();
      return true;
    } catch (err) {
      setError(loginFailureMessage(classifyLoginFailure(err), base));
      return false;
    }
  };
  const restore = async () => {
    setRestoring(true); setError("");
    try {
      let c: { server: string; token: string };
      try {
        c = await importNativeConnection();
      } catch (err) {
        // Scoped storage: the reinstalled app cannot see the previous
        // install's Downloads file. Let the user pick it; picking grants
        // access. Any other read failure is reported as-is.
        if (classifyLoginFailure(err) !== "backup-missing") throw err;
        c = await pickNativeConnection();
      }
      if (!c.token) throw Object.assign(new Error("backup has no password"), { code: "backup_unreadable" });
      await signIn(c.server, c.token);
    } catch (err) {
      setError(loginFailureMessage(classifyLoginFailure(err), normalizeServerUrl(server) || server.trim()));
    } finally { setRestoring(false); }
  };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await signIn(server, token);
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className="tg flex min-h-full items-center justify-center px-5">
      <form onSubmit={submit} className="flex w-full max-w-sm flex-col gap-4 rounded-[22px] bg-panel p-7" style={{ boxShadow: "var(--tg-ring)" }}>
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent text-[15px] font-bold text-[var(--tg-accent-fg)]">O</div>
          <h1 className="m-0 font-display text-[20px] font-extrabold">OmniCore</h1>
        </div>
        <label htmlFor="server" className="text-[15px] font-semibold">Server address <span className="font-normal text-muted">(Android app only — leave empty in a browser)</span></label>
        <input id="server" type="text" inputMode="url" autoComplete="url" placeholder="https://omnicore.example.com" value={server} onChange={(e) => setServer(e.target.value)} className="rounded-[12px] bg-raised px-3.5 py-3 text-[16px] text-fg outline-none" />
        <label htmlFor="token" className="text-[15px] font-semibold">Password</label>
        <input id="token" type="password" autoComplete="current-password" autoFocus value={token} onChange={(e) => setToken(e.target.value)} className="rounded-[12px] bg-raised px-3.5 py-3 text-[16px] text-fg outline-none" />
        {error && <p role="alert" className="m-0 text-sm text-danger">{error}</p>}
        <button type="submit" disabled={!token || busy} className="h-12 rounded-[14px] bg-accent text-[16px] font-semibold text-[var(--tg-accent-fg)] disabled:opacity-50">Sign in</button>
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
        <p className="m-0 text-[13.5px] leading-snug text-muted">Find it on your server: <code className="font-mono">cat data/api-token</code> (or <code className="font-mono">API_TOKEN</code> in <code className="font-mono">.env</code> if you set one). You stay signed in for 30 days on this browser.</p>
      </form>
    </main>
  );
}
