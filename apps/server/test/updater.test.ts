import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { requestUpdate, UpdateBusyError, UpdaterMissingError, updaterStatus, updateDir } from "../src/updater.js";

const dir = () => mkdtempSync(join(tmpdir(), "omni-upd-"));
const beat = (d: string, at = new Date()) => writeFileSync(join(d, "updater.json"), JSON.stringify({ at: at.toISOString() }));

describe("Settings → Update (helper hand-off)", () => {
  it("lives next to the database", () => expect(updateDir("/data/app.db")).toBe("/data/.update"));

  it("refuses without a running helper, and says how to turn it on", () => {
    const d = dir();
    expect(updaterStatus(d)).toMatchObject({ available: false, busy: false, state: "idle" });
    expect(() => requestUpdate(d, "update")).toThrow(UpdaterMissingError);
    beat(d, new Date(Date.now() - 60_000)); // stale heartbeat = helper stopped
    expect(() => requestUpdate(d, "check")).toThrow(/COMPOSE_PROFILES/);
  });

  it("queues one request at a time and reports what the helper wrote", () => {
    const d = dir();
    beat(d);
    expect(requestUpdate(d, "check")).toMatchObject({ available: true, busy: true, state: "queued", kind: "check" });
    expect(JSON.parse(readFileSync(join(d, "request.json"), "utf8")).kind).toBe("check");
    expect(() => requestUpdate(d, "update")).toThrow(UpdateBusyError);

    // the helper picks it up…
    rmSync(join(d, "request.json"));
    writeFileSync(join(d, "status.json"), JSON.stringify({ state: "running", kind: "update", startedAt: new Date().toISOString() }));
    expect(updaterStatus(d)).toMatchObject({ busy: true, state: "running", kind: "update" });
    // …and finishes; the log is shown without colour codes
    writeFileSync(join(d, "status.json"), JSON.stringify({ state: "failed", kind: "update", startedAt: "x", finishedAt: "y", code: 1, error: "xx git fetch failed" }));
    writeFileSync(join(d, "last.log"), "\x1b[1m==>\x1b[0m fetching\n\nxx git fetch failed\n");
    expect(updaterStatus(d)).toMatchObject({ busy: false, state: "failed", error: "xx git fetch failed", log: ["==> fetching", "xx git fetch failed"] });
    // a new request reports its own kind, not the previous run's
    writeFileSync(join(d, "status.json"), JSON.stringify({ state: "updated", kind: "update" }));
    expect(requestUpdate(d, "check")).toMatchObject({ state: "queued", kind: "check" });
  });

  it("a run the helper never finished doesn't block the buttons forever", () => {
    const d = dir();
    beat(d);
    writeFileSync(join(d, "status.json"), JSON.stringify({ state: "running", kind: "update", startedAt: new Date(Date.now() - 30 * 60_000).toISOString() }));
    expect(updaterStatus(d)).toMatchObject({ busy: false, state: "failed" });
  });
});

/**
 * scripts/update.sh against a real git checkout with stubbed docker/curl.
 * Regression: the checkout was already at upstream HEAD but the running
 * container was still the old build, and the script exited "already up to
 * date" without ever rebuilding — Settings → Update could never fix it.
 */
