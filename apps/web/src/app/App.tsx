import { useQuery } from "@tanstack/react-query";
import { Bell, Briefcase, CalendarDays, ChevronLeft, Flame, FolderOpen, HelpCircle, HelpCircle as InquiryIcon, LayoutGrid, ListChecks, LogOut, Mic, MoonStar, MoreHorizontal, Network, NotebookPen, Plus, Search, Settings as SettingsIcon, Sun, Target } from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { Navigate, NavLink, Route, Routes, useLocation, useNavigate, useParams } from "react-router";
import { api, ApiError, flushOfflineQueue, queuedItems, refreshAll } from "../lib/api";
import { DailyNote } from "../web/DailyNote";
import { AddSheet } from "./AddSheet";
import { AgendaScreen, FocusScreen, HabitsScreen, NotificationsScreen, ReviewScreen, TriageScreen } from "./DailyScreens";
import { clearNativeConnection, consumeLaunch, isNative, listenNativeBack, listenNativeNotifications, restoreNativeConnection, syncNativeNotifications, syncWidgets, healthConnectStatus, syncHealthConnect } from "./native";
import { autoSyncVault } from "./vaultSync";
import { HelpScreen, Welcome } from "./HelpScreen";
import { usePlatform, usePrefsTheme, usePrimary, useBack, useTo } from "./platform";
import { MORE_GROUPS, MoreScreen, ProjectScreen, ProjectsScreen, TodayScreen, UpcomingScreen, WorkDashboardScreen } from "./screens";
import { TaskScreen } from "./TaskScreen";
import { InquiryScreen } from "./InquiryScreen";
import { hint, Logo, Sheet, ToastHost } from "./ui";

// Heavy routes load on first visit, not in the first paint bundle.
const Board = lazy(() => import("../web/Board").then((m) => ({ default: m.Board })));
const CommandPalette = lazy(() => import("../web/CommandPalette").then((m) => ({ default: m.CommandPalette })));
const Graph = lazy(() => import("../web/Graph").then((m) => ({ default: m.Graph })));
const Notes = lazy(() => import("../web/Notes").then((m) => ({ default: m.Notes })));
const CaptureScreen = lazy(() => import("./CaptureScreen").then((m) => ({ default: m.CaptureScreen })));
const SettingsScreen = lazy(() => import("./SettingsScreen").then((m) => ({ default: m.SettingsScreen })));

/** Merged destinations as one segmented row (professional declutter, 2026-12-26):
 *  Today holds Upcoming/Agenda/Triage/Review; Notes holds Board/Map.
 *  Old routes stay as the tab targets, so deep links/widgets keep working. */
function Tabs({ items }: { items: [string, string][] }) {
  const to = useTo();
  const { base } = usePlatform();
  const loc = useLocation();
  const path = loc.pathname.slice(base.length) || "/";
  return (
    <nav aria-label="Views" className="no-scrollbar flex gap-1.5 overflow-x-auto px-4 pt-3">
      {items.map(([dest, label]) => {
        const on = dest === "/" ? path === "/" : path === dest || (dest === "/notes" && path.startsWith("/notes"));
        return (
          <NavLink key={dest} to={to(dest)} aria-current={on ? "page" : undefined}
            className="flex min-h-10 flex-none items-center rounded-full px-3.5 text-[13.5px] font-semibold"
            style={on ? { background: "var(--tg-accent)", color: "var(--tg-accent-fg)" } : { background: "var(--tg-chip)", color: "var(--tg-fg)" }}>
            {label}
          </NavLink>
        );
      })}
    </nav>
  );
}
const TodayTabs = () => <Tabs items={[["/", "Today"], ["/upcoming", "Upcoming"], ["/agenda", "Agenda"], ["/triage", "Triage"], ["/review", "Review"]]} />;
const NotesTabs = () => <Tabs items={[["/notes", "Notes"], ["/board", "Board"], ["/map", "Map"]]} />;
const ProjectsTabs = () => <Tabs items={[["/projects", "Projects"], ["/dashboard", "Work dashboard"]]} />;

