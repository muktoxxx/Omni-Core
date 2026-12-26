import { describe, expect, it } from "vitest";
import { cleanCaptureAction, understandCapture } from "../src/capture/understand.js";

// Saturday 2026-12-12, 10:00 in Riyadh.
const now = new Date("2026-12-12T07:00:00Z");
const opts = { timeZone: "Asia/Riyadh", now, projects: [{ slug: "home", title: "Home" }, { slug: "network", title: "Network" }] };
const one = (text: string) => understandCapture(text, opts).actions;

describe("capture parser (no AI, no keys)", () => {
  it("understands a multi-action voice note: task + reminder + project + note", () => {
    const actions = one(
      "Tomorrow 9am call the ISP about the fiber. Remind me to pay the electricity bill next Friday. " +
      "Create a project called Garden. Note: the router password is on the sticker.",
    );
    expect(actions.map((a) => a.kind)).toEqual(["task", "reminder", "project", "note"]);
    expect(actions[0]).toMatchObject({ dueDate: "2026-12-13", dueTime: "09:00" });
    expect(actions[0]!.title.toLowerCase()).toContain("call the isp");
    expect(actions[1]).toMatchObject({ dueDate: "2026-12-18" }); // next Friday from Saturday
    expect(actions[1]!.title.toLowerCase()).toContain("pay the electricity bill");
    expect(actions[2]!.title).toBe("Garden");
    expect(actions[3]!.body).toContain("router password");
  });

  it("extracts priority, tags, recurrence and a known project", () => {
    const [a] = one("Urgent: review the switch config for project Network every week #infra");
    expect(a).toMatchObject({ kind: "task", priority: 1, recurrence: "every week", projectSlug: "network" });
    expect(a!.tags).toContain("infra");
  });

  it("spaced project tag does not leak into the title", () => {
    const spaced = { ...opts, projects: [{ slug: "harbor-view", title: "harbor view" }] };
    const [a] = understandCapture("Call supplier #project/harbor view", spaced).actions;
    expect(a).toMatchObject({ projectSlug: "harbor-view" });
    expect(a!.title.toLowerCase()).toContain("call supplier");
    expect(a!.title.toLowerCase()).not.toContain("view");
    const [b] = understandCapture('Call supplier #project/"new site office"', spaced).actions;
    expect(b).toMatchObject({ projectSlug: "new-site-office", projectName: "new site office" });
    // Voice/capture punctuation around the tag does not break it.
    const [c] = understandCapture('Call supplier #project/"new site office".', spaced).actions;
    expect(c).toMatchObject({ projectSlug: "new-site-office", projectName: "new site office" });
    expect(c!.title.toLowerCase()).toContain("call supplier");
    const [d] = understandCapture("Call supplier, #project/harbor view, tomorrow!", spaced).actions;
    expect(d).toMatchObject({ projectSlug: "harbor-view", dueDate: "2026-12-13" });
    expect(d!.title.toLowerCase()).not.toContain("view");
    const [e] = understandCapture('Remind me tomorrow to call supplier #project/"new site office"!', spaced).actions;
    expect(e).toMatchObject({ kind: "reminder", projectSlug: "new-site-office", projectName: "new site office" });
  });

  it("names a new project instead of inventing a slug", () => {
    const [a] = one("Buy paint for project Kitchen Renovation tomorrow");
    expect(a!.projectName).toBe("Kitchen Renovation");
    expect(a!.projectSlug).toBeUndefined();
    expect(a!.dueDate).toBe("2026-12-13");
  });

  it("handles relative times and month dates", () => {
    expect(one("Remind me in 2 hours to check the backup")[0]).toMatchObject({ kind: "reminder", dueDate: "2026-12-12", dueTime: "12:00" });
    expect(one("Book the dentist on 20 December at 14:30")[0]).toMatchObject({ dueDate: "2026-12-20", dueTime: "14:30" });
    expect(one("Send the report tonight")[0]).toMatchObject({ dueDate: "2026-12-12", dueTime: "20:00" });
  });

  it("understands Arabic dates, times and intents", () => {
    const actions = one("ذكرني غدا الساعة ٩ صباحا أدفع فاتورة الكهرباء. اشتري حليب اليوم");
    expect(actions[0]).toMatchObject({ kind: "reminder", dueDate: "2026-12-13", dueTime: "09:00" });
    expect(actions[1]).toMatchObject({ kind: "task", dueDate: "2026-12-12" });
    expect(one("اجتماع يوم الجمعة القادمة الساعة 3 مساء")[0]).toMatchObject({ dueDate: "2026-12-18", dueTime: "15:00" });
    expect(one("أنشئ مشروع اسمه الحديقة")[0]).toMatchObject({ kind: "project", title: "الحديقة" });
  });

  it("keeps a thought as a note and a diary line as a log — nothing is dropped", () => {
    expect(one("The new switch is much quieter than the old one")[0]!.kind).toBe("note");
    expect(one("Log: finished the rack cabling")[0]!.kind).toBe("log");
  });

  it("splits comma-joined actions and keeps the project", () => {
    const actions = one("Buy paint for project Garden tomorrow, urgent review switch config every week #infra");
    expect(actions).toHaveLength(2);
    expect(actions[0]).toMatchObject({ kind: "task", projectName: "Garden", dueDate: "2026-12-13" });
    expect(actions[1]).toMatchObject({ kind: "task", priority: 1, recurrence: "every week" });
  });

  it("gives a dateless reminder tomorrow morning rather than never", () => {
    expect(one("Remind me to water the plants")[0]).toMatchObject({ kind: "reminder", dueDate: "2026-12-13", dueTime: "09:00" });
  });
});

describe("cleanCaptureAction (untrusted preview / model output)", () => {
  it("rejects junk and impossible dates, keeps valid fields", () => {
    expect(cleanCaptureAction(null)).toBeNull();
    expect(cleanCaptureAction({ kind: "explode", title: "x" })).toBeNull();
    const a = cleanCaptureAction({
      kind: "task", title: "Pay bill", dueDate: "2026-02-31", dueTime: "99:99",
      priority: 9, tags: ["#home", "home"], recurrence: "every week; rm -rf", projectSlug: "../etc",
    })!;
    expect(a.dueDate).toBeUndefined();
    expect(a.dueTime).toBeUndefined();
    expect(a.priority).toBeUndefined();
    expect(a.tags).toEqual(["home"]);
    expect(a.recurrence).toBeUndefined();
    expect(a.projectSlug).toBeUndefined();
  });
});