describe("update.sh when the checkout is current but the running app is not", () => {
  const ROOT = resolve(import.meta.dirname, "../../..");
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], { cwd, encoding: "utf8" }).trim();

  function harness(mode: "docker" | "image", opts: { composeMissing?: boolean; standalone?: boolean } = {}) {
    const base = mkdtempSync(join(tmpdir(), "omni-update-sh-"));
    const src = join(base, "src");
    mkdirSync(src);
    git(src, "init", "-q", "-b", "main");
    writeFileSync(join(src, "README.md"), "hi\n");
    git(src, "add", ".");
    git(src, "commit", "-q", "-m", "one");
    const checkout = join(base, "checkout");
    git(base, "clone", "-q", src, checkout);
    const head = git(checkout, "rev-parse", "HEAD");

    const bin = join(base, "bin");
    mkdirSync(bin);
    const files = {
      log: join(base, "stub.log"),
      healthSha: join(base, "health-sha"),
      afterSha: join(base, "after-sha"),
      containerImage: join(base, "container-image"),
    };
    writeFileSync(files.log, "");
    writeFileSync(files.afterSha, head.slice(0, 12));
    writeFileSync(files.containerImage, "sha256:oldimage");
    const stub = (name: string, body: string) => {
      writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}\n`);
      chmodSync(join(bin, name), 0o755);
    };
    stub("curl", `
sha="$(cat "$STUB_HEALTH_SHA" 2>/dev/null || true)"
[[ "$sha" == down ]] && exit 7
printf '{"ok":true,"version":"0.8.0","sha":"%s"}\\n' "$sha"`);
    stub("docker", `
echo "docker $*" >> "$STUB_LOG"
if [[ -n "\${STUB_COMPOSE_MISSING:-}" && "$1" == compose ]]; then echo "Usage:  docker [OPTIONS] COMMAND"; echo "Run 'docker --help' for more information."; exit 1; fi
if [[ "$1" == exec ]]; then echo "/data/backups/app-test.db"; exit 0; fi
if [[ "$1" == inspect && "$*" == *State.Running* ]]; then echo true; exit 0; fi
if [[ "$1" == inspect && "$*" == *Config.Image* ]]; then echo "omnicore-workspace:local"; exit 0; fi
if [[ "$1 $2" == "image inspect" ]]; then echo "sha256:currentimage"; exit 0; fi
if [[ "$1" == inspect ]]; then cat "$STUB_CONTAINER_IMAGE"; exit 0; fi
if [[ "$1 $2" == "compose ps" ]]; then echo container123; exit 0; fi
if [[ "$1 $2" == "compose exec" ]]; then echo "/data/backups/app-test.db"; exit 0; fi
if [[ "$1 $2" == "compose up" ]]; then
  cat "$STUB_AFTER_SHA" > "$STUB_HEALTH_SHA"
  echo "sha256:currentimage" > "$STUB_CONTAINER_IMAGE"
  exit 0
fi
exit 0`);

    if (opts.standalone) stub("docker-compose", `
echo "docker-compose $*" >> "$STUB_LOG"
if [[ "$1" == version ]]; then echo "docker-compose version 2.0.0"; exit 0; fi
if [[ "$1" == ps ]]; then echo container123; exit 0; fi
if [[ "$1" == up ]]; then cat "$STUB_AFTER_SHA" > "$STUB_HEALTH_SHA"; echo "sha256:currentimage" > "$STUB_CONTAINER_IMAGE"; exit 0; fi
exit 0`);
    else stub("docker-compose", `echo "docker-compose $*" >> "$STUB_LOG"; exit 127`);

    const run = (...args: string[]) => {
      const r = spawnSync("bash", [join(ROOT, "scripts/update.sh"), ...args], {
        cwd: checkout,
        encoding: "utf8",
        timeout: 30_000,
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          OMNICORE_DIR: checkout,
          OMNICORE_MODE: mode,
          OMNICORE_IMAGE: mode === "image" ? "ghcr.io/example/omnicore:edge" : "",
          OMNICORE_URL: "http://127.0.0.1:9",
          OMNICORE_HEALTH_TIMEOUT: "10",
          STUB_LOG: files.log,
          STUB_HEALTH_SHA: files.healthSha,
          STUB_AFTER_SHA: files.afterSha,
          STUB_CONTAINER_IMAGE: files.containerImage,
          STUB_COMPOSE_MISSING: opts.composeMissing ? "1" : "",
        },
      });
      return { status: r.status, out: `${r.stdout}\n${r.stderr}`.replace(/\x1b\[[0-9;]*m/g, "") };
    };
    return {
      base, checkout, head, run,
      setHealth: (sha: string) => writeFileSync(files.healthSha, sha),
      setContainerImage: (id: string) => writeFileSync(files.containerImage, id),
      log: () => readFileSync(files.log, "utf8"),
      clearLog: () => writeFileSync(files.log, ""),
    };
  }

  it("git mode: stale running sha → --check says rebuild available, update backs up then rebuilds", () => {
    const h = harness("docker");
    // a previous real update's rollback pointer must survive a rebuild
    mkdirSync(join(h.checkout, "data/.update"), { recursive: true });
    writeFileSync(join(h.checkout, "data/.update/prev-commit"), "previousprev\n");
    h.setHealth("111111111111");

    const check = h.run("--check");
    expect(check.status, check.out).toBe(10);
    expect(check.out).toMatch(/rebuild/i);
    expect(h.log()).not.toMatch(/compose (build|up)/);

    const upd = h.run("--yes");
    expect(upd.status, upd.out).toBe(0);
    expect(upd.out).not.toMatch(/already up to date/);
    expect(upd.out).toMatch(/rebuilt: running 0\.8\.0 /);
    const log = h.log();
    expect(log.indexOf("docker exec omnicore_app")).toBeGreaterThanOrEqual(0); // DB backup, no compose needed…
    expect(log.indexOf("docker exec omnicore_app")).toBeLessThan(log.indexOf("compose build")); // …before rebuild
    expect(log).toMatch(/compose up/);
    expect(readFileSync(join(h.checkout, "data/.update/prev-commit"), "utf8")).toBe("previousprev\n");
  }, 30_000);

  it("git mode: running sha matches HEAD → already up to date, nothing rebuilt", () => {
    const h = harness("docker");
    h.setHealth(h.head.slice(0, 12));
    expect(h.run("--check")).toMatchObject({ status: 0 });
    const upd = h.run("--yes");
    expect(upd.status, upd.out).toBe(0);
    expect(upd.out).toMatch(/already up to date/);
    expect(h.log()).not.toMatch(/compose (build|up)/); expect(h.log()).not.toMatch(/docker exec/);
  }, 30_000);

  it("git mode: app not answering or reporting no sha → rebuilds the current checkout", () => {
    const h = harness("docker");
    h.setHealth("down");
    const down = h.run("--yes");
    expect(down.status, down.out).toBe(0);
    expect(down.out).toMatch(/isn't answering/);
    expect(h.log()).toMatch(/compose up/);
    expect(h.log()).toMatch(/docker exec omnicore_app/); // container is running: snapshot before rebuild even though health is down, as before

    h.clearLog();
    h.setHealth(""); // healthy but no sha (e.g. built without GIT_SHA)
    const noSha = h.run("--yes");
    expect(noSha.status, noSha.out).toBe(0);
    expect(h.log().indexOf("docker exec omnicore_app")).toBeLessThan(h.log().indexOf("compose build"));
  }, 30_000);

  it("image mode: pulled image current but container still on the old image → rebuilds; matching container → up to date", () => {
    const h = harness("image");
    h.setHealth("111111111111"); // container image stubbed as sha256:oldimage
    const check = h.run("--check");
    expect(check.status, check.out).toBe(10);
    expect(check.out).toMatch(/rebuild/i);

    const upd = h.run("--yes");
    expect(upd.status, upd.out).toBe(0);
    expect(upd.out).not.toMatch(/already up to date/);
    const log = h.log();
    expect(log.indexOf("docker exec omnicore_app")).toBeLessThan(log.indexOf("compose up")); // backup first
    expect(log).toMatch(/compose up .*--force-recreate/);

    h.clearLog();
    const again = h.run("--check"); // stub now reports current image + current sha
    expect(again.status, again.out).toBe(0);
    expect(again.out).toMatch(/already up to date/);
    expect(h.log()).not.toMatch(/compose up/);
  }, 30_000);

  it("compose plugin missing but standalone docker-compose present → updates via standalone, backup via docker exec, no help dump", () => {
    const h = harness("docker", { composeMissing: true, standalone: true });
    h.setHealth("111111111111");
    const upd = h.run("--yes");
    expect(upd.status, upd.out).toBe(0);
    expect(upd.out).not.toMatch(/Usage:  docker/);
    const log = h.log();
    expect(log.indexOf("docker exec omnicore_app")).toBeGreaterThanOrEqual(0);
    expect(log.indexOf("docker exec omnicore_app")).toBeLessThan(log.indexOf("docker-compose build"));
    expect(log).toMatch(/docker-compose up/);
  }, 30_000);

  it("compose plugin and standalone both missing → clear actionable error, no docker help dump, nothing touched", () => {
    const h = harness("docker", { composeMissing: true });
    h.setHealth("111111111111");
    const upd = h.run("--yes");
    expect(upd.status, upd.out).toBe(1);
    expect(upd.out).toMatch(/docker compose.*(not available|missing)/i);
    expect(upd.out).toMatch(/--profile updater build/); // one-time helper rebuild instruction
    expect(upd.out).not.toMatch(/Usage:  docker/);
    expect(h.log()).not.toMatch(/docker exec|compose (build|up)/);
    // --check still answers in git mode instead of dying on compose
    const check = h.run("--check");
    expect(check.status, check.out).toBe(10);
    expect(check.out).not.toMatch(/Usage:  docker/);
  }, 30_000);
});
