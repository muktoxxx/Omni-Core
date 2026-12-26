/**
 * Deterministic "understand what I said" parser for voice notes and natural-language
 * quick-add. It runs with no AI model and no keys: a transcript is split into segments,
 * each segment is classified (task / reminder / project / note / log) and its date, time,
 * priority, project, tags and recurrence are pulled out. English and Arabic (including
 * mixed) dates and times are supported. When an AI model is configured the server asks it
 * first and validates its answer into the same shape; this parser is the fallback and the
 * safety net, so capture always works offline.
 */
import { resolveProjectTag, singleLine } from "../markdown/tasks.js";
import { slugify } from "../util/hash.js";
import { addDays, isRealDate, localTimeHHMM, todayInTz } from "../util/time.js";

export type CaptureActionKind = "task" | "reminder" | "project" | "note" | "log";

export interface CaptureAction {
  kind: CaptureActionKind;
  title: string;
  /** Longer text for notes/logs; the segment as heard, cleaned. */
  body?: string;
  dueDate?: string;
  dueTime?: string;
  /** 1 urgent … 3 normal. Omitted = default. */
  priority?: number;
  projectSlug?: string;
  /** A project named in speech that may not exist yet (created on apply, after preview). */
  projectName?: string;
  tags: string[];
  recurrence?: string;
  /** 0..1 — how sure the parser is; shown in the preview so shaky guesses stand out. */
  confidence: number;
  /** The exact segment this came from. */
  source: string;
}

export interface UnderstandOptions {
  timeZone: string;
  now?: Date;
  projects?: { slug: string; title: string }[];
}

export interface Understood {
  summary: string;
  language: "en" | "ar" | "mixed";
  actions: CaptureAction[];
}

const AR_DIGITS = "٠١٢٣٤٥٦٧٨٩";
const FA_DIGITS = "۰۱۲۳۴۵۶۷۸۹";
export function normaliseDigits(s: string): string {
  return s.replace(/[٠-٩۰-۹]/g, (c) => {
    const a = AR_DIGITS.indexOf(c);
    return String(a >= 0 ? a : FA_DIGITS.indexOf(c));
  });
}

const WEEKDAYS_EN = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const WEEKDAYS_AR: Record<string, number> = {
  "الأحد": 0, "الاحد": 0, "الإثنين": 1, "الاثنين": 1, "الثلاثاء": 2, "الأربعاء": 3, "الاربعاء": 3,
  "الخميس": 4, "الجمعة": 5, "السبت": 6,
};
const MONTHS: Record<string, number> = {
  january: 1, jan: 1, february: 2, feb: 2, march: 3, mar: 3, april: 4, apr: 4, may: 5, june: 6, jun: 6,
  july: 7, jul: 7, august: 8, aug: 8, september: 9, sep: 9, sept: 9, october: 10, oct: 10, november: 11, nov: 11, december: 12, dec: 12,
  "يناير": 1, "فبراير": 2, "مارس": 3, "أبريل": 4, "ابريل": 4, "مايو": 5, "يونيو": 6, "يوليو": 7,
  "أغسطس": 8, "اغسطس": 8, "سبتمبر": 9, "أكتوبر": 10, "اكتوبر": 10, "نوفمبر": 11, "ديسمبر": 12,
};
const NUM_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, "واحد": 1, "اثنين": 2,
  "ثلاثة": 3, "أربعة": 4, "اربعة": 4, "خمسة": 5, "ستة": 6, "سبعة": 7, "ثمانية": 8, "تسعة": 9, "عشرة": 10,
};

function weekdayOf(iso: string): number {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}
function nextWeekday(today: string, target: number, forceNextWeek: boolean): string {
  let delta = (target - weekdayOf(today) + 7) % 7;
  if (delta === 0 && forceNextWeek) delta = 7;
  return addDays(today, delta);
}
const pad = (n: number) => String(n).padStart(2, "0");
function timeOf(h: number, m: number, ampm?: string): string | undefined {
  if (ampm) {
    const pm = /^(p|مساء|م)/i.test(ampm);
    const am = /^(a|صباح|ص)/i.test(ampm);
    if (pm && h < 12) h += 12;
    if (am && h === 12) h = 0;
  }
  return h >= 0 && h <= 23 && m >= 0 && m <= 59 ? `${pad(h)}:${pad(m)}` : undefined;
}

interface When { dueDate?: string; dueTime?: string; recurrence?: string; rest: string; found: boolean }

