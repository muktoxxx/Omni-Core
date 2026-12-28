import { useQuery } from "@tanstack/react-query";
import { HelpCircle, MapPin, MessageCircle, Phone, Plus } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router";
import { api, errorText } from "../lib/api";
import type { TaskCard } from "../lib/types";
import { AddSheet } from "./AddSheet";
import { useBack, usePrimary, useTo } from "./platform";
import { Card, Empty, Group, hint, PageTitle } from "./ui";

/**
 * More → Inquiry: everything you need to check or ask about later, across
 * all projects, grouped by project. Open inquiries first; answered ones
 * stay as a record with what you found. Tap one to answer it, or turn the
 * finding into a task or a note.
 */
export function InquiryScreen() {
  const q = useQuery({ queryKey: ["inquiries"], queryFn: api.inquiries });
  const navigate = useNavigate();
  const to = useTo();
  const [adding, setAdding] = useState(false);
  const [showAnswered, setShowAnswered] = useState(false);
  useBack(() => navigate(to("/more")));
  usePrimary(adding ? null : { label: "New inquiry", onClick: () => setAdding(true) }, [adding]);
  const d = q.data;
  return (
    <div className="flex flex-col gap-5 pb-6 pt-2">
      <PageTitle
        icon={<HelpCircle size={26} style={{ color: "var(--tg-accent)" }} aria-hidden />}
        title="Inquiry"
        sub={d ? `${d.counts.open} to check${d.counts.answered ? ` · ${d.counts.answered} answered` : ""} — grouped by project` : "Things to check or ask about later, grouped by project"}
      />
      <div className="flex flex-wrap gap-2 px-4">
        <button type="button" onClick={() => setAdding(true)} className="flex items-center gap-1.5 rounded-full px-3.5 py-2 text-[13.5px] font-semibold" style={{ background: "var(--tg-accent)", color: "var(--tg-accent-fg)" }}>
          <Plus size={15} aria-hidden />New inquiry
        </button>
        {!!d?.counts.answered && (
          <button type="button" aria-pressed={showAnswered} onClick={() => setShowAnswered((v) => !v)} className="rounded-full px-3.5 py-2 text-[13.5px] font-semibold" style={{ background: showAnswered ? "var(--tg-accent-soft)" : "var(--tg-chip)", color: "var(--tg-fg)" }}>
            {showAnswered ? "Hide answered" : `Show answered (${d.counts.answered})`}
          </button>
        )}
      </div>
      {q.isError && <Empty title="Couldn't load inquiries" text={errorText(q.error, "Try again in a moment.")} />}
      {d && d.counts.open === 0 && !showAnswered && (
        <Empty title="Nothing to check" text="Add an inquiry when something needs checking later — who to ask, where, and a date if you have a meeting. It stays here, grouped by project, until you answer it." />
      )}
      {(["work", "personal", null] as const).map((area) => {
        const inArea = (d?.groups ?? []).filter((g) => (g.projectArea ?? null) === area)
          .map((g) => ({ g, rows: showAnswered ? [...g.open, ...g.answered] : g.open }))
          .filter((x) => x.rows.length);
        if (!inArea.length) return null;
        return (
          <div key={area ?? "none"} className="flex flex-col gap-5">
            <h2 className="m-0 px-5 font-display text-[15px] font-extrabold uppercase tracking-[0.08em]" style={hint}>
              {area === "work" ? "Work" : area === "personal" ? "Personal" : "No project"}
            </h2>
            {inArea.map(({ g, rows }) => (
              <Group key={g.projectSlug ?? "none"} title={g.projectTitle ?? "No project"}>
                <Card>
                  {rows.map((t) => <InquiryRow key={t.id} t={t} />)}
                </Card>
              </Group>
            ))}
          </div>
        );
      })}
      {adding && <AddSheet initialKind="inquiry" onClose={() => setAdding(false)} />}
    </div>
  );
}

function InquiryRow({ t }: { t: TaskCard }) {
  const navigate = useNavigate();
  const to = useTo();
  const answered = t.status === "done";
  const who = [t.inquiryContact, t.inquiryRole ? `(${t.inquiryRole})` : ""].filter(Boolean).join(" ");
  const meta = [who, t.inquiryLocation, t.dueDate ? `${t.dueDate}${t.dueTime ? ` ${t.dueTime}` : ""}` : ""].filter(Boolean).join(" · ");
  const digits = (t.inquiryPhone ?? "").replace(/[^\d+]/g, "");
  return (
    <div className="flex items-start gap-3 px-4 py-3.5">
      <span aria-hidden className="mt-0.5 flex h-6 w-6 flex-none items-center justify-center rounded-full text-[13px] font-extrabold"
        style={answered ? { background: "var(--tg-accent)", color: "var(--tg-accent-fg)" } : { background: "var(--tg-accent-soft)", color: "var(--tg-link)" }}>
        {answered ? "✓" : "?"}
      </span>
      <button type="button" onClick={() => navigate(to(`/task/${t.id}`))} className="flex min-w-0 flex-1 flex-col gap-0.5 text-left" aria-label={`Open inquiry “${t.title}”`}>
        <span className={`text-[16px] font-medium leading-snug [overflow-wrap:anywhere] ${answered ? "line-through" : ""}`} style={answered ? hint : undefined}>{t.title}</span>
        {meta && <span className="flex items-center gap-1 text-[13.5px]" style={hint}>{t.inquiryLocation && <MapPin size={12} aria-hidden />}{meta}</span>}
        {answered && t.inquiryAnswer && <span className="text-[13.5px] leading-snug" style={{ color: "var(--tg-fg-2)" }}>{t.inquiryAnswer}</span>}
      </button>
      {t.inquiryLocationUrl && (
        <a href={t.inquiryLocationUrl} target="_blank" rel="noreferrer" aria-label="Open project location in Maps" className="flex h-10 w-10 flex-none items-center justify-center rounded-full" style={{ background: "var(--tg-chip)", color: "var(--tg-link)" }} onClick={(e) => e.stopPropagation()}>
          <MapPin size={16} aria-hidden />
        </a>
      )}
      {digits && !answered && (
        <span className="flex flex-none gap-1">
          <a href={`tel:${digits}`} aria-label={`Call ${t.inquiryContact ?? digits}`} className="flex h-10 w-10 items-center justify-center rounded-full" style={{ background: "var(--tg-chip)", color: "var(--tg-link)" }} onClick={(e) => e.stopPropagation()}>
            <Phone size={16} aria-hidden />
          </a>
          <a href={`https://wa.me/${digits.replace(/^\+/, "")}`} target="_blank" rel="noreferrer" aria-label={`WhatsApp ${t.inquiryContact ?? digits}`} className="flex h-10 w-10 items-center justify-center rounded-full" style={{ background: "var(--tg-chip)", color: "var(--tg-link)" }} onClick={(e) => e.stopPropagation()}>
            <MessageCircle size={16} aria-hidden />
          </a>
        </span>
      )}
    </div>
  );
}
