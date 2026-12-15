import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { createContext } from "../src/context.js";
import { buildHttp } from "../src/http.js";
import { MAX_SYNC_FILE_BYTES } from "../src/vault-sync.js";
// The sync engine is web code (it runs in the Android app); it is pure over
// injected file stores, so it is tested here with stubbed filesystems.
import { conflictPath, planSync, runSync, type LocalVault, type RemoteVault, type SyncFileMeta } from "../../web/src/lib/vaultSync.js";

const TOKEN = "vault-sync-test-token-0123456789";
const auth = { authorization: `Bearer ${TOKEN}` };
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const b64 = (s: string) => Buffer.from(s).toString("base64");

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "omnicore-vault-sync-"));
  const vault = join(dir, "vault");
  mkdirSync(join(vault, "notes"), { recursive: true });
  mkdirSync(join(vault, ".obsidian"), { recursive: true });
  writeFileSync(join(vault, "notes", "Idea.md"), "# Idea\n");
  writeFileSync(join(vault, "assets.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
  writeFileSync(join(vault, ".obsidian", "app.json"), "{}");
  writeFileSync(join(vault, "program.exe"), "nope");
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
  return { app, vault, dir };
}

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
});

describe("vault sync endpoints", () => {
  it("lists syncable files with hash/mtime/size and hides protected or unsupported files", async () => {
    const { app, vault } = await setup();
    cleanup = () => app.close();
    writeFileSync(join(vault, "big.pdf"), Buffer.alloc(MAX_SYNC_FILE_BYTES + 1));

    expect((await app.inject({ url: "/api/vault-sync/list" })).statusCode).toBe(401);
    const res = await app.inject({ url: "/api/vault-sync/list", headers: auth });
    expect(res.statusCode).toBe(200);
    const { files, skipped } = res.json() as { files: SyncFileMeta[]; skipped: string[] };
    expect(files.map((f) => f.path)).toEqual(["assets.png", "notes/Idea.md"]);
    const idea = files.find((f) => f.path === "notes/Idea.md")!;
    expect(idea.hash).toBe(hash("# Idea\n"));
    expect(idea.size).toBe(7);
    expect(idea.mtime).toBeGreaterThan(0);
    expect(skipped).toEqual(["big.pdf"]);
  });

  it("downloads and uploads round-trip, indexes uploaded notes, and refuses stale-base overwrites", async () => {
    const { app, vault } = await setup();
    cleanup = () => app.close();

    const down = await app.inject({ url: "/api/vault-sync/file?path=notes%2FIdea.md", headers: auth });
    expect(down.statusCode).toBe(200);
    expect(Buffer.from(down.json().contentBase64, "base64").toString()).toBe("# Idea\n");
    expect((await app.inject({ url: "/api/vault-sync/file?path=missing.md", headers: auth })).statusCode).toBe(404);
    expect((await app.inject({ url: "/api/vault-sync/file?path=notes%2FIdea.md" })).statusCode).toBe(401);

    // New note from a device: lands in the vault and in the index.
    const up = await app.inject({
      method: "PUT", url: "/api/vault-sync/file", headers: auth,
      payload: { path: "from-tablet.md", contentBase64: b64("# From tablet\n- [ ] task\n"), baseHash: null },
    });
    expect(up.statusCode).toBe(200);
    expect(up.json().hash).toBe(hash("# From tablet\n- [ ] task\n"));
    const notes = (await app.inject({ url: "/api/notes", headers: auth })).json() as { path: string }[];
    expect(notes.map((n) => n.path)).toContain("from-tablet.md");

    // Indexing appended a task anchor, so the server copy moved on from the
    // uploaded bytes. The device's base is the uploaded hash, so its next sync
    // downloads the anchored version and both sides converge (no overwrite).
    const anchored = await app.inject({ url: "/api/vault-sync/file?path=from-tablet.md", headers: auth });
    const anchoredText = Buffer.from(anchored.json().contentBase64, "base64").toString();
    expect(anchoredText).toContain("^oc-");
    expect(anchored.json().hash).not.toBe(up.json().hash);
    // Uploading the current server content back is a no-op.
    const again = await app.inject({
      method: "PUT", url: "/api/vault-sync/file", headers: auth,
      payload: { path: "from-tablet.md", contentBase64: b64(anchoredText), baseHash: null },
    });
    expect(again.json().unchanged).toBe(true);

    // A device that based its edit on an old version must not overwrite.
    const stale = await app.inject({
      method: "PUT", url: "/api/vault-sync/file", headers: auth,
      payload: { path: "notes/Idea.md", contentBase64: b64("# overwritten\n"), baseHash: hash("# older\n") },
    });
    expect(stale.statusCode).toBe(409);
    expect(readFileSync(join(vault, "notes", "Idea.md"), "utf8")).toBe("# Idea\n");

    // With the current hash as base, the edit lands.
    const ok = await app.inject({
      method: "PUT", url: "/api/vault-sync/file", headers: auth,
      payload: { path: "notes/Idea.md", contentBase64: b64("# Idea v2\n"), baseHash: hash("# Idea\n") },
    });
    expect(ok.statusCode).toBe(200);
    expect(readFileSync(join(vault, "notes", "Idea.md"), "utf8")).toBe("# Idea v2\n");

    // Believed-new but actually present, and believed-present but deleted: both 409.
    const clash = await app.inject({
      method: "PUT", url: "/api/vault-sync/file", headers: auth,
      payload: { path: "notes/Idea.md", contentBase64: b64("# clash\n"), baseHash: null },
    });
    expect(clash.statusCode).toBe(409);
    const ghost = await app.inject({
      method: "PUT", url: "/api/vault-sync/file", headers: auth,
      payload: { path: "ghost.md", contentBase64: b64("# ghost\n"), baseHash: hash("# was here\n") },
    });
    expect(ghost.statusCode).toBe(409);
  });

  it("rejects escaping, hidden, unsupported and oversized paths and never follows symlinks", async () => {
    const { app, vault, dir } = await setup();
    cleanup = () => app.close();
    writeFileSync(join(dir, "outside.md"), "# outside\n");
    symlinkSync(join(dir, "outside.md"), join(vault, "linked.md"));

    const list = (await app.inject({ url: "/api/vault-sync/list", headers: auth })).json() as { files: SyncFileMeta[] };
    expect(list.files.map((f) => f.path)).not.toContain("linked.md");
    expect((await app.inject({ url: "/api/vault-sync/file?path=linked.md", headers: auth })).statusCode).toBe(400);

    for (const path of ["../outside.md", "/etc/passwd.md", ".obsidian/app.json", ".hidden.md", "a/../../b.md", "evil.exe", "notes\\Idea.md"]) {
      const res = await app.inject({
        method: "PUT", url: "/api/vault-sync/file", headers: auth,
        payload: { path, contentBase64: b64("x"), baseHash: null },
      });
      expect(res.statusCode, path).toBe(400);
    }
    const big = await app.inject({
      method: "PUT", url: "/api/vault-sync/file", headers: auth,
      payload: { path: "big.md", contentBase64: Buffer.alloc(MAX_SYNC_FILE_BYTES + 1).toString("base64"), baseHash: null },
    });
    expect(big.statusCode).toBe(413);
  });
});