function ScreenFallback() {
  return (
    <div className="flex flex-col gap-3 px-6 py-8" role="status" aria-label="Loading">
      <div className="h-8 w-44 animate-pulse rounded-lg" style={{ background: "var(--tg-chip)" }} />
      <div className="h-24 animate-pulse rounded-2xl" style={{ background: "var(--tg-chip)" }} />
      <div className="h-24 animate-pulse rounded-2xl" style={{ background: "var(--tg-chip)" }} />
    </div>
  );
}

/**
 * The one app: same screens and words on the web and in Telegram.
 *   wide browser   → sidebar + content
 *   phone/Telegram → bottom bar (Today · Projects · Add · Notes · More)
 * The screen's main action is Telegram's big button in the Mini App, or a button at the bottom here.
 */
export function AppFrame({ onSignOut }: { onSignOut?: () => void }) {
  const p = usePlatform();
  const prefs = usePrefsTheme(p.tg, true);
  const to = useTo();
  const navigate = useNavigate();
  const loc = useLocation();
  const [palette, setPalette] = useState(false);
  const [adding, setAdding] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [updateReady, setUpdateReady] = useState<ServiceWorkerRegistration | null>(null);
  const [queued, setQueued] = useState(queuedItems().length);

  // Device sync: phone notifications + widgets follow the server; launch actions deep-link.
  useEffect(() => {
    const onUpdate = (e: Event) => setUpdateReady((e as CustomEvent<ServiceWorkerRegistration>).detail);
    window.addEventListener("omnicore-update-ready", onUpdate);
    const flush = () => void flushOfflineQueue().then(() => setQueued(queuedItems().length));
    window.addEventListener("online", flush);
    flush();
    if (isNative()) {
      // Vault folder sync on open (after the saved connection is back), then
      // again whenever the app returns to the front; throttled inside.
      void restoreNativeConnection().then(() => autoSyncVault());
      void syncNativeNotifications();
      void syncWidgets();
      void healthConnectStatus().then((h) => { if (h?.granted) return syncHealthConnect(); }).catch(() => undefined);
      void listenNativeNotifications((url) => navigate(to(url)));
      void listenNativeBack();
      const handleLaunch = () => void consumeLaunch().then((launch) => {
        if (launch.action === "capture") navigate(to(launch.text ? `/capture?text=${encodeURIComponent(launch.text)}` : "/capture"));
        else if (launch.action === "today") navigate(to("/"));
        else if (launch.action === "agenda") navigate(to("/agenda"));
        else if (launch.text) navigate(to(`/capture?text=${encodeURIComponent(launch.text)}`));
        void syncNativeNotifications();
        void syncWidgets();
        autoSyncVault();
      });
      handleLaunch();
      // Widget/shortcut taps while the app is already open arrive as a resume.
      const onVisible = () => { if (!document.hidden) handleLaunch(); };
      document.addEventListener("visibilitychange", onVisible);
      window.addEventListener("focus", handleLaunch);
      return () => {
        document.removeEventListener("visibilitychange", onVisible);
        window.removeEventListener("focus", handleLaunch);
        window.removeEventListener("omnicore-update-ready", onUpdate);
        window.removeEventListener("online", flush);
      };
    }
    return () => { window.removeEventListener("omnicore-update-ready", onUpdate); window.removeEventListener("online", flush); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Open on the start screen chosen in Settings (once, when landing on the root).
  const started = useRef(false);
  useEffect(() => {
    if (started.current || !prefs) return;
    started.current = true;
    const root = loc.pathname === (p.base || "/") || loc.pathname === `${p.base}/`;
    if (root && prefs.startScreen !== "today") navigate(to(`/${prefs.startScreen}`), { replace: true });
  }, [prefs]); // eslint-disable-line react-hooks/exhaustive-deps

  // ⌘K / Ctrl-K: search (web).
  useEffect(() => {
    if (p.tg) return;
    const k = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPalette(true);
      }
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [p.tg]);

  const content = (
    <Suspense fallback={<ScreenFallback />}>
    <Routes>
      <Route index element={<><TodayTabs /><TodayScreen /></>} />
      <Route path="today" element={<Navigate to={to("/")} replace />} />
      <Route path="upcoming" element={<><TodayTabs /><UpcomingScreen /></>} />
      <Route path="projects" element={<><ProjectsTabs /><ProjectsScreen /></>} />
      <Route path="dashboard" element={<><ProjectsTabs /><WorkDashboardScreen /></>} />
      <Route path="project/:slug" element={<ProjectScreen />} />
      <Route path="task/:id" element={<TaskScreen />} />
      <Route path="more" element={<MoreScreen />} />
      <Route path="settings" element={<SettingsScreen />} />
      <Route path="help" element={<HelpScreen />} />
      <Route path="notes/daily" element={<DailyScreen />} />
      <Route path="notes/:id?" element={<><NotesTabs /><Page title="Notes" icon={<NotebookPen size={24} />} flush><Notes /></Page></>} />
      <Route path="board" element={<><NotesTabs /><Page title="Board" icon={<LayoutGrid size={24} />} sub="Drag a card to change it. Tap one to open it."><Board /></Page></>} />
      <Route path="map" element={<><NotesTabs /><Page title="Map" icon={<Network size={24} />} sub="Your notes and the links between them."><Graph /></Page></>} />
      <Route path="search" element={<SearchScreen />} />
      <Route path="capture" element={<CaptureScreen />} />
      <Route path="agenda" element={<><TodayTabs /><AgendaScreen /></>} />
      <Route path="focus" element={<FocusScreen />} />
      <Route path="triage" element={<><TodayTabs /><TriageScreen /></>} />
      <Route path="review" element={<><TodayTabs /><ReviewScreen /></>} />
      <Route path="inquiry" element={<InquiryScreen />} />
      <Route path="habits" element={<HabitsScreen />} />
      <Route path="notifications" element={<NotificationsScreen />} />
      {/* old addresses */}
      <Route path="graph" element={<Navigate to={to("/map")} replace />} />
      <Route path="inbox" element={<Navigate to={to("/upcoming")} replace />} />
      <Route path="*" element={<Navigate to={to("/")} replace />} />
    </Routes>
    </Suspense>
  );

  return (
    <ToastHost>
      <div className="tg min-h-full">
        {p.wide ? (
          <div className="flex h-dvh w-full overflow-hidden">
            <Sidebar onSearch={() => setPalette(true)} onAdd={() => setAdding(true)} onSignOut={onSignOut} />
            <main className="flex min-w-0 flex-1 flex-col overflow-y-auto">
              <div className={`app-content mx-auto flex w-full flex-1 flex-col px-2 pt-7 lg:px-6 ${/\/(board|map|notes)(\/|$)/.test(loc.pathname) ? "max-w-[1440px]" : "max-w-[920px]"}`}>
                <BackBar />
                {content}
              </div>
              <PrimaryBar />
            </main>
          </div>
        ) : (
          <div className="flex min-h-dvh flex-col pb-[calc(72px+env(safe-area-inset-bottom,0px))]">
            {!p.tg && <BackBar />}
            <div className="flex-1">{content}</div>
            {!p.tg && <PrimaryBar />}
            <BottomNav onAdd={() => setAdding(true)} onMore={() => setMoreOpen(true)} />
          </div>
        )}
        {(updateReady || queued > 0) && (
          <div className="fixed inset-x-0 bottom-[calc(150px+env(safe-area-inset-bottom,0px))] z-30 mx-auto flex w-fit max-w-[92vw] items-center gap-3 rounded-[18px] px-4 py-3 text-[14px] font-medium shadow-lg" style={{ background: "var(--tg-fg)", color: "var(--tg-bg)" }} role="status">
            {updateReady ? (
              <>
                <span>A new version of OmniCore is ready.</span>
                <button type="button" className="font-bold underline" onClick={() => { updateReady.waiting?.postMessage("SKIP_WAITING"); setTimeout(() => location.reload(), 300); }}>Reload</button>
                <button type="button" onClick={() => setUpdateReady(null)}>Later</button>
              </>
            ) : (
              <span>{queued} change{queued === 1 ? "" : "s"} saved offline — will sync when you're back.</span>
            )}
          </div>
        )}
        {moreOpen && !p.wide && <MoreSheet onClose={() => setMoreOpen(false)} onSignOut={onSignOut} />}
        <Welcome />
        {!p.tg && palette && (<Suspense fallback={null}><CommandPalette open={palette} onClose={() => setPalette(false)} /></Suspense>)}
        {adding && <AddSheet onClose={() => setAdding(false)} />}
      </div>
    </ToastHost>
  );
}

/** Web: the screen's main action as a button pinned to the bottom (Telegram has its own). */
function PrimaryBar() {
  const { primary, tg, wide } = usePlatform();
  if (tg || !primary) return null;
  return (
    <div className={`sticky z-20 mx-auto w-full max-w-[920px] px-4 pt-3 lg:px-8 ${wide ? "bottom-0 pb-[calc(16px+env(safe-area-inset-bottom,0px))]" : "bottom-[calc(68px+env(safe-area-inset-bottom,0px))] pb-3"}`} style={{ background: "linear-gradient(to top, var(--tg-bg) 72%, transparent)" }}>
      <button type="button" disabled={primary.enabled === false} onClick={primary.onClick} className="h-12 w-full rounded-xl text-[15px] font-semibold shadow-sm transition hover:brightness-[1.04] active:brightness-95 disabled:opacity-50" style={{ background: "var(--tg-accent)", color: "var(--tg-accent-fg)" }}>
        {primary.label}
      </button>
    </div>
  );
}

function BackBar() {
  const { back, tg } = usePlatform();
  if (tg || !back) return null;
  return (
    <button type="button" onClick={back} className="mb-1 inline-flex min-h-11 items-center gap-0.5 self-start px-4 text-[15px] font-medium" style={{ color: "var(--tg-link)" }}>
      <ChevronLeft size={18} aria-hidden />Back
    </button>
  );
}

/** True while the on-screen keyboard is up (coarse pointers only):
 * the bottom bar steps aside instead of floating over the keyboard. */
function useKeyboardOpen() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!window.matchMedia("(pointer: coarse)").matches) return;
    const vv = window.visualViewport;
    const check = () => {
      const shrunk = vv ? window.innerHeight - vv.height > 120 : false;
      const el = document.activeElement as HTMLElement | null;
      const editing = !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable);
      setOpen(shrunk || editing);
    };
    const delayed = () => setTimeout(check, 60);
    vv?.addEventListener("resize", check);
    document.addEventListener("focusin", check);
    document.addEventListener("focusout", delayed);
    return () => { vv?.removeEventListener("resize", check); document.removeEventListener("focusin", check); document.removeEventListener("focusout", delayed); };
  }, []);
  return open;
}

