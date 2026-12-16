# Standalone mode (local-first)

OmniCore can run entirely on the phone/tablet with no server. Tap
**Use standalone on this device** on the sign-in screen, or turn it on in
Settings → Standalone.

## What works offline
Tasks (parse, projects, ideas, visits, plans/booked starts, later/snooze),
notes (Markdown, backlinks, graph, ink), habits incl. prayer times/qada,
reminders via Android local notifications, focus/shield balance, health
sync storage, capture with the built-in parser, plan import, calendar and
snapshot export. Everything is stored on the device; notes/projects also
render to Obsidian-compatible Markdown.

## Sync (both optional, both can be on)
- **Omni server**: Settings → Standalone → Import from server (one-time
  migration of the whole vault), then Sync with server now (two-way
  Markdown via vault-sync). Diverged files keep a visible conflict copy.
  The server remains the Telegram-control surface when deployed.
- **Google Drive**: one snapshot in Drive's private app folder, merged on
  each sync (newest wins per item, conflicts reported). Needs your Google
  OAuth web client ID.
- **Snapshot file**: export/import JSON manually (e.g. via Drive share).

## AI (optional)
Settings → Standalone → AI: any Ollama-compatible endpoint (Ollama,
LM Studio, llama.cpp server — all speak `/v1/chat/completions`). Used for
ask/breakdown/digest/capture understanding, always with confirmation.
Quick-add parsing needs no AI.

On-device model (planned, not in 0.9.0): native llama.cpp Capacitor plugin
with a downloadable Qwen2.5-1.5B-Instruct Q4_K_M GGUF (~1.1 GB, Apache-2.0;
0.5B ~0.45 GB low-storage option), CPU-first, 2–4K context. Expect roughly
8–18 tok/s on a Galaxy S23 FE (estimate, not yet measured on device),
noticeable heat/battery on long generations — a fallback for short tasks,
not a server-model replacement. Llama 3.2 models carry a custom licence;
Qwen is the default for that reason.

## Honest limits in 0.9.0
- Storage backing is the WebView's local storage (one JSON document);
  a native SQLite/filesystem store is a later phase. Export snapshots.
- Drive sync needs the OAuth web client ID and a Google sign-in popup;
  on some Android WebViews the popup may need the browser.
- Visit-report export in standalone is CSV (server mode keeps Excel/PDF).
- Telegram, web push and server backup stay server features.
