import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { createContext } from "../src/context.js";
import { buildHttp } from "../src/http.js";
import { crc32, visitTable, visitsPdf, visitsXlsx } from "../src/visit-export.js";

const TOKEN = "test-token-0123456789";
const H = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "omnicore-visits-"));
  const config = loadConfig({ VAULT_PATH: join(dir, "vault"), DATABASE_PATH: join(dir, "app.db"), API_TOKEN: TOKEN, AI_PROVIDER: "none", TIMEZONE: "Asia/Riyadh" });
  mkdirSync(join(dir, "vault"), { recursive: true });
  const ctx = createContext(config);
  await ctx.indexer.fullScan();
  return buildHttp(ctx, { logger: false });
}

const sample = [{
  id: "visit-abc123", date: "2026-12-16", site: "Riyadh <DC> & Co", who: "Sabbir",
  purpose: "UPS", comments: "Battery swelling", followUp: "Order batteries",
  followUpDue: "2026-12-20", followUpTaskAnchor: "oc-x", followUpOpen: true,
  attachments: ["assets/visits/photo.jpg"],
}];

describe("visit export generators", () => {
  it("boss table hides internal fields, internal adds status/attachments", () => {
    expect(visitTable("P", sample, "boss").headers).not.toContain("Attachments");
    const internal = visitTable("P", sample, "internal");
    expect(internal.headers).toContain("Follow-up status");
    expect(internal.rows[0]).toContain("Open");
  });

  it("xlsx is a valid stored zip with escaped sheet XML", () => {
    const buf = visitsXlsx("AJ Sites", sample, "boss");
    expect(buf.subarray(0, 2).toString()).toBe("PK");
    const text = buf.toString("utf8");
    expect(text).toContain("xl/worksheets/sheet1.xml");
    expect(text).toContain("Riyadh &lt;DC&gt; &amp; Co");
    expect(text).toContain("Visit reports");
    expect(crc32(Buffer.from("123456789"))).toBe(0xcbf43926);
  });

  it("pdf is a well-formed multi-object document", () => {
    const buf = visitsPdf("AJ Sites", sample, "internal");
    const text = buf.toString("latin1");
    expect(text.startsWith("%PDF-1.4")).toBe(true);
    expect(text).toContain("Riyadh <DC> & Co");
    expect(text).toContain("%%EOF");
    expect(text).toContain("/Type /Catalog");
  });
});

describe("visit report API", () => {
  it("CRUD, attachment guard, export downloads, auth", async () => {
    const app = await setup();
    // No auth → 401
    expect((await app.inject({ method: "GET", url: "/api/projects/x/visits" })).statusCode).toBe(401);

    const proj = await app.inject({ method: "POST", url: "/api/projects", headers: H, payload: { name: "AJ Sites" } });
    const slug = proj.json().slug as string;

    const created = await app.inject({
      method: "POST", url: `/api/projects/${slug}/visits`, headers: H,
      payload: { date: "2026-12-16", site: "Riyadh DC", who: "Sabbir", purpose: "UPS inspection", comments: "Battery swelling", followUp: "Order batteries", followUpDue: "2026-12-20" },
    });
    expect(created.statusCode).toBe(201);
    const visit = created.json();
    expect(visit.followUpOpen).toBe(true);

    const list = await app.inject({ method: "GET", url: `/api/projects/${slug}/visits`, headers: H });
    expect(list.json().summary).toMatchObject({ total: 1, openFollowUps: 1 });

    // Bad input is a human 400, not 500.
    const bad = await app.inject({ method: "POST", url: `/api/projects/${slug}/visits`, headers: H, payload: { site: "X", date: "2026-02-30" } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().message).toMatch(/date/i);

    // Attachment: ok type stored + embedded; exe rejected; unknown visit 404 before write.
    const photo = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]).toString("base64");
    const att = await app.inject({
      method: "POST", url: `/api/projects/${slug}/visits/${visit.id}/attachments`, headers: H,
      payload: { filename: "site photo.jpg", contentBase64: photo },
    });
    expect(att.statusCode).toBe(201);
    expect(att.json().attachments[0]).toMatch(/^assets\/visits\/visit-.*-site-photo\.jpg$/);
    const exe = await app.inject({
      method: "POST", url: `/api/projects/${slug}/visits/${visit.id}/attachments`, headers: H,
      payload: { filename: "evil.exe", contentBase64: photo },
    });
    expect(exe.statusCode).toBe(400);
    const ghost = await app.inject({
      method: "POST", url: `/api/projects/${slug}/visits/visit-nope/attachments`, headers: H,
      payload: { filename: "a.jpg", contentBase64: photo },
    });
    expect(ghost.statusCode).toBe(404);

    // Download only the attached path; traversal / other paths 404.
    const path = att.json().attachments[0] as string;
    const dl = await app.inject({ method: "GET", url: `/api/projects/${slug}/visits/${visit.id}/attachment?path=${encodeURIComponent(path)}`, headers: H });
    expect(dl.statusCode).toBe(200);
    expect(dl.rawPayload.length).toBe(7);
    const trav = await app.inject({ method: "GET", url: `/api/projects/${slug}/visits/${visit.id}/attachment?path=${encodeURIComponent("../../app.db")}`, headers: H });
    expect(trav.statusCode).toBe(404);

    // Exports: xlsx + pdf, boss + internal, right content types.
    for (const [format, type] of [["xlsx", "spreadsheetml"], ["pdf", "application/pdf"]] as const) {
      for (const audience of ["boss", "internal"]) {
        const r = await app.inject({ method: "GET", url: `/api/projects/${slug}/visits/export?format=${format}&audience=${audience}`, headers: H });
        expect(r.statusCode).toBe(200);
        expect(r.headers["content-type"]).toContain(type);
        expect(r.headers["content-disposition"]).toContain(`visit-reports-${audience}`);
        expect(r.rawPayload.length).toBeGreaterThan(200);
      }
    }
    expect((await app.inject({ method: "GET", url: "/api/projects/nope/visits/export", headers: H })).statusCode).toBe(404);

    const del = await app.inject({ method: "DELETE", url: `/api/projects/${slug}/visits/${visit.id}`, headers: H });
    expect(del.statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: `/api/projects/${slug}/visits`, headers: H })).json().summary.total).toBe(0);
    await app.close();
  });
});