/**
 * Phone bottom bar (antislop-layoutmobile thumb zone; rd-ui-ux hierarchy):
 * the four daily destinations + centre Add, icon AND label on every item,
 * active shown by pill + brass indicator + weight, never colour alone.
 * Everything else lives grouped in the More sheet — no destination lost.
 * Sheets (z-40+) always sit above this bar (z-30).
 */
function BottomNav({ onAdd, onMore }: { onAdd: () => void; onMore: () => void }) {
  const to = useTo();
  const { base } = usePlatform();
  const loc = useLocation();
  const keyboard = useKeyboardOpen();
  const path = loc.pathname.slice(base.length) || "/";
  const active = ["/", "/upcoming", "/agenda", "/triage", "/review"].includes(path) ? "/" : path.startsWith("/project") || path === "/dashboard" ? "/projects" : path.startsWith("/notes") || path === "/board" || path === "/map" ? "/notes" : "/more";
  const item = (dest: string, label: string, Icon: typeof Sun) => {
    const on = active === dest;
    return (
      <NavLink key={dest} to={to(dest)} end={dest === "/"} aria-current={on ? "page" : undefined} className="relative flex min-h-14 flex-col items-center justify-center gap-0.5 px-1 pb-1 pt-1.5" style={{ color: on ? "var(--tg-fg)" : "var(--tg-hint)" }}>
        {on && <span aria-hidden className="absolute inset-x-5 top-0 h-[3px] rounded-b-full" style={{ background: "var(--tg-link)" }} />}
        <span className="flex h-8 w-14 items-center justify-center rounded-full" style={on ? { background: "var(--tg-bg)", boxShadow: "var(--neo-inset-sm)" } : undefined}>
          <Icon size={22} strokeWidth={on ? 2.4 : 1.9} aria-hidden />
        </span>
        <span className={`text-[11px] leading-none ${on ? "font-bold" : "font-medium"}`}>{label}</span>
      </NavLink>
    );
  };
  return (
    <nav aria-label="Main" aria-hidden={keyboard || undefined} className={`fixed inset-x-0 bottom-0 z-30 pb-[env(safe-area-inset-bottom,0px)] transition-transform duration-150 ${keyboard ? "pointer-events-none translate-y-full" : ""}`} style={{ background: "var(--tg-bg)", boxShadow: "0 -6px 14px var(--neo-dark)" }}>
      <div className="mx-auto grid max-w-[560px] grid-cols-5">
        {item("/", "Today", Sun)}
        {item("/projects", "Projects", FolderOpen)}
        <button type="button" onClick={onAdd} aria-label="New task" className="flex min-h-14 flex-col items-center justify-center gap-0.5 px-1 pb-1">
          <span className="-mt-4 flex h-12 w-12 items-center justify-center rounded-full shadow-md" style={{ background: "var(--tg-accent)", color: "var(--tg-accent-fg)", boxShadow: "0 4px 14px rgba(0,0,0,.25), 0 0 0 3px var(--tg-section)" }}>
            <Plus size={24} strokeWidth={2.4} aria-hidden />
          </span>
          <span className="text-[11px] font-semibold leading-none" style={{ color: "var(--tg-fg)" }}>Add</span>
        </button>
        {item("/notes", "Notes", NotebookPen)}
        <button type="button" onClick={onMore} aria-haspopup="dialog" aria-current={active === "/more" ? "page" : undefined} className="relative flex min-h-14 flex-col items-center justify-center gap-0.5 px-1 pb-1 pt-1.5" style={{ color: active === "/more" ? "var(--tg-fg)" : "var(--tg-hint)" }}>
          {active === "/more" && <span aria-hidden className="absolute inset-x-5 top-0 h-[3px] rounded-b-full" style={{ background: "var(--tg-link)" }} />}
          <span className="flex h-8 w-14 items-center justify-center rounded-full" style={active === "/more" ? { background: "var(--tg-bg)", boxShadow: "var(--neo-inset-sm)" } : undefined}>
            <MoreHorizontal size={22} strokeWidth={active === "/more" ? 2.4 : 1.9} aria-hidden />
          </span>
          <span className={`text-[11px] leading-none ${active === "/more" ? "font-bold" : "font-medium"}`}>More</span>
        </button>
      </div>
    </nav>
  );
}