// ---------------------------------------------------------- sync engine stubs
type StubFile = { data: Uint8Array; mtime: number };
class StubVault {
  files = new Map<string, StubFile>();
  constructor(entries: Record<string, [string, number]> = {}) {
    for (const [path, [text, mtime]] of Object.entries(entries)) this.set(path, text, mtime);
  }
  set(path: string, text: string, mtime: number) {
    this.files.set(path, { data: new TextEncoder().encode(text), mtime });
  }
  text(path: string): string | undefined {
    const f = this.files.get(path);
    return f ? new TextDecoder().decode(f.data) : undefined;
  }
  meta(path: string): SyncFileMeta {
    const f = this.files.get(path)!;
    return { path, hash: createHash("sha256").update(f.data).digest("hex"), mtime: f.mtime, size: f.data.length };
  }
  list() {
    return Promise.resolve({ files: [...this.files.keys()].sort().map((p) => this.meta(p)), skipped: [] as string[] });
  }
}
function stubLocal(v: StubVault): LocalVault {
  return {
    list: () => v.list(),
    read: async (path) => v.files.get(path)!.data,
    write: async (path, data) => { v.files.set(path, { data, mtime: 9_999 }); },
  };
}
function stubRemote(v: StubVault, opts: { failUpload409?: boolean } = {}): RemoteVault {
  return {
    list: () => v.list(),
    download: async (path) => ({ meta: v.meta(path), data: v.files.get(path)!.data }),
    upload: async (path, data, baseHash) => {
      const current = v.files.has(path) ? v.meta(path).hash : null;
      if (opts.failUpload409 || (current !== baseHash && current !== createHash("sha256").update(data).digest("hex"))) {
        throw Object.assign(new Error("conflict"), { status: 409 });
      }
      v.files.set(path, { data, mtime: 9_999 });
      return v.meta(path);
    },
  };
}
const NOW = () => new Date(2026, 11, 15, 20, 39, 7);

