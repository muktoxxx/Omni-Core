import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { parseIdeas, parseNote, parsePeople } from "@omnicore/core";

// Minimal localStorage stub so the web standalone engine runs under Node.
// @ts-expect-error test global
globalThis.localStorage = {
  _m: new Map<string, string>(),
  getItem(k: string) { return this._m.get(k) ?? null; },
  setItem(k: string, v: string) { this._m.set(k, v); },
  removeItem(k: string) { this._m.delete(k); },
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let engine: any;
beforeAll(async () => {
  // @ts-expect-error web module
  engine = await import("../../web/src/lib/local/engine.ts");
});
beforeEach(() => { (globalThis as any).localStorage._m.clear(); engine.reloadState(); });

const proj = (slug: string) => engine.snapshot().projects.find((p: any) => p.slug === slug);
const task = (anchor: string) => engine.snapshot().tasks.find((t: any) => t.anchor === anchor);
const exported = (slug: string) => engine.vaultFiles().find((f: any) => f.path === `projects/${slug}.md`)?.content ?? "";

const SERVER_NOTE = `---
project: "Harbor View"
title: "Harbor View"
created: 2026-12-01
area: work
work_type: "CCTV · Network"
quote_no: "AJ-300"
custom_key: keep-me
tags: [project]
---

# Harbor View

Gate code is in the site office logbook.
Second freeform line.

## Tasks
- [ ] Open task !p2 📅 2026-12-30 09:30 #site ^oc-open0001
- [/] Doing task ^oc-doing001
  - [!] Blocked subtask ^oc-block001
- [-] Cancelled task ^oc-cancel01
- [x] Done task ✅ 2026-12-20 ^oc-done0001
- [ ] Ask about riser access #inquiry ^oc-inquiry1
- [ ] Weekly check 🔁 every week 📅 2026-12-31 ^oc-recur001

## Location
- [Harbor gate](https://maps.example/harbor)

## People
- **Ali** (Technician) · 📞 +966500000001 ^person-ali00001
- **Sara** · 📞 +966500000002

## Ideas
- 📌 [CCTV] Add a camera over the gate ➕ 2026-12-16 ^idea-gate0001
- Plain idea typed in Obsidian

## Visit reports
### 2026-12-16 — Harbor DC ^visit-harbor01
- Who: Ali
- Purpose: UPS inspection
- Comments: Battery swelling ↩ second line
- Follow-up: Order batteries (due 2026-12-20)
- Follow-up task: ^oc-open0001
- Attachments: ![[assets/visits/visit-harbor01-photo.jpg]] [[assets/visits/report.pdf]]

## Site notes
Freeform section that must survive verbatim.
- a plain bullet, not a task
`;

describe("standalone vault round-trip (audit P0-1/P0-2)", () => {
  it("imports every status, inquiry kind, subtask parent, phone, H1/fm title, ideas, visits, freeform", () => {
    const r = engine.importVaultFiles([{ path: "projects/harbor-view.md", content: SERVER_NOTE }]);
    expect(r.tasks).toBe(7);
    expect(proj("harbor-view")).toMatchObject({ title: "Harbor View", area: "work", workType: "CCTV · Network", quoteNo: "AJ-300" });
    expect(task("oc-open0001")).toMatchObject({ status: "ready", priority: 2, dueDate: "2026-12-30", dueTime: "09:30", tags: ["site"], projectSlug: "harbor-view" });
    expect(task("oc-doing001").status).toBe("in_progress");
    expect(task("oc-block001")).toMatchObject({ status: "blocked", parentTaskId: task("oc-doing001").id });
    expect(task("oc-cancel01").status).toBe("cancelled");
    expect(task("oc-done0001")).toMatchObject({ status: "done", progress: 100 });
    expect(task("oc-done0001").completedAt).toContain("2026-12-20");
    expect(task("oc-inquiry1")).toMatchObject({ kind: "inquiry", status: "ready" });
    expect(task("oc-recur001")).toMatchObject({ recurrence: "every week", dueDate: "2026-12-31" });
    const people = proj("harbor-view").people;
    expect(people.find((p: any) => p.name === "Ali")).toMatchObject({ id: "person-ali00001", role: "Technician", phone: "+966500000001" });
    expect(people.find((p: any) => p.name === "Sara")?.phone).toBe("+966500000002");
    expect(proj("harbor-view").location).toMatchObject({ label: "Harbor gate", url: "https://maps.example/harbor" });
    expect(proj("harbor-view").ideas).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "idea-gate0001", text: "Add a camera over the gate", topic: "CCTV", pinned: true, created: "2026-12-16" }),
      expect.objectContaining({ text: "Plain idea typed in Obsidian" }),
    ]));
    expect(proj("harbor-view").visits).toEqual([expect.objectContaining({
      id: "visit-harbor01", date: "2026-12-16", site: "Harbor DC", who: "Ali", purpose: "UPS inspection",
      comments: "Battery swelling\nsecond line", followUp: "Order batteries", followUpDue: "2026-12-20",
      followUpTaskAnchor: "oc-open0001",
      attachments: ["assets/visits/visit-harbor01-photo.jpg", "assets/visits/report.pdf"],
    })]);
  });

  it("H1 is the title when there is no frontmatter (not the slug)", () => {
    engine.importVaultFiles([{ path: "projects/harbor-view.md", content: "# Harbor View\n\n- [/] Doing ^oc-h1doing1\n" }]);
    expect(proj("harbor-view").title).toBe("Harbor View");
    expect(task("oc-h1doing1").status).toBe("in_progress");
  });

  it("export re-encodes everything and a fresh re-import loses nothing (twice)", () => {
    engine.importVaultFiles([{ path: "projects/harbor-view.md", content: SERVER_NOTE }]);
    // Anchorless people/ideas get stable ids: re-import must not duplicate.
    engine.importVaultFiles([{ path: "projects/harbor-view.md", content: SERVER_NOTE }]);
    expect(proj("harbor-view").people).toHaveLength(2);
    expect(proj("harbor-view").ideas).toHaveLength(2);
    expect(proj("harbor-view").visits).toHaveLength(1);
    expect(engine.snapshot().tasks).toHaveLength(7);

    for (let round = 0; round < 2; round++) {
      const out = exported("harbor-view");
      for (const s of ["- [ ] Open task", "- [/] Doing task", "  - [!] Blocked subtask", "- [-] Cancelled task",
        "- [x] Done task", "#inquiry", "📞 +966500000001", "📞 +966500000002", "Gate code is in the site office logbook.",
        "## Site notes", "Freeform section that must survive verbatim.", "custom_key: keep-me", "created: 2026-12-01",
        "area: work", 'work_type: "CCTV · Network"', 'quote_no: "AJ-300"', "^idea-gate0001", "➕ 2026-12-16",
        "### 2026-12-16 — Harbor DC ^visit-harbor01", "- Who: Ali", "- Purpose: UPS inspection",
        "Battery swelling ↩ second line", "- Follow-up: Order batteries (due 2026-12-20)",
        "![[assets/visits/visit-harbor01-photo.jpg]]"])
        expect(out, `round ${round} missing: ${s}`).toContain(s);
      // Fresh device: import only the exported file.
      (globalThis as any).localStorage._m.clear(); engine.reloadState();
      engine.importVaultFiles([{ path: "projects/harbor-view.md", content: out }]);
      expect(engine.snapshot().tasks).toHaveLength(7);
      expect(task("oc-block001")).toMatchObject({ status: "blocked", parentTaskId: task("oc-doing001").id });
      expect(task("oc-inquiry1").kind).toBe("inquiry");
      expect(proj("harbor-view").people.find((p: any) => p.name === "Ali")?.phone).toBe("+966500000001");
      expect(proj("harbor-view").visits[0]).toMatchObject({ id: "visit-harbor01", who: "Ali", comments: "Battery swelling\nsecond line" });
      expect(proj("harbor-view").ideas.find((i: any) => i.id === "idea-gate0001")).toMatchObject({ pinned: true, topic: "CCTV" });
    }
  });

  it("task extras survive export -> fresh import: progress/pinned/snooze/remarks/answer/person-link/backlog/rollover", () => {
    engine.importVaultFiles([{ path: "projects/harbor-view.md", content: SERVER_NOTE }]);
    const snap = engine.snapshot();
    const doing = snap.tasks.find((t: any) => t.anchor === "oc-doing001");
    Object.assign(doing, { progress: 50, pinned: true, snoozedUntil: "2026-12-29T08:00:00.000Z", rolloverCount: 3,
      remarks: [{ at: "2026-12-28T10:00:00.000Z", text: "Waiting on riser key --> gate", source: "user" }] });
    const inq = snap.tasks.find((t: any) => t.anchor === "oc-inquiry1");
    Object.assign(inq, { inquiryPersonId: "person-ali00001", inquiryAnswer: "Access via B2 riser", inquiryAnsweredAt: "2026-12-28T11:00:00.000Z" });
    const open = snap.tasks.find((t: any) => t.anchor === "oc-open0001");
    open.status = "backlog";
    engine.replaceState(snap);

    const out = exported("harbor-view");
    (globalThis as any).localStorage._m.clear(); engine.reloadState();
    engine.importVaultFiles([{ path: "projects/harbor-view.md", content: out }]);
    expect(task("oc-doing001")).toMatchObject({ status: "in_progress", progress: 50, pinned: true,
      snoozedUntil: "2026-12-29T08:00:00.000Z", rolloverCount: 3,
      remarks: [{ at: "2026-12-28T10:00:00.000Z", text: "Waiting on riser key --> gate", source: "user" }] });
    expect(task("oc-inquiry1")).toMatchObject({ kind: "inquiry", inquiryPersonId: "person-ali00001",
      inquiryAnswer: "Access via B2 riser", inquiryAnsweredAt: "2026-12-28T11:00:00.000Z" });
    expect(task("oc-open0001").status).toBe("backlog");
    expect(task("oc-block001").parentTaskId).toBe(task("oc-doing001").id);
  });

  it("re-import updates an existing task's status/title/due instead of dropping non-open lines", () => {
    engine.importVaultFiles([{ path: "projects/harbor-view.md", content: SERVER_NOTE }]);
    const changed = SERVER_NOTE
      .replace("- [/] Doing task ^oc-doing001", "- [!] Doing task renamed 📅 2027-01-05 ^oc-doing001")
      .replace("- [ ] Open task !p2 📅 2026-12-30 09:30 #site ^oc-open0001", "- [x] Open task ✅ 2026-12-29 ^oc-open0001");
    const r = engine.importVaultFiles([{ path: "projects/harbor-view.md", content: changed }]);
    expect(r.tasks).toBe(0);
    expect(task("oc-doing001")).toMatchObject({ status: "blocked", title: "Doing task renamed", dueDate: "2027-01-05" });
    expect(task("oc-open0001")).toMatchObject({ status: "done", dueDate: null });
    expect(engine.snapshot().tasks).toHaveLength(7);
  });

  it("the export indexes identically through the server parser (no sidecar pollution)", () => {
    engine.importVaultFiles([{ path: "projects/harbor-view.md", content: SERVER_NOTE }]);
    const out = exported("harbor-view");
    const parsed = parseNote("projects/harbor-view.md", out);
    expect(parsed.frontmatter).toMatchObject({ project: "Harbor View", area: "work", work_type: "CCTV · Network", quote_no: "AJ-300" });
    expect(parsed.tasks.map((t) => [t.anchor, t.status])).toEqual(expect.arrayContaining([
      ["oc-open0001", "ready"], ["oc-doing001", "in_progress"], ["oc-block001", "blocked"],
      ["oc-cancel01", "cancelled"], ["oc-done0001", "done"], ["oc-inquiry1", "ready"],
    ]));
    const blocked = parsed.tasks.find((t) => t.anchor === "oc-block001")!;
    expect(parsed.tasks[blocked.parentOrdinal!]?.anchor).toBe("oc-doing001");
    expect(parsed.tasks.find((t) => t.anchor === "oc-inquiry1")?.tags).toContain("inquiry");
    for (const t of parsed.tasks) expect(t.title).not.toContain("omnicore");
    expect(parsePeople(out).find((p) => p.name === "Ali")?.phone).toBe("+966500000001");
    expect(parseIdeas(out).find((i) => i.id === "idea-gate0001")).toMatchObject({ pinned: true, topic: "CCTV", created: "2026-12-16" });
  });

  it("inbox tasks keep status/extras and freeform inbox text round-trips without a duplicate note", () => {
    engine.importVaultFiles([{ path: "inbox.md", content: "# Inbox\n\nLoose thought line.\n\n- [/] Inbox doing ^oc-inbox001\n- [ ] Inbox inquiry #inquiry ^oc-inbox002\n" }]);
    expect(task("oc-inbox001")).toMatchObject({ status: "in_progress", projectId: null });
    expect(task("oc-inbox002").kind).toBe("inquiry");
    const files = engine.vaultFiles().filter((f: any) => f.path === "inbox.md");
    expect(files).toHaveLength(1);
    expect(files[0].content).toContain("- [/] Inbox doing");
    expect(files[0].content).toContain("Loose thought line.");
    (globalThis as any).localStorage._m.clear(); engine.reloadState();
    engine.importVaultFiles(files);
    expect(task("oc-inbox001").status).toBe("in_progress");
    expect(engine.vaultFiles().filter((f: any) => f.path === "inbox.md")).toHaveLength(1);
  });

  it("orphan, self-parent and cyclic subtask parents survive export -> fresh import", () => {
    engine.importVaultFiles([{ path: "projects/harbor-view.md", content: SERVER_NOTE }]);
    const snap = engine.snapshot();
    const open = snap.tasks.find((t: any) => t.anchor === "oc-open0001");
    const doing = snap.tasks.find((t: any) => t.anchor === "oc-doing001");
    const blocked = snap.tasks.find((t: any) => t.anchor === "oc-block001");
    const cancelled = snap.tasks.find((t: any) => t.anchor === "oc-cancel01");
    open.parentTaskId = "task-that-does-not-exist"; // orphan
    doing.parentTaskId = blocked.id; // cycle doing <-> blocked
    blocked.parentTaskId = doing.id;
    cancelled.parentTaskId = cancelled.id; // self-parent
    engine.replaceState(snap);
    const out = exported("harbor-view");
    (globalThis as any).localStorage._m.clear(); engine.reloadState();
    engine.importVaultFiles([{ path: "projects/harbor-view.md", content: out }]);
    expect(engine.snapshot().tasks).toHaveLength(7);
    expect(task("oc-open0001").parentTaskId).toBeNull(); // orphan re-rooted, not dropped
    expect(task("oc-cancel01").parentTaskId).toBeNull(); // self-parent dropped, task kept
    // Cycle recreated exactly (one indented under the other + sidecar parent).
    expect(task("oc-doing001").parentTaskId).toBe(task("oc-block001").id);
    expect(task("oc-block001").parentTaskId).toBe(task("oc-doing001").id);
  });

  it("unknown sidecar version is ignored (line fields still import); export is byte-stable across rounds", () => {
    const future = SERVER_NOTE + '\n<!-- omnicore:task-data {"v":2,"tasks":{"oc-open0001":{"status":"backlog","progress":99}}} -->\n';
    engine.importVaultFiles([{ path: "projects/harbor-view.md", content: future }]);
    expect(task("oc-open0001")).toMatchObject({ status: "ready", progress: 0 });
    const out1 = exported("harbor-view");
    (globalThis as any).localStorage._m.clear(); engine.reloadState();
    engine.importVaultFiles([{ path: "projects/harbor-view.md", content: out1 }]);
    const out2 = exported("harbor-view");
    expect(out2).toBe(out1); // no duplication growth of unknown sections/frontmatter/sidecar
    expect(out2.match(/custom_key: keep-me/g)).toHaveLength(1);
    expect(out2.match(/## Site notes/g)).toHaveLength(1);
  });
});
