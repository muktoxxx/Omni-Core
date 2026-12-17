import { useQuery } from "@tanstack/react-query";
import { Mic, Square, Sparkles, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { api, errorText, refreshAll } from "../lib/api";
import type { CaptureAction, CaptureKind, CaptureResult } from "../lib/types";
import { isNative, nativeSpeech, stopNativeSpeech, syncNativeNotifications, syncWidgets } from "./native";
import { useBack, usePrimary, useTo } from "./platform";
import { Card, DateField, Group, hint, PageTitle, Select, TimeField, useToast } from "./ui";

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
  const [error, setError] = useState("");
  const [hasAudio, setHasAudio] = useState(false);
  // Refs mirror state for recorder callbacks: onstop/onresult closures would
  // otherwise capture the empty live/text from when recording started, losing
  // the transcript (the "clicked Understand, nothing happened" bug).
  const liveRef = useRef("");
  const textRef = useRef(text);
  const [actions, setActions] = useState<CaptureAction[]>([]);
  const recorder = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const recognition = useRef<{ stop: () => void } | null>(null);
  const audio = useRef<{ base64: string; mime: string } | null>(null);
  const previewRef = useRef<HTMLDivElement>(null);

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
    if (!transcript.trim() && !withAudio) {
      setError("Nothing to understand yet — record, dictate, or type something first.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const r = await Promise.race([
        api.captureUnderstand({
          transcript: transcript.trim() || undefined,
          audioBase64: withAudio?.base64,
          audioMime: withAudio?.mime,
          source,
        }),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Understanding timed out — check the connection and tap Understand again. Your words are still here.")), 40_000)),
      ]);
      if (!r.actions?.length) {
        const msg = "I heard you, but couldn't turn that into a task or note — edit the words above and tap Understand again.";
        setError(msg);
        toast.show({ text: msg });
        return;
      }
      setResult(r);
      setActions(r.actions);
      setText(r.transcript);
      requestAnimationFrame(() => previewRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
    } catch (e) {
      const msg = errorText(e, "Couldn't understand that — try again, or type it.");
      setError(msg); // persistent inline, a toast alone is easy to miss
      toast.show({ text: msg });
    } finally {
      setBusy(false);
    }
  }

  async function startRecording() {
    setLive("");
    liveRef.current = "";
    setError("");
    audio.current = null;
    setHasAudio(false);
    // Android: on-device speech recognition gives a transcript with no keys and no upload.
    if (isNative()) {
      setRecording(true);
      try {
        const transcript = await nativeSpeech(navigator.language?.startsWith("ar") ? "ar-SA" : "en-US");
        setText(transcript);
        await understand(transcript);
      } catch (e) {
        const raw = e instanceof Error ? e.message : String((e as { message?: string })?.message ?? e ?? "");
        const msg = /didn't catch|no match|timed out/i.test(raw)
          ? "I didn't catch that — tap Record and speak again, or type it below."
          : /permission/i.test(raw)
            ? "Microphone permission was not granted — allow it for OmniCore in Android settings, or type it below."
            : "Speech recognition didn't work here — type it below, or check microphone permission for OmniCore in Android settings.";
        setError(msg);
        toast.show({ text: msg });
      } finally {
        setRecording(false);
      }
      return;
    }
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      const msg = "Microphone needs a secure (https) page in this browser. Type it instead, or open OmniCore over https.";
      setError(msg);
      toast.show({ text: msg });
      return;
    }
    if (typeof MediaRecorder === "undefined") {
      const msg = "This browser can't record audio. Type it instead, or use Chrome/Edge/Android app.";
      setError(msg);
      toast.show({ text: msg });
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
        setHasAudio(true);
        const transcript = liveRef.current || textRef.current;
        if (transcript.trim()) setText(transcript);
        await understand(transcript, audio.current);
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
          onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
          onerror: ((e: { error?: string }) => void) | null;
          stop: () => void; start: () => void;
        })();
        r.lang = navigator.language || "en-US";
        r.continuous = true;
        r.interimResults = true;
        r.onresult = (e) => {
          const heard = [...Array.from(e.results)].map((res) => res[0]?.transcript ?? "").join(" ");
          liveRef.current = heard;
          setLive(heard);
          setText(heard);
          textRef.current = heard;
        };
        r.onerror = (e) => {
          if (e.error === "not-allowed" || e.error === "service-not-allowed") {
            setError("Speech recognition was blocked by the browser. Allow microphone permission, or type it.");
          }
        };
        r.start();
        recognition.current = r;
      }
    } catch (e) {
      const name = (e as { name?: string })?.name;
      const msg = name === "NotFoundError" || name === "OverconstrainedError"
        ? "No microphone found on this device. Type it instead."
        : "Microphone permission was not granted — allow it in the browser address bar, or type instead.";
      setError(msg);
      toast.show({ text: msg });
    }
  }

  function stopRecording() {
    if (isNative()) {
      // Finish listening: the pending nativeSpeech() resolves with the
      // transcript and understand() runs. (Before, Stop only touched the
      // web recorder, so on Android it did nothing and Understand stayed
      // disabled for the whole recording.)
      setError("");
      toast.show({ text: "Finishing… turning what you said into a preview." });
      void stopNativeSpeech().then((stopped) => {
        if (!stopped) { setRecording(false); setError("Recording had already stopped — tap Record again, or type it below."); }
      });
      return;
    }
    recognition.current?.stop();
    recorder.current?.stop();
    setRecording(false);
  }

  function understandClicked() {
    if (busy) return;
    if (recording) { stopRecording(); return; }
    void understand(text || liveRef.current, audio.current ?? undefined, hasAudio ? "voice" : "text");
  }

  async function apply() {
    if (!result || !actions.length) { toast.show({ text: "Nothing to add yet — tap Understand first, then check the preview." }); return; }
    setBusy(true);
    try {
      const r = await api.captureApply(result.id, actions);
      await refreshAll();
      void syncNativeNotifications();
      void syncWidgets();
      toast.show({ text: `Added ${r.applied.length} thing${r.applied.length > 1 ? "s" : ""}: ${r.applied.map((a) => a.title).join(", ")}` });
      navigate(to("/"));
    } catch (e) {
      toast.show({ text: errorText(e, "Couldn't add those — check the preview and try again.") });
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
            <textarea value={text} onChange={(e) => { setText(e.target.value); textRef.current = e.target.value; }} rows={3} className={input} style={inputStyle}
              placeholder="…or type: Remind me tomorrow 9am to call the ISP. Buy milk. Note: gate code 1234. ذكرني غدا أدفع الفاتورة"
              aria-label="What do you want to capture?" />
            <button type="button" disabled={busy} onClick={understandClicked}
              className="flex h-11 items-center justify-center gap-2 rounded-[12px] text-[15px] font-semibold disabled:opacity-50"
              style={{ background: "var(--tg-chip)", color: "var(--tg-fg)" }}>
              <Sparkles size={16} aria-hidden />{busy ? "Understanding…" : recording ? "Stop & understand" : "Understand this"}
            </button>
            {error && <p role="alert" className="m-0 text-[14px] leading-snug" style={{ color: "var(--tg-danger)" }}>{error}</p>}
            {!text.trim() && !live.trim() && !hasAudio && !recording && (
              <p className="m-0 text-[13px] leading-snug" style={hint}>Record or type first — then Understand turns it into a preview you can edit.</p>
            )}
            <p className="m-0 text-[13px] leading-snug" style={hint}>
              {status.data
                ? `Transcription: ${status.data.whisperApi ? "your Whisper server" : status.data.localCommand ? "local whisper command" : "on-device / typed (no keys needed)"}. Understanding: ${status.data.aiUnderstanding ? "your AI model, with the built-in parser as fallback" : "built-in English/Arabic parser (works with AI off)"}.`
                : "Works with no API keys: on-device speech or typing, understood by the built-in parser."}
            </p>
          </div>
        </Card>
      </Group>

      {result && (
        <div ref={previewRef}>
        <Group title={`Preview — ${result.summary} (via ${result.understoodBy})`}>
          <Card>
            {actions.map((a, i) => (
              <div key={i} className="flex flex-col gap-2 px-4 py-3.5">
                <div className="flex items-center gap-2">
                  <Select value={a.kind} onChange={(v) => patch(i, { kind: v as CaptureKind })} ariaLabel="Kind" className="text-[13.5px] font-semibold"
                    options={KINDS.map((k) => ({ value: k, label: KIND_LABEL[k] }))} />
                  <span className="text-[12.5px]" style={hint}>{Math.round(a.confidence * 100)}% sure</span>
                  <span className="flex-1" />
                  <button type="button" aria-label="Remove" onClick={() => setActions((xs) => xs.filter((_, j) => j !== i))} style={hint}><Trash2 size={16} aria-hidden /></button>
                </div>
                <input value={a.title} onChange={(e) => patch(i, { title: e.target.value })} className={input} style={inputStyle} aria-label="Title" />
                {(a.kind === "task" || a.kind === "reminder") && (
                  <div className="flex flex-wrap gap-2">
                    <DateField value={a.dueDate ?? ""} onChange={(v) => patch(i, { dueDate: v || undefined })} ariaLabel="Date" className="text-[14px]" />
                    <TimeField value={a.dueTime ?? ""} onChange={(v) => patch(i, { dueTime: v || undefined })} ariaLabel="Time" className="text-[14px]" />
                    <Select value={String(a.priority ?? 3)} onChange={(v) => patch(i, { priority: Number(v) })} ariaLabel="Priority" className="text-[14px]"
                      options={[{ value: "1", label: "Urgent" }, { value: "2", label: "High" }, { value: "3", label: "Normal" }]} />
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
        </div>
      )}
    </div>
  );
}
