export type TaskStatus = "backlog" | "ready" | "in_progress" | "blocked" | "done" | "cancelled";
export type NagState = "overdue" | "partial" | "remark";
export type TaskAction = "done" | "start" | "p25" | "p50" | "p75" | "snooze1h" | "tomorrow" | "mute" | "reopen";

export interface Remark { at: string; text: string; source: string }

export type TaskKind = "task" | "inquiry";
export interface InquiryFields {
  kind?: TaskKind;
  inquiryPersonId?: string | null;
  inquiryContact?: string | null;
  inquiryRole?: string | null;
  inquiryPhone?: string | null;
  inquiryLocation?: string | null;
  inquiryLocationUrl?: string | null;
  inquiryAnswer?: string | null;
}
export interface FollowUp {
  intervalDays: number | null;
  date: string | null;
  nextAt: string | null;
  lastUpdateAt: string | null;
  snoozedUntil: string | null;
  updatedAt: string;
}
export interface WorkWindow { enabled: boolean; start: string; end: string; days: string[]; todayOff: boolean }

/** Per-topic work meta (v0.9.26): status label, cost/material/supplier and a
 *  dependency on another topic in the same project. */
export type TopicLabel = "not_started" | "in_progress" | "waiting_client" | "waiting_material" | "blocked" | "done";
export interface TopicMeta {
  label: TopicLabel | null;
  cost: number | null;
  material: string | null;
  supplier: string | null;
  dependsOnId: string | null;
  updatedAt: string;
}
/** What api.setTopic accepts: any subset; null clears a field. */
export type TopicPatch = Partial<Omit<TopicMeta, "updatedAt">>;

export interface WorkDashboardProject {
  id: string; title: string; slug: string;
  workType: string | null; quoteNo: string | null; quoteNos?: string[];
  total: number; open: number; done: number; overdue: number;
  waitingClient: number; waitingMaterial: number; waiting: number; blocked: number;
  labels: Record<TopicLabel, number>;
  /** Open work with no activity for 7+ days. */
  stale: boolean;
  lastActivity: string | null;
  followupsDue: number;
  costTotal: number;
}
export interface WorkDashboard {
  date: string;
  generatedAt?: string;
  projects: WorkDashboardProject[];
  totals: {
    projects: number; open: number; done: number; overdue: number;
    waitingClient: number; waitingMaterial: number; waiting: number;
    blocked: number; stale: number; followupsDue: number; costTotal: number;
  };
}

export interface TaskCard extends Required<Omit<InquiryFields, "kind">> {
  followUp: FollowUp | null;
  /** Topic meta (server card field). Optional only so older payloads type-check. */
  topicMeta?: TopicMeta | null;
  /** @deprecated Standalone alias for topicMeta; read via lib/topic topicOf(). */
  topic?: TopicMeta | null;
  id: string;
  title: string;
  kind: TaskKind;
  inquiryAnsweredAt: string | null;
  status: TaskStatus;
  priority: number;
  dueDate: string | null;
  dueTime: string | null;
  tags: string[];
  rolloverCount: number;
  remarks: Remark[];
  pinned: boolean;
  progress: number;
  snoozedUntil: string | null;
  recurrence: string | null;
  anchor: string | null;
  noteId: string | null;
  projectId: string | null;
  parentTaskId: string | null;
  completedAt: string | null;
  projectTitle: string | null;
  projectSlug: string | null; projectArea?: ProjectArea | null;
  notePath: string | null;
  sub: { done: number; total: number };
  lastRemark: Remark | null;
  nag: { state: NagState; dueAt: string; nextAt: string | null; intervalMin: number; sent: number; snoozedUntil: string | null } | null;
}

export interface TaskDetail extends TaskCard {
  children: TaskCard[];
  reminders: { sentAt: string; state: string; ackAt: string | null; channel: string }[];
  parent: { id: string; title: string } | null;
  sourceLine: number | null;
  rawLine: string | null;
}

export interface TodayBoard {
  date: string;
  dailyNotePath: string;
  attention: TaskCard[];
  later: TaskCard[];
  pinned: TaskCard[];
  done: TaskCard[];
  counts: { open: number; done: number };
}

export type ProjectArea = "work" | "personal";
export interface Project { id: string; title: string; slug: string; area: ProjectArea; locationLabel?: string | null; locationUrl?: string | null; workType?: string | null; quoteNo?: string | null; quoteNos?: string[]; /** Names/roles only (no phones) — powers the Projects search bar. */ people?: { name: string; role: string | null }[]; total: number; done: number; blocked: number; overdue: number; dueToday: number; inquiryCount?: number; percent: number }
export interface ProjectPerson { id: string; name: string; role: string | null; phone: string | null; /** Last explicit edit (standalone snapshot merge stamp); absent on legacy/server records. */ updatedAt?: string | null }
export interface ProjectLocation { label: string | null; url: string | null }
export interface ProjectWorkInfo { workType: string | null; quoteNo: string | null; quoteNos?: string[] }

