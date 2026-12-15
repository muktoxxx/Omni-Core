import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { createContext } from "../src/context.js";
import { buildHttp } from "../src/http.js";
import { decodePng, InkError, MAX_PNG_BYTES } from "../src/ink.js";

const TOKEN = "ink-test-token-0123456789";

/** Smallest byte string our PNG check accepts: signature + IHDR + IEND. */
function fakePng(width = 1200, height = 1600): Buffer {
  const buf = Buffer.alloc(45);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write("IHDR", 12, "ascii");
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  buf.write("IEND", buf.length - 8, "ascii");
  return buf;
}

const doc = (strokes = 1) => ({
  version: 1,
  width: 1200,
  height: 1600,
  strokes: Array.from({ length: strokes }, (_, i) => ({
    tool: "pen",
    color: "#1c1d21",
    size: 4.5,
    points: [
      { x: 10 + i, y: 20, p: 0.25, tx: 12, ty: -4, t: 0 },
      { x: 60 + i, y: 80, p: 0.8, tx: 15, ty: -6, t: 120 },
    ],
  })),
});

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "omnicore-ink-"));
  const vault = join(dir, "vault");
  mkdirSync(vault, { recursive: true });
  writeFileSync(join(vault, "Sketch.md"), "# Sketch\n\nIdeas here.\n");
  writeFileSync(join(vault, "Other.md"), "# Other\n");
  const config = loadConfig({
    VAULT_PATH: vault,
    DATABASE_PATH: join(dir, "app.db"),
    TIMEZONE: "Asia/Riyadh",
    API_TOKEN: TOKEN,
    NAG_QUIET_HOURS: "",
    WEB_DIST: join(dir, "no-web"),
  });
  const ctx = createContext(config);
  await ctx.indexer.fullScan();
  const app = await buildHttp(ctx, { logger: false });
  const notes = (await app.inject({ url: "/api/notes", headers: { authorization: `Bearer ${TOKEN}` } })).json() as { id: string; path: string }[];
  return { app, vault, noteId: notes.find((n) => n.path === "Sketch.md")!.id, otherId: notes.find((n) => n.path === "Other.md")!.id };
}

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
});
const auth = { authorization: `Bearer ${TOKEN}` };

