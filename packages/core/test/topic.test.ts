import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  applyTaskAction,
  makeFollowUp,
  parseTopicMeta,
  projects,
  tasks,
  todayBoard,
  todayInTz,
  workDashboard,
  DEFAULT_NAG_CONFIG,
} from "../src/index.js";
import { setup } from "./helpers.js";

const TZ = "Asia/Riyadh";
const cfg = { ...DEFAULT_NAG_CONFIG, timeZone: TZ };

async function workProject(s: ReturnType<typeof setup>, name = "Site work") {
  await s.service.createProject(name);
  return name.toLowerCase().replace(/\s+/g, "-");
}

describe("topic meta", () => {
  it("partial PUT merges, clears fields, and label syncs status file-first", async () => {
    const s = setup();
    const slug = await workProject(s);
    const t = await s.service.create({ text: "Cable tray", projectSlug: slug });

    let out = await s.service.setTopicMeta(t.id, { label: "in_progress", cost: 1200.5, material: "Tray 300mm", supplier: "Acme" });
    expect(out.status).toBe("in_progress");
    expect(out.topicMeta).toMatchObject({ label: "in_progress", cost: 1200.5, material: "Tray 300mm", supplier: "Acme", dependsOnId: null });
    expect(s.read(`projects/${slug}.md`)).toContain("[/] Cable tray");

    // Partial: only cost changes, the rest (and status) stay.
    out = await s.service.setTopicMeta(t.id, { cost: 900 });
    expect(out.topicMeta).toMatchObject({ label: "in_progress", cost: 900, supplier: "Acme" });
    expect(out.status).toBe("in_progress");

    // Null clears one field only.
    out = await s.service.setTopicMeta(t.id, { supplier: null });
    expect(out.topicMeta).toMatchObject({ cost: 900, supplier: null });

    out = await s.service.setTopicMeta(t.id, { label: "waiting_material" });
    expect(out.status).toBe("blocked");
    expect(s.read(`projects/${slug}.md`)).toContain("[!] Cable tray");

    out = await s.service.setTopicMeta(t.id, { label: "not_started" });
    expect(out.status).toBe("ready");

    // Backlog stays backlog under not_started.
    await s.service.update(t.id, { status: "backlog" });
    out = await s.service.setTopicMeta(t.id, { label: "not_started", cost: 1 });
    expect(out.status).toBe("backlog");

    // Clearing the whole meta leaves status alone.
    out = await s.service.setTopicMeta(t.id, null);
    expect(out.topicMeta).toBeNull();
    expect(out.status).toBe("backlog");

    await expect(s.service.setTopicMeta(t.id, { cost: -5 })).rejects.toThrow(/Cost/);
    expect(parseTopicMeta("{junk")).toBeNull();
    expect(parseTopicMeta({ label: "nope" })).toBeNull();
  });

  it("waiting_client sets a 3-day follow-up only when none exists", async () => {
    const s = setup();
    const slug = await workProject(s);
    const a = await s.service.create({ text: "Approval", projectSlug: slug });
    const out = await s.service.setTopicMeta(a.id, { label: "waiting_client" });
    expect(out.status).toBe("blocked");
    expect(out.followUp).toMatchObject({ intervalDays: 3, date: null });

    const b = await s.service.create({ text: "Sign-off", projectSlug: slug });
    s.service.setTaskFollowUp(b.id, { intervalDays: 7 });
    const kept = await s.service.setTopicMeta(b.id, { label: "waiting_client" });
    expect(kept.followUp).toMatchObject({ intervalDays: 7 }); // never replaced
  });

  it("status done via patch/action sets label done and logs Done once per completion", async () => {
    const s = setup();
    const slug = await workProject(s);
    const t = await s.service.create({ text: "Panel install", projectSlug: slug });
    await s.service.setTopicMeta(t.id, { label: "in_progress" });

    const done = await s.service.update(t.id, { status: "done" });
    expect(done.topicMeta?.label).toBe("done");
    expect(done.completedAt).toBeTruthy();
    let updates = await s.service.listProjectUpdates(slug);
    expect(updates.filter((u) => u.text === "Done: Panel install")).toHaveLength(1);

    // Patching done again is not a new completion: no second log line.
    await s.service.update(t.id, { status: "done" });
    updates = await s.service.listProjectUpdates(slug);
    expect(updates.filter((u) => u.text === "Done: Panel install")).toHaveLength(1);

    // Reopen via action: label back to not_started; done via action logs again.
    const reopened = await applyTaskAction(s.service, t.id, "reopen");
    expect(reopened.task.topicMeta?.label).toBe("not_started");
    const redone = await applyTaskAction(s.service, t.id, "done");
    expect(redone.task.topicMeta?.label).toBe("done");
    updates = await s.service.listProjectUpdates(slug);
    expect(updates.filter((u) => u.text === "Done: Panel install")).toHaveLength(2);

    // A task with no topic meta does not log or gain one.
    const plain = await s.service.create({ text: "Plain chore", projectSlug: slug });
    const plainDone = await s.service.update(plain.id, { status: "done" });
    expect(plainDone.topicMeta).toBeNull();
    updates = await s.service.listProjectUpdates(slug);
    expect(updates.some((u) => u.text === "Done: Plain chore")).toBe(false);
  });

  it("label done completes, logs, and unblocks dependents into Today attention", async () => {
    const s = setup();
    const slug = await workProject(s);
    const first = await s.service.create({ text: "First fix", projectSlug: slug });
    const second = await s.service.create({ text: "Second fix", projectSlug: slug });
    await s.service.setTopicMeta(first.id, { label: "in_progress" });
    await s.service.setTopicMeta(second.id, { label: "blocked", dependsOnId: first.id });
    expect(s.service.get(second.id).status).toBe("blocked");

    const done = await s.service.setTopicMeta(first.id, { label: "done" });
    expect(done.status).toBe("done");
    expect(done.completedAt).toBeTruthy();

    const dep = s.service.get(second.id);
    expect(dep.topicMeta?.label).toBe("not_started");
    expect(dep.status).toBe("ready");
    expect(dep.followUp?.date).toBe(todayInTz(TZ));
    expect(dep.remarks.at(-1)).toMatchObject({ text: "Unblocked: First fix done", source: "system" });
    const board = todayBoard(s.db, cfg);
    expect(board.attention.map((c) => c.id)).toContain(second.id);
    expect(board.attention.find((c) => c.id === second.id)?.topicMeta?.label).toBe("not_started");

    const updates = await s.service.listProjectUpdates(slug);
    expect(updates.filter((u) => u.text === "Done: First fix")).toHaveLength(1);
  });

  it("dependent with an existing follow-up keeps it; waiting label is not reset", async () => {
    const s = setup();
    const slug = await workProject(s);
    const first = await s.service.create({ text: "Gate", projectSlug: slug });
    const second = await s.service.create({ text: "After gate", projectSlug: slug });
    await s.service.setTopicMeta(first.id, { label: "in_progress" });
    s.service.setTaskFollowUp(second.id, { intervalDays: 5 });
    await s.service.setTopicMeta(second.id, { label: "waiting_material", dependsOnId: first.id });

    await s.service.update(first.id, { status: "done" });
    const dep = s.service.get(second.id);
    expect(dep.topicMeta?.label).toBe("waiting_material"); // only blocked -> not_started
    expect(dep.status).toBe("blocked");
    expect(dep.followUp).toMatchObject({ intervalDays: 5, date: null }); // kept, not replaced by today
    expect(dep.remarks.at(-1)?.text).toBe("Unblocked: Gate done");
  });

  it("dependency validation: self, other project, missing, cycle", async () => {
    const s = setup();
    const slug = await workProject(s);
    await s.service.createProject("Other site");
    const a = await s.service.create({ text: "A topic", projectSlug: slug });
    const b = await s.service.create({ text: "B topic", projectSlug: slug });
    const other = await s.service.create({ text: "Elsewhere", projectSlug: "other-site" });
    const loose = await s.service.create({ text: "No project" });

    await expect(s.service.setTopicMeta(a.id, { dependsOnId: a.id })).rejects.toThrow(/itself/);
    await expect(s.service.setTopicMeta(a.id, { dependsOnId: other.id })).rejects.toThrow(/same project/);
    await expect(s.service.setTopicMeta(loose.id, { dependsOnId: a.id })).rejects.toThrow(/same project/);
    await expect(s.service.setTopicMeta(a.id, { dependsOnId: "missing-id" })).rejects.toThrow(/doesn't exist/);

    await s.service.setTopicMeta(a.id, { dependsOnId: b.id });
    await expect(s.service.setTopicMeta(b.id, { dependsOnId: a.id })).rejects.toThrow(/circle/);
    // Clearing is always allowed.
    const cleared = await s.service.setTopicMeta(a.id, { dependsOnId: null });
    expect(cleared.topicMeta?.dependsOnId).toBeNull();
  });
});

describe("project template", () => {
  it("creates missing topics as not_started, dedupes existing + in-template case-insensitively", async () => {
    const s = setup();
    const slug = await workProject(s);
    await s.service.create({ text: "Survey", projectSlug: slug });

    const r = await s.service.applyProjectTemplate(slug, ["survey", "Cable tray", "cable TRAY", "Panel", "  "]);
    expect(r.created.map((t) => t.title)).toEqual(["Cable tray", "Panel"]);
    expect(r.skipped).toEqual(["survey", "cable TRAY", ""]);
    for (const t of r.created) {
      expect(t.topicMeta?.label).toBe("not_started");
      expect(t.status).toBe("ready");
      expect(t.projectId).toBeTruthy();
    }
    expect(s.read(`projects/${slug}.md`)).toContain("Cable tray");

    const again = await s.service.applyProjectTemplate(slug, ["Panel", "Testing"]);
    expect(again.created.map((t) => t.title)).toEqual(["Testing"]);
    expect(again.skipped).toEqual(["Panel"]);

    await expect(s.service.applyProjectTemplate("nope", ["X"])).rejects.toThrow();
    await expect(s.service.applyProjectTemplate(slug, [])).rejects.toThrow(/at least one/);
  });
});

describe("work dashboard", () => {
  it("aggregates stale/waiting/overdue/follow-ups/cost/quote per work project with totals", async () => {
    const s = setup();
    const slug = await workProject(s);
    await s.service.createProject("Home stuff");
    await s.service.setProjectArea("home-stuff", "personal");
    await s.service.setProjectWorkInfo(slug, { workType: "LV install", quoteNo: "Q-123" });
    const today = todayInTz(TZ);
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);

    const waiting = await s.service.create({ text: `Client approval 📅 ${yesterday}`, projectSlug: slug });
    await s.service.setTopicMeta(waiting.id, { label: "waiting_client", cost: 100.25, supplier: "Acme" });
    const material = await s.service.create({ text: "Switchgear", projectSlug: slug });
    await s.service.setTopicMeta(material.id, { label: "waiting_material", cost: 200 });
    const finished = await s.service.create({ text: "Survey done", projectSlug: slug });
    await s.service.setTopicMeta(finished.id, { label: "done", cost: 50 });
    const personal = await s.service.create({ text: "Buy milk", projectSlug: "home-stuff" });
    await s.service.setTopicMeta(personal.id, { label: "waiting_client", cost: 999 });
    void today;

    // Backdate every activity signal 8 days: remarks, topic stamps,
    // creation, project creation. The Done project update is fresh,
    // so remove it from the note to make the project stale.
    const old = new Date(Date.now() - 8 * 86_400_000).toISOString();
    for (const t of s.db.select().from(tasks).all()) {
      const meta = parseTopicMeta(t.topicMeta);
      s.db.update(tasks).set({
        createdAt: old,
        remarks: [],
        completedAt: t.completedAt ? old : t.completedAt,
        topicMeta: meta ? { ...meta, updatedAt: old } : null,
        followUp: t.id === material.id
          ? makeFollowUp({ intervalDays: 3, lastUpdateAt: old }, new Date(old), TZ)
          : null,
      }).where(eq(tasks.id, t.id)).run();
    }
    s.db.update(projects).set({ createdAt: old }).run();
    s.write(`projects/${slug}.md`, s.read(`projects/${slug}.md`).replace(/^- \*\*.*Done: Survey done.*$/m, ""));
    await s.indexer.indexFile(`projects/${slug}.md`);

    const dash = workDashboard(s.db, cfg);
    expect(dash.projects.map((p) => p.slug)).toEqual([slug]); // personal excluded
    const p = dash.projects[0]!;
    expect(p).toMatchObject({
      workType: "LV install", quoteNo: "Q-123",
      total: 3, open: 2, done: 1, overdue: 1,
      waitingClient: 1, waitingMaterial: 1, waiting: 2, blocked: 0,
      stale: true, followupsDue: 1, costTotal: 350.25,
    });
    expect(p.labels).toMatchObject({ waiting_client: 1, waiting_material: 1, done: 1 });
    expect(Date.parse(p.lastActivity!)).toBeLessThan(Date.now() - 7 * 86_400_000);
    expect(dash.totals).toMatchObject({
      projects: 1, open: 2, done: 1, overdue: 1, waiting: 2,
      stale: 1, followupsDue: 1, costTotal: 350.25,
    });

    // A fresh remark un-stales it.
    s.service.addRemark(waiting.id, "Client replied", "web");
    const fresh = workDashboard(s.db, cfg);
    expect(fresh.projects[0]!.stale).toBe(false);
    expect(fresh.totals.stale).toBe(0);
  });
});