/** Quotation site sign-in (Settings → Quotation). The password is write-only:
 *  it is sent on save and never returned — `hasPassword` is all the UI sees. */
export interface QuotationSettings {
  url: string;
  username: string;
  configured: boolean;
  hasPassword: boolean;
}
/** PUT /quotation/settings body. Omit `password` to keep the saved one. */
export interface QuotationSettingsInput {
  url: string;
  username: string;
  password?: string;
}
/** POST /quotation/open result: where to open, and whether the server could
 *  sign in first (`detail` explains when it could not). */
export interface QuotationOpenResult {
  url: string;
  authenticated: boolean;
  detail?: string | null;
}
export interface ProjectDetail extends Project { openTasks: TaskCard[]; doneTasks: TaskCard[]; inquiries?: TaskCard[]; people?: ProjectPerson[]; location?: ProjectLocation; workInfo?: ProjectWorkInfo; followUp: FollowUp | null }
export interface InquiryGroup { projectTitle: string | null; projectSlug: string | null; projectArea?: ProjectArea | null; open: TaskCard[]; answered: TaskCard[] }
export interface Inquiries { groups: InquiryGroup[]; counts: { open: number; answered: number } }
export interface ProjectIdea { id: string; text: string; topic: string | null; pinned: boolean; created: string | null }
export interface ProjectUpdate { id: string; text: string; date: string | null; updatedAt?: string | null }
export interface ProjectVisit {
  id: string; date: string; site: string; who: string | null; purpose: string | null;
  comments: string | null; followUp: string | null; followUpDue: string | null;
  followUpTaskAnchor: string | null; attachments: string[];
  followUpOpen: boolean | null; followUpTaskId: string | null;
}
export interface VisitSummary { total: number; sites: string[]; openFollowUps: number; lastVisit: string | null }
export interface NoteListItem { id: string; title: string; path: string; updatedAt: string }
export interface NoteDetail extends NoteListItem {
  content: string;
  checksum: string;
  frontmatter: Record<string, unknown>;
  backlinks: { id: string; title: string; path: string }[];
  outgoing: { title: string; heading: string | null; targetId: string | null }[];
  tasks: TaskCard[];
}
export interface Parsed { title: string; priority: number | null; dueDate: string | null; dueTime: string | null; recurrence: string | null; project: string | null; projectTitle?: string | null; tags: string[]; items?: string[] | null }
export interface GraphData { nodes: { id: string; title: string; path: string; orphan: boolean }[]; edges: { source: string; target: string }[]; dangling: { source: string; targetTitle: string }[] }

export interface AiStatus {
  enabled: boolean;
  local?: { provider: string; chatModel: string; embedModel: string; visionModel?: string };
  cloud?: { provider: string; model: string; mode: "fallback" | "prefer" };
  speechToText: boolean;
  vision: boolean;
  index: { engine: string; chunks: number; model: string | null; health: { failures: number; lastError: string | null; retryAt: string | null }; lastSync: { at: string; error?: string } | null } | null;
  features: { ask: boolean; breakdown: boolean; summaries: boolean; voice: boolean; photos: boolean; localReachable: boolean | null };
}
export interface AskSource { n: number; kind: "note" | "task"; title: string; path: string | null; noteId: string | null; taskId: string | null; heading: string | null; day: string | null; snippet: string }
export interface AskResult { answer: string; sources: AskSource[]; cited: number[]; provider: string; model: string; timeRange: string | null }

export interface VersionInfo {
  version: string;
  sha: string | null;
  builtAt: string | null;
  latest: { version: string; url: string; publishedAt: string | null; notes?: string; apkUrl?: string | null; apkName?: string | null } | null;
  checkedAt?: string | null;
  checkError?: string | null;
  repo?: string | null;
  updateAvailable: boolean;
  updateCommand: string;
}

export interface Prefs {
  name: string;
  theme: "light" | "dark" | "auto";
  accent: "blue" | "teal" | "violet" | "pink";
  startScreen: "today" | "upcoming" | "projects";
  weekStart: "sat" | "sun" | "mon";
  timeFormat: "24h" | "12h";
  pausedUntil: string | null;
  workWindow: WorkWindow;
}
export interface SettingItem {
  key: string;
  label: string;
  help: string;
  type: "text" | "time" | "optional-time" | "timezone" | "select" | "minutes" | "quiet-hours" | "weekdays";
  options?: { value: string; label: string }[];
  value: string;
  source: "app" | "env" | "default";
  restart: boolean;
  pending: boolean;
}
export interface SettingsPage {
  groups: { id: string; title: string; items: SettingItem[] }[];
  timezones: string[];
  canRestart: boolean;
}
export interface SystemInfo {
  version: VersionInfo;
  updateCommand: string;
  telegram: { status: string; miniApp: boolean };
  ai: { ask: boolean; model: string | null } & Record<string, unknown>;
  counts: { tasks: number; done: number; notes: number; projects: number };
  backups: { name: string; bytes: number; at: string }[];
  docker: boolean;
  updater: UpdaterStatus;
}
export interface UpdaterStatus {
  available: boolean;
  busy: boolean;
  state: "idle" | "queued" | "running" | "uptodate" | "available" | "updated" | "failed";
  kind: "check" | "update" | null;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
  log: string[];
}

