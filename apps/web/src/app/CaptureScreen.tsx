import { useQuery } from "@tanstack/react-query";
import { Mic, Square, Sparkles, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { api, ApiError, refreshAll } from "../lib/api";
import type { CaptureAction, CaptureKind, CaptureResult } from "../lib/types";
import { isNative, nativeSpeech, syncNativeNotifications, syncWidgets } from "./native";
import { useBack, usePrimary, useTo } from "./platform";
import { Card, Group, hint, PageTitle, useToast } from "./ui";

const KINDS: CaptureKind[] = ["task", "reminder", "project", "note", "log"];
const KIND_LABEL: Record<CaptureKind, string> = { task: "Task", reminder: "Reminder", project: "New project", note: "Note", log: "Log" };

/**
 * Voice note / voice chat / natural-language quick add.
 * Record (or type) → transcript → understood actions → EDITABLE preview → apply.
 * Nothing is created until "Add these" is tapped.
 */
export function CaptureScreen() {
  const navigate = useNavigate();
  const to = useTo();
  const toast = useToast();
  const [params] = useSearchParams();
  const status = useQuery({ queryKey: ["capture-status"], queryFn: api.captureStatus });
  const [text, setText] = useState(params.get("text") ?? "");
  const [recording, setRecording] = useState(false);
  const [live, setLive] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<CaptureResult | null>(null);
  const [actions, setActions] = useState<CaptureAction[]>([]);
  const recorder = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const recognition = useRef<{ stop: () => void } | null>(null);
  const audio = useRef<{ base64: string; mime: string } | null>(null);

  useBack(() => navigate(to("/")));
  usePrimary(null, []);

  // Shared text / shortcut text arrives prefilled; understand it straight away.
  const autoRan = useRef(false);
  useEffect(() => {
    if (autoRan.current || !params.get("text")) return;
    autoRan.current = true;
    void understand(params.get("text")!, undefined, "share");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function understand(transcript: string, withAudio?: { base64: string; mime: string }, source = "voice") {
    setBusy(true);
    try {
      const r = await api.captureUnderstand({
        transcript: transcript.trim() || undefined,
        audioBase64: withAudio?.base64,
        audioMime: withAudio?.mime,
        source,
      });
      setResult(r);
      setActions(r.actions);
      setText(r.transcript);
    } catch (e) {
      const body = e instanceof ApiError ? (e.body as { message?: string; queued?: boolean }) : null;
      toast.show({ text: body?.message ?? "Couldn't understand that — try again, or type it." });
    } finally {
      setBusy(false);
    }
  }

  async function startRecording() {
    setLive("");
    audio.current = null;
    // Android: on-device speech recognition gives a transcript with no keys and no upload.
    if (isNative()) {
      setRecording(true);
      try {
        const transcript = await nativeSpeech(navigator.language?.startsWith("ar") ? "ar-SA" : "en-US");
        setText(transcript);
        await understand(transcript);
      } catch {
        toast.show({ text: "Speech recognition didn't work here — type it, or check microphone permission." });
      } finally {
        setRecording(false);
      }
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = MediaRecorder.isTypeSupported("audio/webm") ? "audio/webm" : "";
      const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      chunks.current = [];
      rec.ondataavailable = (e) => e.data.size && chunks.current.push(e.data);
      rec.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(chunks.current, { type: rec.mimeType || "audio/webm" });
        const buf = new Uint8Array(await blob.arrayBuffer());
        let bin = "";
        for (let i = 0; i < buf.length; i += 8192) bin += String.fromCharCode(...buf.subarray(i, i + 8192));
        audio.current = { base64: btoa(bin), mime: blob.type };
        await understand(live || text, audio.current);
      };
      recorder.current = rec;
      rec.start();
      setRecording(true);
      // Live transcript where the browser offers speech recognition (Chrome/Android).
      const SR = (window as unknown as { SpeechRecognition?: never; webkitSpeechRecognition?: never }).SpeechRecognition
        ?? (window as unknown as { webkitSpeechRecognition?: never }).webkitSpeechRecognition;
      if (SR) {
        const r = new (SR as new () => {
          lang: string; continuous: boolean; interimResults: boolean;
          onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void; stop: () => void; start: () => void;
        })();
        r.lang = navigator.language || "en-US";
        r.continuous = true;
        r.interimResults = true;
        r.onresult = (e) => setLive([...Array.from(e.results)].map((res) => res[0]?.transcript ?? "").join(" "));
        r.start();
        recognition.current = r;
      }
    } catch {
      toast.show({ text: "Microphone permission was not granted — you can type instead." });
    }
  }

  function stopRecording() {
    recognition.current?.stop();
    recorder.current?.stop();
    setRecording(false);
  }

  async function apply() {
    if (!result || !actions.length) return;
    setBusy(true);
    try {
      const r = await api.captureApply(result.id, actions);
      await refreshAll();
      void syncNativeNotifications();
      void syncWidgets();
      toast.show({ text: `Added ${r.applied.length} thing${r.applied.length > 1 ? "s" : ""}: ${r.applied.map((a) => a.title).join(", ")}` });
      navigate(to("/"));
    } catch (e) {
      const body = e instanceof ApiError ? (e.body as { message?: string }) : null;
      toast.show({ text: body?.message ?? "Couldn't add those — check the preview." });
    } finally {
      setBusy(false);
    }
  }

  const patch = (i: number, p: Partial<CaptureAction>) => setActions((xs) => xs.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const input = "w-full rounded-[10px] px-3 py-2 text-[15px]";
  const inputStyle = { background: "var(--tg-secondary)", color: "var(--tg-fg)" } as const;

  return (
    <div className="flex flex-col gap-4 pb-10 pt-2">
      <PageTitle icon={<Mic size={24} aria-hidden style={{ color: "var(--tg-accent)" }} />} title="Voice & quick add"
        sub="Say it like you'd say it to a person. I work out what's a task, a reminder, a project or a note — you check before anything is added." />
      <Group title="Say or type it">
        <Card>
          <div className="flex flex-col gap-3 px-4 py-4">
            <button type="button" onClick={() => (recording ? stopRecording() : void startRecording())}
              className="flex h-14 items-center justify-center gap-2 rounded-[14px] text-[16px] font-semibold"
              style={{ background: recording ? "var(--tg-danger)" : "var(--tg-accent)", color: "var(--tg-accent-fg)" }}
              aria-pressed={recording}>
              {recording ? <><Square size={18} aria-hidden />Stop & understand</> : <><Mic size={18} aria-hidden />Record a voice note</>}
            </button>
            {recording && <p role="status" className="m-0 text-[14px]" style={hint}>{live || "Listening… try: “Tomorrow 9am call the ISP, remind me to pay the bill Friday, create a project called Garden.”"}</p>}
            <textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} className={input} style={inputStyle}
              placeholder="…or type: Remind me tomorrow 9am to call the ISP. Buy milk. Note: gate code 1234. ذكرني غدا أدفع الفاتورة"
              aria-label="What do you want to capture?" />
            <button type="button" disabled={busy || !text.trim()} onClick={() => void understand(text, audio.current ?? undefined, "text")}
              className="flex h-11 items-center justify-center gap-2 rounded-[12px] text-[15px] font-semibold disabled:opacity-50"
              style={{ background: "var(--tg-chip)", color: "var(--tg-fg)" }}>
              <Sparkles size={16} aria-hidden />{busy ? "Understanding…" : "Understand this"}
            </button>
            <p className="m-0 text-[13px] leading-snug" style={hint}>
              {status.data
                ? `Transcription: ${status.data.whisperApi ? "your Whisper server" : status.data.localCommand ? "local whisper command" : "on-device / typed (no keys needed)"}. Understanding: ${status.data.aiUnderstanding ? "your AI model, with the built-in parser as fallback" : "built-in English/Arabic parser (works with AI off)"}.`
                : "Works with no API keys: on-device speech or typing, understood by the built-in parser."}
            </p>
          </div>
        </Card>
      </Group>

      {result && (
        <Group title={`Preview — ${result.summary} (via ${result.understoodBy})`}>
          <Card>
            {actions.map((a, i) => (
              <div key={i} className="flex flex-col gap-2 px-4 py-3.5">
                <div className="flex items-center gap-2">
                  <select value={a.kind} onChange={(e) => patch(i, { kind: e.target.value as CaptureKind })} className="rounded-[8px] px-2 py-1.5 text-[13.5px] font-semibold" style={inputStyle} aria-label="Kind">
                    {KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
                  </select>
                  <span className="text-[12.5px]" style={hint}>{Math.round(a.confidence * 100)}% sure</span>
                  <span className="flex-1" />
                  <button type="button" aria-label="Remove" onClick={() => setActions((xs) => xs.filter((_, j) => j !== i))} style={hint}><Trash2 size={16} aria-hidden /></button>
                </div>
                <input value={a.title} onChange={(e) => patch(i, { title: e.target.value })} className={input} style={inputStyle} aria-label="Title" />
                {(a.kind === "task" || a.kind === "reminder") && (
                  <div className="flex flex-wrap gap-2">
                    <input type="date" value={a.dueDate ?? ""} onChange={(e) => patch(i, { dueDate: e.target.value || undefined })} className="rounded-[10px] px-2 py-2 text-[14px]" style={inputStyle} aria-label="Date" />
                    <input type="time" value={a.dueTime ?? ""} onChange={(e) => patch(i, { dueTime: e.target.value || undefined })} className="rounded-[10px] px-2 py-2 text-[14px]" style={inputStyle} aria-label="Time" />
                    <select value={a.priority ?? 3} onChange={(e) => patch(i, { priority: Number(e.target.value) })} className="rounded-[10px] px-2 py-2 text-[14px]" style={inputStyle} aria-label="Priority">
                      <option value={1}>Urgent</option><option value={2}>High</option><option value={3}>Normal</option>
                    </select>
                    <input value={a.projectName ?? a.projectSlug ?? ""} placeholder="Project (optional)"
                      onChange={(e) => patch(i, { projectName: e.target.value || undefined, projectSlug: undefined })}
                      className="min-w-[130px] flex-1 rounded-[10px] px-3 py-2 text-[14px]" style={inputStyle} aria-label="Project" />
                  </div>
                )}
                {a.recurrence && <span className="text-[13px]" style={hint}>Repeats: {a.recurrence}</span>}
                {a.tags.length > 0 && <span className="text-[13px]" style={hint}>{a.tags.map((t) => `#${t}`).join(" ")}</span>}
              </div>
            ))}
            <div className="flex flex-col gap-2 px-4 py-4">
              <button type="button" disabled={busy || !actions.length} onClick={() => void apply()}
                className="h-12 rounded-[12px] text-[15.5px] font-semibold disabled:opacity-50"
                style={{ background: "var(--tg-accent)", color: "var(--tg-accent-fg)" }}>
                Add {actions.length} thing{actions.length === 1 ? "" : "s"}
              </button>
              <span className="text-[13px]" style={hint}>The original words{result.audioPath ? " and recording" : ""} are kept as a note, so you can always see where these came from.</span>
            </div>
          </Card>
        </Group>
      )}
    </div>
  );
}