/** Pull date/time/recurrence phrases out of a segment, returning what's left. */
function extractWhen(raw: string, today: string, tz: string, now: Date): When {
  let s = ` ${raw} `;
  let dueDate: string | undefined;
  let dueTime: string | undefined;
  let recurrence: string | undefined;
  const cut = (re: RegExp, fn: (m: RegExpMatchArray) => void) => {
    const m = s.match(re);
    if (m) { fn(m); s = s.replace(re, " "); }
    return !!m;
  };

  // Recurrence first ("every friday" must not also become a one-off date).
  cut(/\b(every\s+(?:day|week|month|year|weekday|weekdays|monday|tuesday|wednesday|thursday|friday|saturday|sunday|\d+\s+(?:days|weeks|months))|daily|weekly|monthly)\b/i, (m) => {
    const v = m[1]!.toLowerCase();
    recurrence = v === "daily" ? "every day" : v === "weekly" ? "every week" : v === "monthly" ? "every month" : v.replace(/\s+/g, " ");
  });
  if (!recurrence) cut(/(كل\s+(?:يوم|أسبوع|اسبوع|شهر|جمعة|سبت|أحد|احد|اثنين|ثلاثاء|أربعاء|اربعاء|خميس))/, (m) => {
    const v = m[1]!;
    recurrence = /يوم/.test(v) ? "every day" : /أسبوع|اسبوع/.test(v) ? "every week" : /شهر/.test(v) ? "every month"
      : `every ${WEEKDAYS_EN[WEEKDAYS_AR[v.split(/\s+/)[1]!] ?? 5]}`;
  });

  // Relative offsets: "in 2 hours", "in 30 minutes", "بعد ساعتين", "بعد ٣ أيام"
  cut(/\bin\s+(\d+|one|two|three|four|five|six|seven|eight|nine|ten|fifteen|twenty|thirty|forty|sixty)\s+(minutes?|mins?|hours?|hrs?|days?|weeks?)\b/i, (m) => {
    const n = /^\d+$/.test(m[1]!) ? Number(m[1]) : NUM_WORDS[m[1]!.toLowerCase()] ?? 1;
    const unit = m[2]!.toLowerCase();
    if (unit.startsWith("day")) dueDate = addDays(today, n);
    else if (unit.startsWith("week")) dueDate = addDays(today, n * 7);
    else {
      const at = new Date(now.getTime() + n * (unit.startsWith("h") ? 3_600_000 : 60_000));
      dueDate = todayInTz(tz, at);
      dueTime = localTimeHHMM(tz, at);
    }
  });
  if (!dueDate) cut(/بعد\s+(\d+|ساعة|ساعتين|يوم|يومين|أسبوع|اسبوع)\s*(ساعات|ساعة|أيام|ايام|يوم|دقائق|دقيقة)?/, (m) => {
    const word = m[1]!;
    const n = /^\d+$/.test(word) ? Number(word) : word === "ساعتين" || word === "يومين" ? 2 : 1;
    const unit = m[2] ?? (word.includes("ساع") ? "ساعة" : word.includes("أسبوع") || word.includes("اسبوع") ? "أسبوع" : "يوم");
    if (/أيام|ايام|يوم/.test(unit)) dueDate = addDays(today, n);
    else if (/أسبوع|اسبوع/.test(unit)) dueDate = addDays(today, n * 7);
    else {
      const at = new Date(now.getTime() + n * (/دقائق|دقيقة/.test(unit) ? 60_000 : 3_600_000));
      dueDate = todayInTz(tz, at);
      dueTime = localTimeHHMM(tz, at);
    }
  });

  // Absolute ISO date, then "20 december" / "december 20" / Arabic month names.
  cut(/\b(\d{4}-\d{2}-\d{2})\b/, (m) => { if (isRealDate(m[1]!)) dueDate = m[1]; });
  if (!dueDate) {
    const monthAlt = Object.keys(MONTHS).join("|");
    cut(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${monthAlt})(?:\\s+(\\d{4}))?\\b`, "i"), (m) => {
      const y = m[3] ? Number(m[3]) : Number(today.slice(0, 4));
      let d = `${y}-${pad(MONTHS[m[2]!.toLowerCase()]!)}-${pad(Number(m[1]))}`;
      if (!m[3] && d < today) d = `${y + 1}${d.slice(4)}`;
      if (isRealDate(d)) dueDate = d;
    }) || cut(new RegExp(`\\b(${monthAlt})\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?\\b`, "i"), (m) => {
      const y = m[3] ? Number(m[3]) : Number(today.slice(0, 4));
      let d = `${y}-${pad(MONTHS[m[1]!.toLowerCase()]!)}-${pad(Number(m[2]))}`;
      if (!m[3] && d < today) d = `${y + 1}${d.slice(4)}`;
      if (isRealDate(d)) dueDate = d;
    });
  }

  // Named days.
  if (!dueDate) {
    if (cut(/(?<![\p{L}])(day after tomorrow|بعد غد|بعد بكرة|بعد بكره)(?![\p{L}])/iu, () => {})) dueDate = addDays(today, 2);
    else if (cut(/(?<![\p{L}])(tomorrow|غداً|غدا|بكرة|بكره)(?![\p{L}])/iu, () => {})) dueDate = addDays(today, 1);
    else if (cut(/(?<![\p{L}])(today|اليوم)(?![\p{L}])/iu, () => {})) dueDate = today;
    else if (cut(/\bnext week\b/i, () => {})) dueDate = addDays(today, 7);
    else if (cut(/الأسبوع القادم/, () => {})) dueDate = addDays(today, 7);
  }
  if (!dueDate) {
    const en = s.match(/\b(next\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/i);
    if (en) {
      dueDate = nextWeekday(today, WEEKDAYS_EN.indexOf(en[2]!.toLowerCase()), !!en[1]);
      s = s.replace(en[0], " ");
    } else {
      const ar = s.match(/(يوم\s+)?(الأحد|الاحد|الإثنين|الاثنين|الثلاثاء|الأربعاء|الاربعاء|الخميس|الجمعة|السبت)(\s+القادم|\s+القادمة|\s+الجاي|\s+الجاية)?/);
      if (ar) {
        dueDate = nextWeekday(today, WEEKDAYS_AR[ar[2]!]!, !!ar[3]);
        s = s.replace(ar[0], " ");
      }
    }
  }

  // Times: "9am", "9:30 pm", "at 14:30", "الساعة ٩ مساء", "الساعة 9 ونصف"
  if (!dueTime) {
    cut(/(?:الساعة\s*(\d{1,2})(?::(\d{2}))?\s*(ونصف|ونص|وربع)?\s*(صباحاً|صباحا|صباح|مساءً|مساء|ظهراً|ظهرا)?|(\d{1,2})(?::(\d{2}))?\s*(ونصف|ونص|وربع)?\s*(صباحاً|صباحا|صباح|مساءً|مساء|ظهراً|ظهرا))(?=\s|$)/, (raw) => {
      const m = [raw[0], raw[1] ?? raw[5], raw[2] ?? raw[6], raw[3] ?? raw[7], raw[4] ?? raw[8]] as unknown as RegExpMatchArray;
      let mins = m[2] ? Number(m[2]) : 0;
      if (m[3] === "ونصف" || m[3] === "ونص") mins = 30;
      if (m[3] === "وربع") mins = 15;
      dueTime = timeOf(Number(m[1]), mins, m[4]);
      if (!dueDate) dueDate = today;
    });
  }
  if (!dueTime) {
    cut(/\b(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i, (m) => {
      dueTime = timeOf(Number(m[1]), m[2] ? Number(m[2]) : 0, m[3]);
      if (!dueDate) dueDate = today;
    }) || cut(/\bat\s+([01]?\d|2[0-3]):([0-5]\d)\b/i, (m) => {
      dueTime = timeOf(Number(m[1]), Number(m[2]));
      if (!dueDate) dueDate = today;
    });
  }
  if (!dueTime) {
    if (cut(/(?<![\p{L}])(tonight|الليلة)(?![\p{L}])/iu, () => {})) { dueDate ??= today; dueTime = "20:00"; }
    else if (cut(/(?<![\p{L}])(this evening|في المساء|مساءً)(?![\p{L}])/iu, () => {})) { dueDate ??= today; dueTime = "18:00"; }
    else if (cut(/(?<![\p{L}])(this morning|في الصباح|صباحاً)(?![\p{L}])/iu, () => {})) { dueDate ??= today; dueTime = "09:00"; }
    else if (cut(/(?<![\p{L}])(this afternoon|بعد الظهر)(?![\p{L}])/iu, () => {})) { dueDate ??= today; dueTime = "15:00"; }
    else if (cut(/(?<![\p{L}])(noon|الظهر)(?![\p{L}])/iu, () => {})) { dueDate ??= today; dueTime = "12:00"; }
    else if (cut(/(?<![\p{L}])(midnight|منتصف الليل)(?![\p{L}])/iu, () => {})) { dueDate ??= addDays(today, 1); dueTime = "00:00"; }
  }
  if (recurrence && !dueDate) {
    // A recurring task needs a first date: today, or the named weekday.
    const day = recurrence.match(/^every (sunday|monday|tuesday|wednesday|thursday|friday|saturday)$/);
    dueDate = day ? nextWeekday(today, WEEKDAYS_EN.indexOf(day[1]!), false) : today;
  }
  return { dueDate, dueTime, recurrence, rest: s.replace(/\s+/g, " ").trim(), found: !!(dueDate || dueTime || recurrence) };
}

const ACTION_VERBS = new Set([
  "add", "buy", "call", "send", "pay", "fix", "check", "order", "finish", "prepare", "review", "book",
  "email", "message", "write", "clean", "update", "renew", "replace", "install", "schedule", "meet",
  "visit", "pick", "collect", "deliver", "submit", "print", "charge", "backup", "test", "deploy",
  "اشتري", "اشتر", "اتصل", "أرسل", "ارسل", "ادفع", "راجع", "جهز", "احجز", "اكتب", "نظف", "جدد",
  "استبدل", "ركب", "قابل", "زر", "اجمع", "سلم", "اطبع", "اختبر", "حدث", "أصلح", "اصلح", "تابع",
]);

function splitSegments(text: string): string[] {
  const byLine = text.split(/\r?\n+/).map((l) => l.trim()).filter(Boolean);
  const out: string[] = [];
  for (const line of byLine) {
    const parts = line
      .split(/(?<=[.!?؟;؛])\s+/)
      .flatMap((p) => p.split(/\s+(?:and also|also|then|and then|وأيضاً|وأيضا|ايضاً|ايضا|ثم|وبعدين|وبعدها)\s+/i))
      .flatMap((p) => p.split(/,\s+(?=(?:urgent|remind|add|create|note|schedule|book|call|buy|send|pay|review|check|fix|order|finish|prepare|write|clean|update|renew|ذكرني|أضف|اضف|أنشئ|انشئ|اشتري|اتصل|راجع)\b)/i));
    for (const p of parts) {
      const clean = p.replace(/^[-*•\d.)\s]+/, "").replace(/[.!?؟;؛]+$/, "").trim();
      if (clean.length >= 2) out.push(clean);
    }
  }
  return out.slice(0, 20);
}

function cleanTitle(s: string): string {
  return singleLine(s)
    .replace(/^(please|pls|لو سمحت|من فضلك)[\s,]+/i, "")
    .replace(/^(remind me to|remind me|remember to|don'?t forget to|ذكرني أن|ذكرني ان|ذكرني بـ|ذكرني|لا تنسى أن|لا تنسى)\s+/i, "")
    .replace(/^(add (a )?task( to)?|create (a )?task( to)?|new task:?|أضف مهمة|اضف مهمة|مهمة جديدة:?)\s+/i, "")
    .replace(/^(i need to|i have to|i must|need to|have to|must|لازم|يجب أن|يجب|محتاج|أحتاج أن|احتاج ان)\s+/i, "")
    .replace(/^(schedule|book|احجز|جدول)\s+(a\s+|an\s+)?/i, (m) => (/schedule|جدول/i.test(m) ? "" : m))
    .replace(/\s+(please|لو سمحت)$/i, "")
    .replace(/\s+(on|at|by|for|في|يوم)$/i, "")
    .replace(/^[\s,،:;-]+|[\s,،:;-]+$/g, "")
    .trim();
}

export function understandCapture(text: string, opts: UnderstandOptions): Understood {
  const now = opts.now ?? new Date();
  const today = todayInTz(opts.timeZone, now);
  const input = normaliseDigits(text).slice(0, 8000);
  const projects = opts.projects ?? [];
  const actions: CaptureAction[] = [];

  for (const rawSegment of splitSegments(input)) {
    // Spaced/quoted project names resolve first, so "view" never leaks into the title.
    const segment = resolveProjectTag(rawSegment, projects).text;
    const tags = [...segment.matchAll(/(?:^|\s)#([\p{L}\p{N}_/-]+)/gu)].map((m) => m[1]!).filter((t) => !t.startsWith("project/"));
    let work = segment.replace(/(?:^|\s)#[\p{L}\p{N}_/-]+/gu, " ");

    // Priority words.
    let priority: number | undefined;
    if (/(?<![\p{L}])(urgent|asap|critical|عاجل|عاجلة|ضروري جداً|ضروري جدا)(?![\p{L}])/iu.test(work)) priority = 1;
    else if (/(?<![\p{L}])(high priority|important|مهمة|مهم)(?![\p{L}])/iu.test(work)) priority = 2;
    work = work.replace(/\b(urgent|asap|critical|high priority|عاجل|عاجلة)\b/gi, " ");

    const when = extractWhen(work, today, opts.timeZone, now);
    work = when.rest;

    // Project: explicit tag, "for/in project X", known project mentioned, or a new one.
    let projectSlug: string | undefined;
    let projectName: string | undefined;
    const tagProj = segment.match(/#project\/([\p{L}\p{N}_/-]+)/u);
    if (tagProj) {
      projectSlug = slugify(tagProj[1]!);
      const hit = projects.find((p) => p.slug === projectSlug);
      if (!hit && resolveProjectTag(rawSegment, projects).projectTitle) projectName = resolveProjectTag(rawSegment, projects).projectTitle;
    }
    const known = [...projects].sort((a, b) => b.title.length - a.title.length)
      .find((p) => p.title.length >= 3 && work.toLowerCase().includes(p.title.toLowerCase()));
    if (!projectSlug && known) {
      projectSlug = known.slug;
      work = work.replace(new RegExp(known.title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"), " ");
      work = work.replace(/\b(for|in|on|to|في|لـ|ل)\s+(the\s+)?(project\s+)?$/i, " ").replace(/\bproject\s*$/i, " ");
    }
    if (!projectSlug) {
      const explicit = work.match(/\b(?:for|in|under)\s+(?:the\s+)?project\s+["']?([\p{L}\p{N}][\p{L}\p{N} -]{1,40}?)(?=\s+(?:tomorrow|today|next|at|on|by)\b|,|$)/iu)
        ?? work.match(/(?:في|لـ|ل)\s*مشروع\s+["']?([\p{L}\p{N}][\p{L}\p{N} -]{1,40}?)(?=\s+(?:غدا|غداً|اليوم|بكرة|الساعة)\b|$)/u);
      if (explicit) {
        projectName = explicit[1]!.trim();
        work = work.replace(explicit[0], " ");
        const match = projects.find((p) => p.title.toLowerCase() === projectName!.toLowerCase() || p.slug === projectName!.toLowerCase().replace(/\s+/g, "-"));
        if (match) { projectSlug = match.slug; projectName = undefined; }
      }
    }

    const lower = work.toLowerCase();
    let kind: CaptureActionKind;
    let confidence = 0.6;
    let title = cleanTitle(work);
    let body: string | undefined;

    const newProject = work.match(/^(?:create|start|new|begin|أنشئ|انشئ|ابدأ|ابدا)\s+(?:a\s+)?(?:project|مشروع)\s*(?:called|named|اسمه|اسمها|:)?\s*["']?(.+?)["']?$/i)
      ?? work.match(/^(?:project|مشروع)\s+(?:called|named|جديد)\s+["']?(.+?)["']?$/i);
    if (newProject) {
      kind = "project";
      title = cleanTitle(newProject[1]!);
      confidence = 0.9;
    } else if (/^(note|write (a )?note|idea|ملاحظة|اكتب ملاحظة|فكرة)(?:[:\s]|$)/i.test(work)) {
      kind = "note";
      body = cleanTitle(work.replace(/^(note|write (a )?note|idea|ملاحظة|اكتب ملاحظة|فكرة)\b[:\s]*/i, ""));
      title = body.split(/[,،.]/)[0]!.slice(0, 80);
      confidence = 0.85;
    } else if (/^(log|journal|diary|سجل|يوميات)(?:[:\s]|$)/i.test(work)) {
      kind = "log";
      body = cleanTitle(work.replace(/^(log|journal|diary|سجل|يوميات)\b[:\s]*/i, ""));
      title = body.slice(0, 80);
      confidence = 0.85;
    } else if (/(?<![\p{L}])(remind me|reminder|don'?t forget|ذكرني|تذكير|لا تنسى)(?![\p{L}])/iu.test(segment)) {
      kind = "reminder";
      confidence = 0.9;
    } else {
      const first = lower.replace(/^(please|i need to|i have to|need to|have to|must|لازم|محتاج)\s+/, "").split(/\s+/)[0] ?? "";
      const hasVerb = ACTION_VERBS.has(first) || /\b(i need to|i have to|need to|have to|must|لازم|يجب|محتاج)\b/i.test(work);
      const meeting = /\b(meeting|appointment|call with|اجتماع|موعد|مكالمة)\b/i.test(work);
      if (hasVerb || meeting || when.found) {
        kind = "task";
        confidence = hasVerb ? 0.85 : 0.7;
      } else if (/\b(yesterday|today i|i (did|finished|went|met)|أمس|امس|اليوم أنا|خلصت|انتهيت)\b/i.test(work)) {
        kind = "log";
        body = title;
        confidence = 0.65;
      } else {
        // A thought with no action in it is still worth keeping — as a note, never dropped.
        kind = "note";
        body = title;
        title = title.split(/[,،.]/)[0]!.slice(0, 80);
        confidence = 0.5;
      }
    }
    if (!title) continue;
    if (kind === "reminder" && !when.dueDate) {
      // "Remind me to X" with no time: tomorrow morning beats never.
      when.dueDate = addDays(today, 1);
      when.dueTime ??= "09:00";
      confidence = Math.min(confidence, 0.75);
    }
    actions.push({
      kind,
      title: title.slice(0, 200),
      body: body?.slice(0, 2000),
      dueDate: kind === "task" || kind === "reminder" ? when.dueDate : undefined,
      dueTime: kind === "task" || kind === "reminder" ? when.dueTime : undefined,
      priority: kind === "task" || kind === "reminder" ? priority : undefined,
      projectSlug: kind === "project" ? undefined : projectSlug,
      projectName: kind === "project" ? undefined : projectName,
      tags: [...new Set(tags)].slice(0, 8),
      recurrence: kind === "task" || kind === "reminder" ? when.recurrence : undefined,
      confidence,
      source: segment,
    });
  }

  const ar = /[\u0600-\u06FF]/.test(input);
  const en = /[A-Za-z]/.test(input);
  const counts = actions.reduce<Record<string, number>>((m, a) => ((m[a.kind] = (m[a.kind] ?? 0) + 1), m), {});
  const summary = actions.length
    ? Object.entries(counts).map(([k, n]) => `${n} ${k}${n > 1 ? "s" : ""}`).join(", ")
    : "Nothing actionable found — it will be kept as a note.";
  return { summary, language: ar && en ? "mixed" : ar ? "ar" : "en", actions };
}

/** Validate/normalise one action coming back from the client preview or an AI model. */
export function cleanCaptureAction(raw: unknown): CaptureAction | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const kind = ["task", "reminder", "project", "note", "log"].includes(String(o.kind)) ? (o.kind as CaptureActionKind) : null;
  const title = typeof o.title === "string" ? singleLine(o.title).slice(0, 200) : "";
  if (!kind || title.length < 2) return null;
  const dueDate = typeof o.dueDate === "string" && isRealDate(o.dueDate) ? o.dueDate : undefined;
  const dueTime = dueDate && typeof o.dueTime === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(o.dueTime) ? o.dueTime : undefined;
  const pr = Number(o.priority);
  const tags = Array.isArray(o.tags)
    ? [...new Set(o.tags.filter((t): t is string => typeof t === "string").map((t) => singleLine(t).replace(/^#/, "").replace(/\s+/g, "-")).filter(Boolean))].slice(0, 8)
    : [];
  const recurrence = typeof o.recurrence === "string" && /^every [a-z0-9, ]+$/.test(o.recurrence.trim().toLowerCase())
    ? o.recurrence.trim().toLowerCase() : undefined;
  return {
    kind,
    title,
    body: typeof o.body === "string" ? o.body.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").slice(0, 4000) : undefined,
    dueDate,
    dueTime,
    priority: pr >= 1 && pr <= 3 ? pr : undefined,
    projectSlug: typeof o.projectSlug === "string" && /^[\p{L}\p{N}_/-]{1,80}$/u.test(o.projectSlug) ? o.projectSlug : undefined,
    projectName: typeof o.projectName === "string" && o.projectName.trim() ? singleLine(o.projectName).slice(0, 80) : undefined,
    tags,
    recurrence,
    confidence: typeof o.confidence === "number" ? Math.max(0, Math.min(1, o.confidence)) : 0.7,
    source: typeof o.source === "string" ? o.source.slice(0, 500) : title,
  };
}