/** More sheet: every secondary destination, grouped Plan / Knowledge / System. */
function MoreSheet({ onClose, onSignOut }: { onClose: () => void; onSignOut?: () => void }) {
  const navigate = useNavigate();
  const to = useTo();
  const { tg } = usePlatform();
  const go = (path: string) => { onClose(); navigate(to(path)); };
  return (
    <Sheet title="More" onClose={onClose}>
      {MORE_GROUPS.map(([group, items]) => (
        <section key={group} aria-label={group} className="flex flex-col gap-1">
          <h3 className="m-0 px-1 pt-1 text-[12px] font-semibold uppercase tracking-[0.08em]" style={hint}>{group}</h3>
          <div className="grid grid-cols-2 gap-1.5">
            {items.filter(([path]) => !(tg && path === "/map")).map(([path, label, , Icon]) => (
              <button key={path} type="button" onClick={() => go(path)} className="flex min-h-12 items-center gap-2.5 rounded-[16px] px-3 py-2 text-left text-[14.5px] font-semibold" style={{ background: "var(--tg-chip)" }}>
                <Icon size={18} aria-hidden style={{ color: "var(--tg-link)" }} />
                <span className="min-w-0 truncate">{label}</span>
              </button>
            ))}
          </div>
        </section>
      ))}
      {onSignOut && (
        <button type="button" onClick={() => { onClose(); onSignOut(); }} className="flex min-h-12 items-center gap-2.5 rounded-[16px] px-3 py-2 text-left text-[14.5px] font-semibold" style={{ ...hint, background: "var(--tg-chip)" }}>
          <LogOut size={18} aria-hidden />Sign out
        </button>
      )}
    </Sheet>
  );
}