describe("vault sync engine", () => {
  it("uploads new local files, downloads new server files, adopts identical ones", async () => {
    const local = new StubVault({ "a.md": ["# A", 100], "same.md": ["# Same", 100] });
    const remote = new StubVault({ "b.md": ["# B", 100], "same.md": ["# Same", 200] });
    const { report, state } = await runSync(stubLocal(local), stubRemote(remote), { files: {} }, NOW);
    expect(report.uploaded).toEqual(["a.md"]);
    expect(report.downloaded).toEqual(["b.md"]);
    expect(report.unchanged).toBe(1);
    expect(remote.text("a.md")).toBe("# A");
    expect(local.text("b.md")).toBe("# B");
    expect(state.files).toEqual({ "a.md": hash("# A"), "b.md": hash("# B"), "same.md": hash("# Same") });
  });

  it("copies one-sided edits in both directions using the remembered base", async () => {
    const local = new StubVault({ "a.md": ["# A edited here", 300], "b.md": ["# B", 100] });
    const remote = new StubVault({ "a.md": ["# A", 100], "b.md": ["# B edited there", 300] });
    const base = { files: { "a.md": hash("# A"), "b.md": hash("# B") } };
    const { report, state } = await runSync(stubLocal(local), stubRemote(remote), base, NOW);
    expect(report.uploaded).toEqual(["a.md"]);
    expect(report.downloaded).toEqual(["b.md"]);
    expect(report.conflicts).toEqual([]);
    expect(remote.text("a.md")).toBe("# A edited here");
    expect(local.text("b.md")).toBe("# B edited there");
    expect(state.files["a.md"]).toBe(hash("# A edited here"));
  });

  it("keeps both versions when both sides diverged: newer keeps the name, other becomes a conflict copy on both sides", async () => {
    const local = new StubVault({ "notes/Idea.md": ["# device edit", 500] });
    const remote = new StubVault({ "notes/Idea.md": ["# server edit", 400] });
    const base = { files: { "notes/Idea.md": hash("# original") } };
    const { report, state } = await runSync(stubLocal(local), stubRemote(remote), base, NOW);
    const copy = "notes/Idea.conflict-20261215-203907.md";
    expect(report.conflicts).toEqual([copy]);
    expect(local.text("notes/Idea.md")).toBe("# device edit");
    expect(remote.text("notes/Idea.md")).toBe("# device edit");
    expect(local.text(copy)).toBe("# server edit");
    expect(remote.text(copy)).toBe("# server edit");
    expect(state.files["notes/Idea.md"]).toBe(hash("# device edit"));
    expect(state.files[copy]).toBe(hash("# server edit"));
  });

  it("first sync with differing files and no base also conflicts instead of overwriting (server newer wins the name)", async () => {
    const local = new StubVault({ "a.md": ["# device", 100] });
    const remote = new StubVault({ "a.md": ["# server", 900] });
    const { report } = await runSync(stubLocal(local), stubRemote(remote), { files: {} }, NOW);
    const copy = "a.conflict-20261215-203907.md";
    expect(report.conflicts).toEqual([copy]);
    expect(local.text("a.md")).toBe("# server");
    expect(local.text(copy)).toBe("# device");
    expect(remote.text(copy)).toBe("# device");
  });

  it("never auto-deletes: deletions are reported, edited survivors are copied back", async () => {
    const local = new StubVault({
      "gone-on-server.md": ["# kept", 100],
      "edited-here.md": ["# edited here", 300],
    });
    const remote = new StubVault({
      "gone-on-device.md": ["# kept there", 100],
      "edited-there.md": ["# edited there", 300],
    });
    const base = {
      files: {
        "gone-on-server.md": hash("# kept"),
        "gone-on-device.md": hash("# kept there"),
        "edited-here.md": hash("# before"),
        "edited-there.md": hash("# before"),
      },
    };
    const { report, state } = await runSync(stubLocal(local), stubRemote(remote), base, NOW);
    expect(report.missingOnServer).toEqual(["gone-on-server.md"]);
    expect(report.missingOnDevice).toEqual(["gone-on-device.md"]);
    expect(local.text("gone-on-server.md")).toBe("# kept");
    expect(remote.text("gone-on-device.md")).toBe("# kept there");
    expect(remote.text("gone-on-server.md")).toBeUndefined();
    expect(local.text("gone-on-device.md")).toBeUndefined();
    // Edited since base: the edit survives by being copied to the other side.
    expect(remote.text("edited-here.md")).toBe("# edited here");
    expect(local.text("edited-there.md")).toBe("# edited there");
    // Base retained for reported deletions, so the state stays visible.
    expect(state.files["gone-on-server.md"]).toBe(hash("# kept"));
    expect(state.files["gone-on-device.md"]).toBe(hash("# kept there"));
  });

  it("a 409 during upload overwrites nothing and keeps the base for the next sync", async () => {
    const local = new StubVault({ "a.md": ["# device edit", 300] });
    const remote = new StubVault({ "a.md": ["# server edit", 200] });
    const base = { files: { "a.md": hash("# server edit") } }; // planned as plain upload
    const { report, state } = await runSync(stubLocal(local), stubRemote(remote, { failUpload409: true }), base, NOW);
    expect(report.uploaded).toEqual([]);
    expect(report.errors).toHaveLength(1);
    expect(report.errors[0]!.message).toContain("nothing overwritten");
    expect(remote.text("a.md")).toBe("# server edit");
    expect(state.files["a.md"]).toBe(hash("# server edit"));
  });

  it("does not overwrite a local file that appeared after the listing", async () => {
    const local = new StubVault({ "a.md": ["# just created here", 500] });
    const remote = new StubVault({ "a.md": ["# server version", 100] });
    const sneaky: LocalVault = { ...stubLocal(local), list: async () => ({ files: [], skipped: [] }) };
    const { report } = await runSync(sneaky, stubRemote(remote), { files: {} }, NOW);
    expect(report.downloaded).toEqual([]);
    expect(report.errors).toHaveLength(1);
    expect(local.text("a.md")).toBe("# just created here");
  });

  it("plan and conflict naming are deterministic", () => {
    expect(conflictPath("notes/Idea.md", NOW())).toBe("notes/Idea.conflict-20261215-203907.md");
    expect(conflictPath("assets/pic.png", NOW())).toBe("assets/pic.conflict-20261215-203907.png");
    const meta = (path: string, text: string, mtime = 1): SyncFileMeta => ({ path, hash: hash(text), mtime, size: text.length });
    const actions = planSync([meta("a.md", "x")], [meta("a.md", "x"), meta("b.md", "y")], {});
    expect(actions.map((a) => a.kind)).toEqual(["adopt", "download"]);
  });
});