export type CaptureKind = "task" | "reminder" | "project" | "note" | "log";
export interface CaptureAction {
  kind: CaptureKind; title: string; body?: string; dueDate?: string; dueTime?: string;
  priority?: number; projectSlug?: string; projectName?: string; tags: string[];
  recurrence?: string; confidence: number; source: string;
}
export interface CaptureResult {
  id: string; transcript: string; audioPath: string | null; transcribedBy: string | null;
  understoodBy: string; summary: string; actions: CaptureAction[];
}
export interface MiniTask { id: string; title: string; dueDate: string | null; dueTime: string | null; priority: number; tags: string[]; rolloverCount?: number; status?: string; pinned?: boolean }
export interface NotificationCenter {
  prefs: { leadMinutes: number; quietHours: string; pausedUntil: string | null; webPushConfigured: boolean; subscriptions: number; notifyChannels?: string };
  quietNow: boolean; overdue: MiniTask[]; dueToday: MiniTask[]; upcoming: MiniTask[];
  history: { id: string; channel: string; title: string; body: string | null; sentAt: string; ok: number }[];
  telegramHistory: { id: string; channel: string; title: string; sentAt: string }[];
}
export type HabitTemplate = "prayer" | "reading" | "exercise" | "language" | "quran" | "water" | "sleep" | "coding";
export type PrayerKey = "fajr" | "dhuhr" | "asr" | "maghrib" | "isha";
export interface HabitConfig {
  area?: ProjectArea;
  unit?: string; dailyTarget?: number;
  bookName?: string; totalPages?: number; exerciseType?: string; language?: string;
  quranUnit?: "pages" | "ayahs" | "minutes"; bedtime?: string;
  lat?: number; lng?: number; locationLabel?: string;
  method?: string; asrSchool?: "shafii" | "hanafi";
  reminders?: Partial<Record<PrayerKey, boolean>>; silent?: Partial<Record<PrayerKey, boolean>>;
  adhanTone?: boolean;
}
export interface PrayerState {
  needsLocation: boolean; date: string; isFriday: boolean; locationLabel: string | null;
  method: string; asrSchool: string; sunrise: string | null;
  times: { key: PrayerKey; label: string; time: string | null; at: string | null; prayed: boolean; reminder: boolean; silent: boolean }[];
  nextPrayer: { key: PrayerKey; label: string; time: string } | null;
  unmarkedAfterIsha: boolean; unmarked: PrayerKey[];
  qada: { key: PrayerKey; label: string; count: number }[]; qadaTotal: number;
}
export interface Habit {
  id: string; name: string; doneToday: boolean; streak: number; totalDays: number;
  area?: ProjectArea;
  last7: { date: string; done: boolean; value?: number }[];
  template?: HabitTemplate | null; config?: HabitConfig; unit?: string | null;
  dailyTarget?: number; todayValue?: number; totalValue?: number; progressPct?: number | null;
  prayer?: PrayerState | null;
}

export interface TaskPlan {
  taskId: string; startAt: string | null; sessionMinutes: number;
  triggerText: string | null; firstStep: string | null; stopNote: string | null;
  snoozeCount: number; parkedUntil: string | null; parkReason: string | null;
  updatedAt: string; decisionDue: boolean;
}
export interface SnoozeEvent { reason: string; choice: string; newStartAt: string | null; createdAt: string }
export interface ShieldStatus {
  enabled: boolean; hardMode: boolean; scrollBalance: number; attemptsToday: number;
  byApp: { packageName: string; label: string; attempts: number; opened: number }[];
  recent: { packageName: string; label: string | null; action: string; taskTitle: string | null; earnedSpent: number; attemptedAt: string }[];
}
export interface TomorrowPreview {
  today: string; tomorrow: string;
  bookedStarts: { taskId: string; title: string; startAt: string; sessionMinutes: number; triggerText: string | null }[];
  snoozeDebt: { taskId: string; title: string; snoozeCount: number; decisionDue: boolean }[];
  parkedDue: { taskId: string; title: string; parkedUntil: string }[];
  overdue: { id: string; title: string; dueDate: string | null }[];
  dueTomorrow: { id: string; title: string; dueTime: string | null }[];
  shield: ShieldStatus; scrollBalance: number;
}

/** One project hit from global search (GET /search). */
export interface ProjectSearchHit { id: string; title: string; slug: string; area: ProjectArea; workType: string | null; quoteNo: string | null; quoteNos?: string[]; people: { name: string; role: string | null }[]; matched: string | null }