function Sidebar({ onSearch, onAdd, onSignOut }: { onSearch: () => void; onAdd: () => void; onSignOut?: () => void }) {
  const today = useQuery({ queryKey: ["today"], queryFn: api.today });
  const version = useQuery({ queryKey: ["version"], queryFn: api.version, staleTime: 10 * 60_000 });
  const n = today.data ? today.data.attention.length + today.data.later.length : 0;
  const item = (to: string, label: string, Icon: typeof Sun, count?: number) => (
    <NavLink to={to} end={to === "/"} title={label} aria-label={label} className="flex min-h-11 items-center justify-center gap-2.5 rounded-lg px-2.5 text-[14px] transition-colors hover:bg-[var(--tg-chip)] lg:justify-start" style={({ isActive }) => (isActive ? { background: "var(--tg-bg)", color: "var(--tg-fg)", fontWeight: 600, boxShadow: "var(--neo-inset-sm)" } : { color: "var(--tg-fg-2)" })}>
      <Icon size={17} aria-hidden style={{ color: "var(--tg-accent)" }} />
      <span className="hidden flex-1 truncate lg:inline">{label}</span>
      {count ? <span className="hidden rounded-full px-1.5 py-0.5 text-[11.5px] font-semibold leading-none lg:inline" style={{ background: "var(--tg-chip)", color: "var(--tg-hint)" }}>{count}</span> : null}
    </NavLink>
  );
  return (
    <aside className="flex h-full w-[68px] flex-none flex-col px-2 pb-3 pt-5 lg:w-60 lg:px-3 xl:w-[272px]" style={{ background: "var(--tg-bg)", boxShadow: "6px 0 14px var(--neo-dark)" }}>
      <div className="flex items-center justify-center gap-2.5 px-2 pb-5 lg:justify-start">
        <Logo size={32} />
        <span className="hidden font-display text-[18px] font-extrabold tracking-tight lg:inline">OmniCore</span>
      </div>
      <button type="button" onClick={onAdd} title="New task" aria-label="New task" className="mb-2 flex min-h-11 items-center justify-center gap-2 rounded-lg text-[14px] font-semibold shadow-sm transition hover:brightness-[1.04]" style={{ background: "var(--tg-accent)", color: "var(--tg-accent-fg)" }}>
        <Plus size={17} aria-hidden /><span className="hidden lg:inline">New task</span>
      </button>
      <button type="button" onClick={onSearch} title="Search or ask" aria-label="Search or ask" className="mb-4 flex min-h-11 items-center justify-center gap-2 rounded-full px-2.5 text-[13.5px] transition-colors hover:bg-[var(--tg-chip)] lg:justify-start" style={{ background: "var(--tg-bg)", color: "var(--tg-hint)", boxShadow: "var(--neo-inset-sm)" }}>
        <Search size={16} aria-hidden /><span className="hidden flex-1 text-left lg:inline">Search or ask</span><kbd className="hidden text-[12px] lg:inline">Ctrl K</kbd>
      </button>
      <nav aria-label="Main" className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto pb-2 pr-0.5">
        {([
          ["Main", [["/", "Today", Sun, n], ["/projects", "Projects", FolderOpen], ["/dashboard", "Work dashboard", Briefcase], ["/notes", "Notes", NotebookPen]]],
          ["More", [["/inquiry", "Inquiry", InquiryIcon], ["/habits", "Habits", Flame], ["/focus", "Focus", Target], ["/notifications", "Notifications", Bell]]],
        ] as [string, [string, string, typeof Sun, number?][]][]).map(([group, items]) => (
          <div key={group} className="flex flex-col gap-0.5">
            <h2 className="m-0 hidden px-2.5 pb-1 pt-3 text-[11px] font-semibold uppercase tracking-[0.08em] lg:block" style={{ color: "var(--tg-hint)" }}>{group}</h2>
            {items.map(([to, label, Icon, count]) => <span key={to} className="contents">{item(to, label, Icon, count)}</span>)}
          </div>
        ))}
      </nav>
      <nav aria-label="App" className="flex flex-none flex-col gap-0.5 border-t pt-2" style={{ borderColor: "var(--tg-sep)" }}>
        {item("/settings", "Settings", SettingsIcon)}
        {item("/help", "Help & guide", HelpCircle)}
        {onSignOut && (
          <button type="button" onClick={onSignOut} title="Sign out" aria-label="Sign out" className="flex min-h-11 items-center justify-center gap-2.5 rounded-lg px-2.5 text-[14px] transition-colors hover:bg-[var(--tg-chip)] lg:justify-start" style={hint}>
            <LogOut size={17} aria-hidden /><span className="hidden lg:inline">Sign out</span>
          </button>
        )}
      </nav>
      {version.data?.updateAvailable && (
        <NavLink to="/settings" className="mt-2 hidden rounded-[16px] px-3 py-2 text-[13px] lg:block" style={{ background: "var(--tg-note-bg)", color: "var(--tg-note-fg)" }}>
          Version {version.data.latest?.version} is available. How to update ›
        </NavLink>
      )}
    </aside>
  );
}