describe("stylus ink notes", () => {
  it("saves PNG + strokes into vault/assets/ink, embeds in the note, reopens and re-saves", async () => {
    const { app, vault, noteId, otherId } = await setup();
    cleanup = () => app.close();

    const saved = await app.inject({
      method: "POST",
      url: `/api/notes/${noteId}/ink`,
      headers: auth,
      payload: { pngBase64: fakePng().toString("base64"), doc: doc() },
    });
    expect(saved.statusCode).toBe(201);
    const { inkId, pngPath, jsonPath } = saved.json() as { inkId: string; pngPath: string; jsonPath: string };
    expect(pngPath).toBe(`assets/ink/${inkId}.png`);
    expect(existsSync(join(vault, pngPath))).toBe(true);
    expect(existsSync(join(vault, jsonPath))).toBe(true);
    const note = readFileSync(join(vault, "Sketch.md"), "utf8");
    expect(note).toContain(`![[assets/ink/${inkId}.png]]`);
    expect(note).toContain("Ideas here.");

    // Reopen: strokes come back with pressure and tilt intact.
    const reopened = await app.inject({ url: `/api/notes/${noteId}/ink/${inkId}`, headers: auth });
    expect(reopened.statusCode).toBe(200);
    expect(reopened.json().doc.strokes[0].points[1]).toMatchObject({ p: 0.8, tx: 15, ty: -6 });

    // Picture for reading mode.
    const png = await app.inject({ url: `/api/notes/${noteId}/ink/${inkId}/png`, headers: auth });
    expect(png.statusCode).toBe(200);
    expect(png.headers["content-type"]).toContain("image/png");
    expect(png.rawPayload.equals(fakePng())).toBe(true);

    // Edit + re-save the same drawing: same id, embed still appears once.
    const resaved = await app.inject({
      method: "POST",
      url: `/api/notes/${noteId}/ink`,
      headers: auth,
      payload: { inkId, pngBase64: fakePng().toString("base64"), doc: doc(2) },
    });
    expect(resaved.statusCode).toBe(201);
    const after = readFileSync(join(vault, "Sketch.md"), "utf8");
    expect(after.split(`assets/ink/${inkId}.png`).length - 1).toBe(1);
    const docAfter = await app.inject({ url: `/api/notes/${noteId}/ink/${inkId}`, headers: auth });
    expect(docAfter.json().doc.strokes).toHaveLength(2);

    // Ink is tied to the note that embeds it.
    expect((await app.inject({ url: `/api/notes/${otherId}/ink/${inkId}`, headers: auth })).statusCode).toBe(404);
  });

  it("requires auth and an existing note", async () => {
    const { app, noteId } = await setup();
    cleanup = () => app.close();
    const payload = { pngBase64: fakePng().toString("base64"), doc: doc() };
    expect((await app.inject({ method: "POST", url: `/api/notes/${noteId}/ink`, payload })).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url: "/api/notes/nope/ink", headers: auth, payload })).statusCode).toBe(404);
    expect((await app.inject({ url: `/api/notes/${noteId}/ink/ink-12345678`, headers: auth })).statusCode).toBe(404);
  });

  it("rejects non-PNG, bad strokes, and re-saving an unknown ink id", async () => {
    const { app, noteId } = await setup();
    cleanup = () => app.close();
    const post = (payload: unknown) => app.inject({ method: "POST", url: `/api/notes/${noteId}/ink`, headers: auth, payload: payload as object });

    expect((await post({ pngBase64: Buffer.from("not a png at all, honestly").toString("base64"), doc: doc() })).statusCode).toBe(400);
    const badTool = doc();
    (badTool.strokes[0] as { tool: string }).tool = "spray";
    expect((await post({ pngBase64: fakePng().toString("base64"), doc: badTool })).statusCode).toBe(400);
    const badPressure = doc();
    badPressure.strokes[0]!.points[0]!.p = 7;
    expect((await post({ pngBase64: fakePng().toString("base64"), doc: badPressure })).statusCode).toBe(400);
    expect(
      (await post({ inkId: "ink-12345678", pngBase64: fakePng().toString("base64"), doc: doc() })).statusCode,
    ).toBe(404);
  });

  it("decodePng enforces the size limit and dimensions", () => {
    expect(decodePng(fakePng().toString("base64")).length).toBe(45);
    expect(() => decodePng(fakePng(9999, 10).toString("base64"))).toThrow(InkError);
    const huge = Buffer.alloc(MAX_PNG_BYTES + 1);
    fakePng().copy(huge, 0);
    expect(() => decodePng(huge.toString("base64"))).toThrow(/at most/);
  });

  it("task ink embeds directly under the task line in its note", async () => {
    const { app, vault } = await setup();
    cleanup = () => app.close();
    const created = await app.inject({ method: "POST", url: "/api/tasks", headers: auth, payload: { text: "Draw the network" } });
    expect(created.statusCode).toBe(201);
    const task = created.json() as { id: string };
    const saved = await app.inject({ method: "POST", url: `/api/tasks/${task.id}/ink`, headers: auth, payload: { pngBase64: fakePng().toString("base64"), doc: doc() } });
    expect(saved.statusCode).toBe(201);
    const { inkId, notePath } = saved.json() as { inkId: string; notePath: string };
    const lines = readFileSync(join(vault, notePath), "utf8").split("\n");
    const taskLine = lines.findIndex((l) => l.includes("Draw the network"));
    expect(taskLine).toBeGreaterThanOrEqual(0);
    expect(lines.slice(taskLine + 1, taskLine + 4).join("\n")).toContain(`![[assets/ink/${inkId}.png]]`);
    expect((await app.inject({ method: "POST", url: "/api/tasks/nope/ink", headers: auth, payload: { pngBase64: fakePng().toString("base64"), doc: doc() } })).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: `/api/tasks/${task.id}/ink`, payload: { pngBase64: fakePng().toString("base64"), doc: doc() } })).statusCode).toBe(401);
  });
});
