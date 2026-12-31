import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Clock, ExternalLink, FileText, HelpCircle, ListChecks, NotebookPen, PenLine, Pin, Plus, Trash2 } from "lucide-react";
import { lazy, Suspense, useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { api, errorText, refreshAll } from "../lib/api";
import { clock, dayLabel, rel } from "../lib/format";
import { progressOf } from "../lib/nag";
import type { TaskAction, TaskDetail } from "../lib/types";
import { haptic } from "../tg/telegram";
import { TgBreakdown } from "../tg/TgBreakdown";
import { useBack, usePlatform, usePrimary, useTo } from "./platform";
import { Button, Card, Confirm, DateField, DraggableList, Explain, hint, TaskCheck, TimeField, useToast } from "./ui";
import { PRIORITY, STATUS } from "./words";
import { LaterSheet, PlanCard } from "./AntiPro";
import { FollowUpControls, TopicEditSheet, TopicMetaLine } from "./screens";
import { isFollowUpDue, nextWindowOpen, taskArea, workWindowOf } from "../lib/windows";
import { topicMetaParts, topicOf } from "../lib/topic";
const InkEditor = lazy(() => import("../web/InkEditor").then((m) => ({ default: m.InkEditor })));

/** One task: everything about it, and every action, in plain words. Same screen on web and in Telegram. */
export function TaskScreen() {
  const { id } = useParams();
  const navigate = useNavigate();
  const q = useQuery({ queryKey: ["detail", id], queryFn: () => api.detail(id!), enabled: !!id });
  useBack(() => (window.history.length > 1 ? navigate(-1) : navigate("/")));
  if (!q.data) return <p className="px-6 py-10 text-center" style={hint}>{q.isError ? errorText(q.error, "This task doesn't exist any more.") : "Loading…"}</p>;
  return <TaskBody key={q.data.id} t={q.data} />;
}

const btn = "inline-flex h-11 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3 text-[14.5px] font-medium";
const soft = { background: "var(--tg-chip)", color: "var(--tg-fg)" };

function TaskBody({ t }: { t: TaskDetail }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const to = useTo();
  const toast = useToast();
  const { tg } = usePlatform();
  const today = useQuery({ queryKey: ["today"], queryFn: api.today });
  const settings = useQuery({ queryKey: ["settings"], queryFn: api.settings, staleTime: 60_000 });
  const prefs = useQuery({ queryKey: ["prefs"], queryFn: api.prefs, staleTime: 60_000 });
  const [title, setTitle] = useState(t.title);
  const [update, setUpdate] = useState("");
  const [step, setStep] = useState("");
  const [sheet, setSheet] = useState<null | "partly" | "later" | "delete">(null);
  const [drawing, setDrawing] = useState(false);
  const [answer, setAnswer] = useState(t.inquiryAnswer ?? "");
  const peopleQ = useQuery({ queryKey: ["people", t.projectSlug], queryFn: () => api.people(t.projectSlug!), enabled: t.kind === "inquiry" && !!t.projectSlug });
  const people = peopleQ.data?.people ?? [];
  const [editingTopic, setEditingTopic] = useState(false);
  // Sibling topics for the depends-on select (and its title lookup).
  const projectQ = useQuery({ queryKey: ["project", t.projectSlug], queryFn: () => api.project(t.projectSlug!), enabled: !!t.projectSlug });
  const siblings = projectQ.data
    ? [...projectQ.data.openTasks, ...(projectQ.data.inquiries ?? []), ...projectQ.data.doneTasks]
    : [t];
  useEffect(() => setTitle(t.title), [t.title]);
  const open = t.status !== "done" && t.status !== "cancelled";
  const pct = progressOf(t);

  const run = async (fn: () => Promise<unknown>, msg?: string, undo?: () => Promise<unknown>) => {
    haptic.tap();
    try {
      await fn();
      haptic.ok();
      await refreshAll();
      if (msg) toast.show({ text: msg, undo });
    } catch (e) {
      haptic.err();
      toast.show({ text: errorText(e, "That didn't work. The note may have changed; refresh and try again.") });
    }
  };
  const act = (a: TaskAction, msg: string) => run(() => api.action(t.id, a), msg);
  const done = () =>
    run(() => api.action(t.id, "done"), `Done: ${t.title}`, () => api.action(t.id, "reopen")).then(() => setTimeout(() => navigate(-1), 350));

  // In Telegram, Done is Telegram's big button; on the web it's in the action bar below.
  usePrimary(!tg || sheet ? null : open ? { label: t.kind === "inquiry" ? "✓ Answered" : "✓ Done", onClick: () => void done() } : { label: "Not done after all", onClick: () => void act("reopen", "Back on your list") }, [tg, sheet, open, t.id]);

  const item = (k: string) => settings.data?.groups.flatMap((g) => g.items).find((i) => i.key === k)?.value;
  const nag = t.nag;
  const when = t.dueDate ? `${today.data ? dayLabel(t.dueDate, today.data.date) : t.dueDate}${t.dueTime ? ` at ${t.dueTime}` : ""}` : "No date";

  // What the reminders will do, in one sentence.
  let reminder: { title: string; text: string; tone: "warn" | "calm" } | null = null;
  if (open) {
    if (!t.dueDate) reminder = { title: "No reminders", text: "It has no date, so I won't remind you. Pick a day below to get reminded.", tone: "calm" };
    else if (t.status === "backlog") reminder = { title: "No reminders", text: "It's set to Someday.", tone: "calm" };
    else if (nag && nag.snoozedUntil && new Date(nag.snoozedUntil) > new Date()) reminder = { title: `Quiet until ${clock(nag.snoozedUntil)}`, text: "You pushed it later. Reminders start again then.", tone: "calm" };
    else if (nag && new Date(nag.dueAt) <= new Date()) {
      const next = nag.nextAt ? rel(nag.nextAt) : "";
      const why = nag.state === "remark" ? `you added an update, so I check back every ${nag.intervalMin} minutes` : nag.state === "partial" ? `it's partly done, so I remind you every ${nag.intervalMin} minutes` : `it's not done yet, so I remind you every ${nag.intervalMin} minutes`;
      reminder = {
        title: next && !next.endsWith("ago") ? `Next reminder ${next}` : "Reminder due now",
        text: `${nag.sent ? `Reminded ${nag.sent === 1 ? "once" : `${nag.sent} times`} since ${clock(nag.dueAt)}. ` : ""}It's been due since ${clock(nag.dueAt)}; ${why}. ✓ Done stops it.`,
        tone: "warn",
      };
    } else reminder = { title: `First reminder ${when === "Today" ? "today" : when.toLowerCase().startsWith("tomorrow") ? "tomorrow" : `on ${when}`}${t.dueTime ? "" : ` at ${item("defaultTime") ?? "09:00"}`}`, text: "Then again until it's done, unless you mark it partly done or add an update.", tone: "calm" };
  }

  return (
    <div className="flex flex-col gap-4 px-4 pt-4">
      {/* Title */}
      <div className="flex flex-col gap-3 rounded-[20px] p-5" style={{ background: "var(--tg-section)", boxShadow: "var(--tg-ring)" }}>
        <div className="flex gap-3.5">
          <div className="pt-1"><TaskCheck t={t} size={26} /></div>
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <label htmlFor="task-title" className="sr-only">Title</label>
            <textarea
              id="task-title"
              rows={1}
              value={title}
              onChange={(e) => setTitle(e.target.value.replace(/\n/g, " "))}
              onBlur={() => title.trim() && title !== t.title && void run(() => api.patch(t.id, { title: title.trim() }), "Renamed")}
              className="field-sizing-content w-full resize-none bg-transparent font-display text-[23px] font-extrabold leading-tight tracking-tight outline-none"
            />
            <div className="flex flex-wrap items-center gap-x-1.5 text-[14px]" style={hint}>
              {t.projectTitle && t.projectSlug ? <Link to={to(`/project/${t.projectSlug}`)} style={{ color: "var(--tg-link)" }}>{t.projectTitle}</Link> : null}
              {t.projectTitle && <span>·</span>}
              <span>{STATUS[t.status].word}</span>
              {t.priority < 4 && <><span>·</span><span style={{ color: t.priority === 1 ? "var(--tg-danger)" : "var(--tg-warn)", fontWeight: 600 }}>{PRIORITY[t.priority]!.word}</span></>}
              {t.recurrence && <><span>·</span><span>🔁 {t.recurrence}</span></>}
              {t.rolloverCount > 0 && <><span>·</span><span style={{ color: "var(--tg-warn)" }}>moved from yesterday {t.rolloverCount === 1 ? "once" : `${t.rolloverCount} times`}</span></>}
              {isFollowUpDue(t.followUp) && <span className="rounded-full px-2 py-0.5 text-[11.5px] font-bold" style={{ background: "var(--tg-block-bg)", color: "var(--tg-danger)" }}>Follow-up due</span>}
            </div>
          </div>
        </div>
        {t.parent && <Link to={to(`/task/${t.parent.id}`)} className="pl-10 text-[13.5px]" style={{ color: "var(--tg-link)" }}>Part of: {t.parent.title}</Link>}
      </div>

      {/* Reminder explanation */}
      {reminder && (
        <div className="flex flex-col gap-1 rounded-[18px] px-4 py-3.5" style={reminder.tone === "warn" ? { background: "var(--tg-note-bg)", boxShadow: "0 0 0 1px var(--tg-note-line)" } : { background: "var(--tg-section)", boxShadow: "var(--tg-ring)" }}>
          <div className="flex items-center gap-2 font-display text-[15px] font-bold" style={{ color: reminder.tone === "warn" ? "var(--tg-note-fg)" : "var(--tg-fg)" }}>
            {reminder.title}
            <Explain text="I send reminders to Telegram until you act. Done stops them; Partly done or an Update makes them less frequent; Later moves the next one. You can change how often in Settings." />
          </div>
          <div className="text-[14px] leading-snug" style={{ color: reminder.tone === "warn" ? "var(--tg-note-fg)" : "var(--tg-hint)" }}>{reminder.text}</div>
        </div>
      )}

      {/* When / priority */}
      <Card>
        <div className="flex flex-col gap-2 px-4 py-3.5">
          <span className="text-[13px] font-semibold" style={hint}>When</span>
          <div className="flex flex-wrap items-center gap-2">
            <label className="sr-only" htmlFor="due-date">Date</label>
            <DateField id="due-date" ariaLabel="Date" value={t.dueDate ?? ""} onChange={(v) => void run(() => api.patch(t.id, { dueDate: v || null }), v ? "Date changed" : "Date removed")} />
            <label className="sr-only" htmlFor="due-time">Time</label>
            <TimeField id="due-time" ariaLabel="Time" value={t.dueTime ?? ""} onChange={(v) => void run(() => api.patch(t.id, { dueTime: v || null, ...(t.dueDate ? {} : { dueDate: today.data?.date }) }), "Time changed")} />
            {today.data && t.dueDate !== today.data.date && <button type="button" className="h-10 rounded-full px-3 text-[14px] font-medium" style={soft} onClick={() => void run(() => api.patch(t.id, { dueDate: today.data!.date }), "Moved to today")}>Today</button>}
            {t.dueDate && <button type="button" className="h-10 rounded-full px-3 text-[14px]" style={hint} onClick={() => void run(() => api.patch(t.id, { dueDate: null, dueTime: null }), "Date removed")}>Clear</button>}
          </div>
        </div>
        <div className="flex flex-col gap-2 px-4 py-3.5">
          <span className="text-[13px] font-semibold" style={hint}>Priority</span>
          <div role="radiogroup" aria-label="Priority" className="grid grid-cols-4 gap-1.5">
            {[1, 2, 3, 4].map((p) => (
              <button key={p} type="button" role="radio" aria-checked={t.priority === p} onClick={() => t.priority !== p && void run(() => api.patch(t.id, { priority: p }))} className="h-10 rounded-[10px] text-[14px] font-medium" style={t.priority === p ? { background: "var(--tg-accent)", color: "var(--tg-accent-fg)" } : soft}>
                {PRIORITY[p]!.word.replace("No priority", "None")}
              </button>
            ))}
          </div>
        </div>
      </Card>

      {/* Follow-up: chase me if no update lands in time */}
      <section aria-label="Follow-up" className="flex flex-col gap-2">
        <h2 className="m-0 flex items-center gap-2 px-1.5 font-display text-[14.5px] font-bold" style={{ color: "var(--tg-fg-2)" }}>
          Follow-up
          <Explain text="Set a follow-up and this task comes back to Needs you now when the time passes with no update. Adding an update below resets the clock. Snooze pushes the follow-up without clearing it." />
        </h2>
        <Card>
          <div className="flex flex-col gap-2.5 px-4 py-3.5">
            <FollowUpControls followUp={t.followUp}
              onSet={async (body) => { await run(() => api.setTaskFollowUp(t.id, body), "Follow-up set"); }}
              onClear={async () => { await run(() => api.clearTaskFollowUp(t.id), "Follow-up cleared"); }}
              onSnooze={async (days) => { await run(() => api.snoozeTaskFollowUp(t.id, days), "Follow-up snoozed"); }} />
            {workWindowOf(prefs.data).enabled && (() => {
              const at = nextWindowOpen(prefs.data, new Date(), taskArea(t));
              return at ? (
                <button type="button" className="self-start rounded-full px-3 py-2 text-[13px] font-semibold" style={soft}
                  onClick={() => void run(() => api.patch(t.id, { snoozedUntil: at.toISOString() }),
                    `Snoozed until the ${taskArea(t)} window opens (${at.toLocaleString("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit" })})`)}>
                  Snooze to next {taskArea(t)} window · {at.toLocaleString("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit" })}
                </button>
              ) : null;
            })()}
          </div>
        </Card>
      </section>

      {/* Topic meta: label / cost / material / supplier / depends-on */}
      <section aria-label="Topic" className="flex flex-col gap-2">
        <h2 className="m-0 flex items-center gap-2 px-1.5 font-display text-[14.5px] font-bold" style={{ color: "var(--tg-fg-2)" }}>
          Topic
          <Explain text="Work details for this topic: a status label (Not started, Waiting client, Blocked…), its cost, material and supplier, and which other topic it depends on. Waiting client sets a follow-up in 3 days automatically; Done adds a log entry automatically." />
        </h2>
        <Card>
          <div className="flex items-center gap-3 px-4 py-3.5">
            <span className="flex min-w-0 flex-1 flex-col gap-1">
              {topicMetaParts(topicOf(t), siblings).length > 0 ? (
                <TopicMetaLine t={t} siblings={siblings} />
              ) : (
                <span className="text-[14px] leading-snug" style={hint}>No label, cost, material, supplier or dependency yet.</span>
              )}
            </span>
            <button type="button" onClick={() => setEditingTopic(true)}
              className="inline-flex min-h-11 flex-none items-center gap-1.5 rounded-full px-4 text-[14px] font-medium" style={soft}>
              {topicOf(t) ? "Edit topic" : "Add topic details"}
            </button>
          </div>
        </Card>
        {editingTopic && <TopicEditSheet t={t} siblings={siblings} onClose={() => setEditingTopic(false)} />}
      </section>

      {/* Inquiry: who/where, answer record, convert */}
      <section aria-label="Inquiry" className="flex flex-col gap-2">
        <Card>
          <div className="flex items-center gap-3 px-4 py-3.5">
            <HelpCircle size={19} style={{ color: "var(--tg-accent)" }} aria-hidden />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="text-[15.5px] font-semibold">{t.kind === "inquiry" ? "Inquiry — to check later" : "Is this an inquiry?"}</span>
              <span className="text-[13.5px]" style={hint}>{t.kind === "inquiry" ? "Shows in More → Inquiry, grouped by project. A date above reminds you (meeting, call)." : "Tick it and it moves to More → Inquiry, grouped by project, instead of your task lists."}</span>
            </span>
            <button type="button" role="switch" aria-checked={t.kind === "inquiry"} aria-label="This is an inquiry"
              onClick={() => void run(() => api.patch(t.id, { kind: t.kind === "inquiry" ? "task" : "inquiry" }), t.kind === "inquiry" ? "Back to a normal task" : "Saved as inquiry — find it in More → Inquiry")}
              className="flex h-8 w-14 flex-none items-center rounded-full px-1 transition-colors" style={{ background: t.kind === "inquiry" ? "var(--tg-accent)" : "var(--tg-chip)" }}>
              <span className="h-6 w-6 rounded-full bg-white shadow transition-transform" style={{ transform: t.kind === "inquiry" ? "translateX(24px)" : "translateX(0)" }} />
            </button>
          </div>
          {t.kind === "inquiry" && (
            <div className="flex flex-col gap-2.5 px-4 py-3.5">
              <span className="flex flex-col gap-1">
                <label htmlFor="inq-person" className="text-[13px] font-semibold" style={hint}>Who to ask (from project info)</label>
                {t.projectSlug ? (
                  <>
                    <select id="inq-person" value={t.inquiryPersonId ?? ""}
                      onChange={(e) => void run(() => api.patch(t.id, { inquiryPersonId: e.target.value || null }), e.target.value ? "Person saved" : "Person cleared")}
                      className="rounded-[16px] px-3 py-2.5 text-[15px] outline-none" style={{ background: "var(--tg-secondary)", color: "var(--tg-fg)" }}>
                      <option value="">No one yet</option>
                      {people.map((person) => (
                        <option key={person.id} value={person.id}>
                          {person.name}{person.role ? ` · ${person.role}` : ""}
                        </option>
                      ))}
                    </select>
                    <span className="text-[13px]" style={hint}>
                      {t.inquiryContact
                        ? <>{[t.inquiryContact, t.inquiryRole, t.inquiryPhone, t.inquiryLocation].filter(Boolean).join(" · ")} — </>
                        : people.length === 0 ? "No people in this project yet — " : ""}
                      <Link to={to(`/project/${t.projectSlug}`)} style={{ color: "var(--tg-link)" }}>edit contact details in Project info</Link>
                    </span>
                  </>
                ) : (
                  <span className="text-[13.5px]" style={hint}>
                    {t.inquiryContact
                      ? `${[t.inquiryContact, t.inquiryRole, t.inquiryPhone, t.inquiryLocation].filter(Boolean).join(" · ")} — put this inquiry in a project and the contact moves into that project's info.`
                      : "Put this inquiry in a project first — people and their contact details live in the project info."}
                  </span>
                )}
              </span>
              <span className="flex flex-col gap-1">
                <label htmlFor="inq-answer" className="text-[13px] font-semibold" style={hint}>
                  {t.status === "done" ? `Answered${t.inquiryAnsweredAt ? ` · ${new Date(t.inquiryAnsweredAt).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}` : ""} — what you found (kept as the record)` : "What did you find?"}
                </label>
                <textarea id="inq-answer" value={answer} maxLength={4000} rows={3} onChange={(e) => setAnswer(e.target.value)}
                  placeholder="Write the answer / finding here…" className="rounded-[16px] px-3 py-2.5 text-[15px] outline-none" style={{ background: "var(--tg-secondary)", color: "var(--tg-fg)" }} />
              </span>
              <div className="flex flex-wrap gap-2">
                {open ? (
                  <Button tone="accent" disabled={!answer.trim()} onClick={() => void run(() => api.answerInquiry(t.id, answer.trim()), "Answered — record kept in Inquiry")}>Mark answered</Button>
                ) : (
                  <Button disabled={!answer.trim() || answer.trim() === (t.inquiryAnswer ?? "")} onClick={() => void run(() => api.answerInquiry(t.id, answer.trim()), "Answer updated")}>Save answer</Button>
                )}
                <Button onClick={() => void run(() => api.inquiryToTask(t.id), "Now a task — the finding is saved as an update on it")}><ListChecks size={15} aria-hidden />Make task</Button>
                <Button onClick={() => void run(async () => { const r = await api.inquiryToNote(t.id); toast.show({ text: `Note saved: ${r.path}` }); })}><NotebookPen size={15} aria-hidden />Make note</Button>
              </div>
            </div>
          )}
        </Card>
      </section>

      {open && t.kind !== "inquiry" && <PlanCard taskId={t.id} />}

      {/* Steps */}
      <section aria-label="Steps" className="flex flex-col gap-2">
        <h2 className="m-0 flex items-center gap-2 px-1.5 font-display text-[14.5px] font-bold" style={{ color: "var(--tg-fg-2)" }}>
          Steps {t.children.length > 0 && <span className="font-normal" style={hint}>{`${t.sub.done} of ${t.sub.total} · ${pct}%`}</span>}
          <Explain text="Break a task into smaller steps. Ticking steps fills in the task's progress. Steps are saved as indented checkboxes under the task in your note." />
        </h2>
        <Card>
          {pct > 0 && <div className="px-4 py-3"><div className="h-1.5 overflow-hidden rounded-full" style={{ background: "var(--tg-secondary)" }}><div className="h-1.5 rounded-full" style={{ width: `${pct}%`, background: "var(--tg-accent)" }} /></div></div>}
          <DraggableList items={t.children} onSave={(order) => api.reorderSubtasks(t.id, order)} renderItem={(c) => (
            <div className="flex items-start gap-3 px-4 py-3">
              <TaskCheck t={c} size={21} />
              <span className="flex flex-col text-[15.5px]">
                <span className={c.status === "done" ? "line-through" : ""} style={c.status === "done" ? hint : undefined}>{c.title}</span>
                {c.lastRemark && <span className="text-[13px]" style={hint}>{c.lastRemark.text}</span>}
              </span>
            </div>
          )} />
          <form className="flex items-center gap-2 px-4 py-2.5" onSubmit={(e) => { e.preventDefault(); if (step.trim()) void run(() => api.addSubtasks(t.id, [step.trim()]).then(() => setStep(""))); }}>
            <Plus size={18} style={hint} aria-hidden />
            <label htmlFor="new-step" className="sr-only">Add a step</label>
            <input id="new-step" value={step} onChange={(e) => setStep(e.target.value)} placeholder="Add a step" className="h-10 flex-1 bg-transparent text-[15.5px] outline-none" />
            {step.trim() && <Button tone="accent" type="submit" className="min-h-9 px-3 text-[14px]">Add</Button>}
          </form>
        </Card>
        <TgBreakdown task={t} />
      </section>

      {/* Updates (remarks) */}
      <section aria-label="Updates" className="flex flex-col gap-2">
        <h2 className="m-0 flex items-center gap-2 px-1.5 font-display text-[14.5px] font-bold" style={{ color: "var(--tg-fg-2)" }}>
          Updates
          <Explain text="Write what's happening, like “waiting for parts” or “called, no answer”. The task shows as Waiting, and I check back later instead of the usual reminders." />
        </h2>
        <Card>
          {[...t.remarks].reverse().map((r, i) => (
            <div key={i} className="flex flex-col px-4 py-3 text-[15px]">
              {r.text}
              <span className="text-[12.5px]" style={hint}>{`${rel(r.at)} · from ${r.source === "telegram" ? "Telegram" : "the app"}`}</span>
            </div>
          ))}
          <form className="flex items-center gap-2 px-4 py-2.5" onSubmit={(e) => { e.preventDefault(); if (update.trim()) void run(() => api.remark(t.id, update.trim()).then(() => setUpdate("")), "Update saved. I'll check back later instead of nagging."); }}>
            <label htmlFor="update" className="sr-only">Write an update</label>
            <input id="update" value={update} onChange={(e) => setUpdate(e.target.value)} placeholder={t.remarks.length ? "Add another update" : "What's happening? e.g. waiting for parts"} className="h-10 flex-1 bg-transparent text-[15.5px] outline-none" />
            <Button tone="accent" type="submit" disabled={!update.trim()} className="min-h-9 px-3 text-[14px]">Save</Button>
          </form>
          {t.followUp && <p className="m-0 px-4 pb-3 text-[12.5px]" style={hint}>Saving an update resets an interval follow-up's clock (a date follow-up stays on its date).</p>}
        </Card>
      </section>

      {/* Draw on this task */}
      <section aria-label="Draw" className="flex flex-col gap-2">
        <h2 className="m-0 flex items-center gap-2 px-1.5 font-display text-[14.5px] font-bold" style={{ color: "var(--tg-fg-2)" }}>
          Draw
          <Explain text="Sketch with your pen. The drawing is saved as a picture under this task in its note, so Obsidian shows it too. Open the note to see or edit drawings." />
        </h2>
        <Card>
          <div className="flex items-center gap-3 px-4 py-3">
            <span className="flex-1 text-[14px] leading-snug" style={hint}>Attach a pen sketch to this task.</span>
            <button type="button" onClick={() => setDrawing(true)} className="inline-flex min-h-11 items-center gap-1.5 rounded-full px-4 text-[14px] font-medium" style={soft}><PenLine size={15} aria-hidden />Draw</button>
          </div>
        </Card>
        {drawing && (
          <Suspense fallback={null}><InkEditor taskId={t.id} onClose={() => setDrawing(false)} onSaved={async () => { setDrawing(false); await refreshAll(); toast.show({ text: "Ink saved under this task" }); }} /></Suspense>
        )}
      </section>

      {/* History + source */}
      {t.reminders.length > 0 && (
        <section aria-label="Reminders sent" className="flex flex-col gap-2 px-1.5">
          <h2 className="m-0 font-display text-[14.5px] font-bold" style={{ color: "var(--tg-fg-2)" }}>Reminders sent</h2>
          {t.reminders.slice(0, 6).map((r) => (
            <div key={r.sentAt} className="flex gap-3 text-[14.5px]">
              <span className="w-12 flex-none" style={hint}>{clock(r.sentAt)}</span>
              <span>{`Reminder on Telegram${r.ackAt ? " · you responded" : ""}`}</span>
            </div>
          ))}
        </section>
      )}
      {t.notePath && (
        <div className="flex flex-col gap-1.5 rounded-[18px] px-4 py-3 text-[13.5px]" style={{ background: "var(--tg-secondary)" }}>
          <span className="flex items-center gap-2" style={hint}><FileText size={14} aria-hidden />Saved in <code className="truncate">{t.notePath}</code>{t.sourceLine ? ` · line ${t.sourceLine}` : ""}</span>
          <span className="flex gap-4">
            {t.noteId && <Link to={to(`/notes/${t.noteId}`)} style={{ color: "var(--tg-link)" }}>Open the note</Link>}
            {!tg && <a href={`obsidian://open?file=${encodeURIComponent(t.notePath.replace(/\.md$/, ""))}`} className="inline-flex items-center gap-1" style={hint}>Open in Obsidian <ExternalLink size={11} aria-hidden /></a>}
          </span>
        </div>
      )}

      {/* Actions */}
      <div className="sticky bottom-0 z-10 -mx-4 flex flex-col gap-2 px-4 pb-3 pt-6" style={{ background: "linear-gradient(to top, var(--tg-bg) 75%, transparent)", paddingBottom: "calc(12px + var(--tg-safe-area-inset-bottom, 0px))" }}>
        <div className="flex gap-2">
          {open && <button type="button" className={btn} style={soft} onClick={() => setSheet("partly")}>Partly done</button>}
          {open && <button type="button" className={btn} style={soft} onClick={() => setSheet("later")}><Clock size={16} aria-hidden />Later</button>}
          <button type="button" aria-label={t.pinned ? "Unpin from Today" : "Pin to Today"} aria-pressed={t.pinned} title={t.pinned ? "Pinned to Today" : "Pin to Today"} className="flex h-11 w-11 flex-none items-center justify-center rounded-full" style={t.pinned ? { background: "var(--tg-accent-soft)", color: "var(--tg-link)" } : soft} onClick={() => void run(() => api.patch(t.id, { pinned: !t.pinned }), t.pinned ? "Unpinned" : "Pinned to Today")}><Pin size={17} /></button>
          <button type="button" aria-label="Delete task" className="flex h-11 w-11 flex-none items-center justify-center rounded-full" style={{ background: "var(--tg-block-bg)", color: "var(--tg-danger)" }} onClick={() => setSheet("delete")}><Trash2 size={17} /></button>
        </div>
        {!tg && (open ? (
          <button type="button" onClick={() => void done()} className="h-[52px] rounded-[18px] text-[16px] font-semibold" style={{ background: "var(--tg-accent)", color: "var(--tg-accent-fg)" }}>{t.kind === "inquiry" ? "✓ Answered" : "✓ Done"}</button>
        ) : (
          <button type="button" onClick={() => void act("reopen", "Back on your list")} className="h-[52px] rounded-[18px] text-[16px] font-semibold" style={soft}>Not done after all</button>
        ))}
      </div>

      {sheet === "partly" && (
        <Confirm title="How far along?" text="I'll remind you less often while it's partly done." confirm="" onClose={() => setSheet(null)} onConfirm={() => setSheet(null)}>
          <div className="grid grid-cols-3 gap-2">
            {(["p25", "p50", "p75"] as const).map((a) => <Button key={a} onClick={() => { setSheet(null); void act(a, `Marked ${a.slice(1)}% done`); }}>{a.slice(1)}%</Button>)}
          </div>
          <Button onClick={() => { setSheet(null); void act("start", "Marked as started"); }}>Just started</Button>
        </Confirm>
      )}
      {sheet === "later" && <LaterSheet taskId={t.id} onClose={() => setSheet(null)} />}
      {sheet === "delete" && (
        <Confirm
          title="Delete this task?"
          text={<>“{t.title}”{t.children.length ? ` and its ${t.children.length} step${t.children.length > 1 ? "s" : ""}` : ""} will be removed from <code>{t.notePath ?? "the app"}</code>. You can undo for a few seconds.</>}
          confirm="Delete"
          onClose={() => setSheet(null)}
          onConfirm={async () => {
            setSheet(null);
            try {
              const r = await api.deleteTask(t.id);
              haptic.ok();
              navigate(-1); // leave first, so this screen doesn't reload a task that's gone
              qc.removeQueries({ queryKey: ["detail", t.id] });
              toast.show({ text: `Deleted: ${r.title}`, undo: r.undo ? () => api.undo(r.undo!) : undefined });
              await refreshAll();
            } catch (e) {
              haptic.err();
              toast.show({ text: errorText(e, "Couldn't delete that task. Try again.") });
            }
          }}
        />
      )}
    </div>
  );
}