/** Wrapper for the web-born screens (Notes, Board, Map) so they get the same title and spacing. */
function Page({ title, icon, sub, children, flush }: { title: string; icon: ReactNode; sub?: string; children: ReactNode; flush?: boolean }) {
  const { wide } = usePlatform();
  const { id } = useParams();
  const showTitle = !(flush && id && !wide);
  return (
    <div className="flex flex-col gap-4 pb-10 pt-2">
      {showTitle && (
        <div className="flex flex-col gap-0.5 px-6">
          <div className="flex items-center gap-2.5" style={{ color: "var(--tg-accent)" }}>
            {icon}
            <h1 className="m-0 font-display text-[28px] font-extrabold leading-tight tracking-tight" style={{ color: "var(--tg-fg)" }}>{title}</h1>
          </div>
          {sub && <div className="pl-[34px] text-[14px]" style={hint}>{sub}</div>}
        </div>
      )}
      <div className={flush ? "" : "px-4"}>{children}</div>
    </div>
  );
}

function DailyScreen() {
  const today = useQuery({ queryKey: ["today"], queryFn: api.today });
  const navigate = useNavigate();
  const to = useTo();
  useBack(() => navigate(to("/")));
  usePrimary(null, []);
  return (
    <Page title="Today's note" icon={<NotebookPen size={24} />} sub="Everything you sent me today, and the daily summaries.">
      {today.data ? <DailyNote board={today.data} /> : <p style={hint}>Loading…</p>}
    </Page>
  );
}

function SearchScreen() {
  const navigate = useNavigate();
  const to = useTo();
  useBack(() => navigate(to("/more")));
  return (<Suspense fallback={<ScreenFallback />}><CommandPalette open inline onClose={() => navigate(to("/more"))} /></Suspense>);
}

/** Web sign-in, then the app. */
export function useSignOut() {
  return async () => {
    try {
      await api.logout();
      clearNativeConnection();
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
    }
    await refreshAll();
    window.location.href = "/";
  };
}
