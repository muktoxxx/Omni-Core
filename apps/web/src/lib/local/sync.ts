/**
 * Standalone sync: Google Drive (appDataFolder snapshot) + Omni server
 * (vault-sync Markdown files) + one-time migration import from a server.
 * Both are optional; the app is fully usable with neither.
 *
 * Conflict rule (both transports): last-writer-wins per file/record, and the
 * losing version is kept as a visible conflict copy note under
 * notes/conflicts/ — never silently dropped, never merged back into a
 * project. Deletions travel as tombstones (snapshot) and, for server sync,
 * a tombstoned file is never pulled back (the server has no delete endpoint,
 * so the server copy stays but this device won't resurrect it).
 * Server base hashes are SHA-256 hex, identical to the server's vault-sync
 * hashes; a legacy/non-SHA base is treated as "unknown" (divergence becomes
 * a conflict copy instead of an overwrite).
 */
import { addConflictNote, checksum, DEFAULT_WORK_WINDOW, followUpStamp, importVaultFiles, inferProjectArea, isSha256, load, normalizeFollowUp, normalizeTopic, normalizeWorkWindow, parseProjectArea, removeTombstone, replaceState, save, snapshot, stripQuotationSecrets, todayStr, tombstoneFor, topicStamp, vaultFiles, workWindowFromSettings, workWindowToSettings, type LocalState, type Tombstone } from "./engine";

const b64encode = (s: string) => btoa(unescape(encodeURIComponent(s)));
const b64decode = (s: string) => decodeURIComponent(escape(atob(s)));

/* ---------- snapshot merge (Drive / file import) ---------- */
/**
 * Per-field three-way merge for everything a snapshot carries (audit P0-3).
 *
 * Rules, in order, for each field (project title/location/people, habit
 * name/template/config, health day fields, prefs, settings):
 *  1. Absent in the remote snapshot (legacy snapshot missing the field)
 *     never resets local data. Absent is not a clear.
 *  2. A newer explicit stamp wins, including an explicit clear (null/"").
 *     Stamps are read defensively as optional fields — `titleUpdatedAt` /
 *     `locationUpdatedAt` on a project, `updatedAt` on a person/habit,
 *     `prefsFieldUpdatedAt` / `settingsFieldUpdatedAt` per-key maps on the
 *     state, and `person`/`health` tombstones — so snapshots from a build
 *     that stamps mutations merge exactly, and older snapshots still merge
 *     by the rules below.
 *  3. Anchor: `mergeAnchors` on the local state remembers the value each
 *     field had at the last merge (the common ancestor). Local unchanged
 *     since the anchor + remote changed = adopt remote (explicit clears
 *     included; person deletion only via tombstone — absence is not a
 *     delete, it may just be a snapshot that predates the person). Remote still at the anchor + local changed =
 *     keep local; a stale snapshot can never revert a local edit.
 *  4. No anchor and no stamp: fill gaps only. A remote value adopts over a
 *     local empty/default; a remote empty/default never clears a local
 *     value; two different non-empty values keep local and preserve the
 *     remote value as a conflict note (reported, never silent) until the
 *     next explicit edit/stamp resolves it — same tie rule as area.
 * Qada cleared counts merge by max per prayer: the count only ever rises
 * (engine increments it), so max never resurrects owed prayers and never
 * double-counts the same clearing synced from both devices; two devices
 * clearing different prayers concurrently undercount by the overlap, which
 * errs toward "still owed" and self-corrects on the next clear. Summing
 * would double-count.
 * `merged` lists the categories that actually changed on this device.
 */
export interface SnapshotMergeResult { conflicts: string[]; merged: string[] }
type SyncFields = {
  mergeAnchors?: Record<string, unknown>;
  mergeAnchorAt?: Record<string, string>;
  prefsFieldUpdatedAt?: Record<string, string>;
  settingsFieldUpdatedAt?: Record<string, string>;
};
type ProjectSyncFields = { titleUpdatedAt?: string | null; locationUpdatedAt?: string | null };
type HabitSyncFields = { updatedAt?: string | null; qadaUpdatedAt?: string | null };

export function mergeSnapshot(remote: LocalState): SnapshotMergeResult {
  const local = load(); const conflicts: string[] = [];
  const merged = new Set<string>(); const mark = (c: string) => merged.add(c);
  if (!remote || typeof remote !== "object") throw new Error("That snapshot isn't a usable OmniCore standalone state.");
  // Device-only quotation login never merges: strip it if a foreign
  // snapshot carries one (top-level, settings/prefs, anchors, frontmatter).
  stripQuotationSecrets(remote); stripQuotationSecrets(local);
  const remoteRec = remote as unknown as Record<string, unknown>;
  const localSync = local as LocalState & SyncFields;
  if (!localSync.mergeAnchors || typeof localSync.mergeAnchors !== "object" || Array.isArray(localSync.mergeAnchors))
    localSync.mergeAnchors = {};
  const anchors = localSync.mergeAnchors;
  if (!localSync.mergeAnchorAt || typeof localSync.mergeAnchorAt !== "object" || Array.isArray(localSync.mergeAnchorAt))
    localSync.mergeAnchorAt = {};
  const anchorAt = localSync.mergeAnchorAt;
  const setAnchor = (key: string, value: unknown) => {
    anchors[key] = clone(value); anchorAt[key] = new Date().toISOString();
  };
  // A remote snapshot older than the moment an anchor was established may
  // simply predate the anchored value; trusting it would revert local data.
  // It is trusted for anchor purposes only if it is at least that new, or
  // it carries the same anchor itself (same common ancestor).
  const remoteAnchors = ((remote as LocalState & SyncFields).mergeAnchors ?? {}) as Record<string, unknown>;
  const anchorTrusted = (key: string) =>
    (key in remoteAnchors && eq(remoteAnchors[key], anchors[key])) ||
    !anchorAt[key] || (remote.updatedAt ?? "") >= anchorAt[key]!;
  const eq = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const clone = <T,>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)) as T);
  const has = (o: unknown, k: string) => !!o && typeof o === "object" && k in (o as Record<string, unknown>);
  const preserveConflict = (label: string, anchorKey: string, loser: unknown) => {
    conflicts.push(label);
    addConflictNote(`sync-${anchorKey}.md`,
      `# Conflict copy: ${label}\n\nThis version lost a sync merge and was kept here instead of being dropped.\n\n\`\`\`json\n${JSON.stringify(loser ?? null, null, 2)}\n\`\`\`\n`,
      `Conflict copy: ${label}`);
  };
  interface FieldOpts {
    anchorKey: string; category: string; label: string;
    localValue: unknown; remotePresent: boolean; remoteValue: unknown;
    localStamp?: string | null; remoteStamp?: string | null;
    defaultValue?: unknown; apply: (v: never) => void; applyStamp?: (s: string) => void;
    /** Health day fields only: the day stamp is not a per-field clear, so an older remote day may fill a missing field. Elsewhere a stamped empty is an explicit clear and must not resurrect. */
    allowOlderGapFill?: boolean;
  }
  const mergeField = (o: FieldOpts): boolean => {
    if (!o.remotePresent) return false; // absent (legacy) is never a clear
    const isEmpty = (v: unknown) => v === null || v === undefined || v === "" ||
      (o.defaultValue !== undefined && eq(v, o.defaultValue));
    const anchorKnown = o.anchorKey in anchors;
    const adopt = () => {
      o.apply(clone(o.remoteValue) as never);
      if (o.remoteStamp) o.applyStamp?.(o.remoteStamp);
      setAnchor(o.anchorKey, o.remoteValue);
      mark(o.category); return true;
    };
    if (eq(o.localValue, o.remoteValue)) {
      setAnchor(o.anchorKey, o.remoteValue);
      if (o.remoteStamp && o.remoteStamp > (o.localStamp ?? "")) o.applyStamp?.(o.remoteStamp);
      return false;
    }
    if (o.remoteStamp && o.remoteStamp > (o.localStamp ?? "")) {
      // Newer explicit edit/clear wins; preserve a divergent local value.
      const localDivergent = anchorKnown && anchorTrusted(o.anchorKey) && !eq(o.localValue, anchors[o.anchorKey]);
      if (localDivergent) preserveConflict(o.label, o.anchorKey, o.localValue);
      return adopt();
    }
    if (o.localStamp && o.remoteStamp && o.localStamp >= o.remoteStamp) {
      if (o.allowOlderGapFill && isEmpty(o.localValue) && !isEmpty(o.remoteValue)) return adopt();
      if (o.localStamp === o.remoteStamp && !isEmpty(o.remoteValue))
        preserveConflict(o.label, o.anchorKey, o.remoteValue);
      return false; // older remote edit is superseded, not a conflict
    }
    if (anchorKnown && anchorTrusted(o.anchorKey)) {
      if (eq(o.localValue, anchors[o.anchorKey])) return adopt(); // only remote moved (incl. clear)
      if (eq(o.remoteValue, anchors[o.anchorKey])) return false; // only local moved; stale remote
      preserveConflict(o.label, o.anchorKey, o.remoteValue); // both moved
      return false;
    }
    // A stamped local clear vs an unstamped (legacy) remote value: the
    // remote cannot prove it is newer than the clear, so gap-filling
    // would resurrect what was cleared. Keep local, preserve remote.
    if (o.localStamp && !o.remoteStamp && !o.allowOlderGapFill && isEmpty(o.localValue) && !isEmpty(o.remoteValue)) {
      preserveConflict(o.label, o.anchorKey, o.remoteValue);
      return false;
    }
    if (isEmpty(o.localValue) && !isEmpty(o.remoteValue)) return adopt();
    if (isEmpty(o.remoteValue)) return false; // stale empty/default never clears
    if (isEmpty(o.localValue)) return adopt();
    preserveConflict(o.label, o.anchorKey, o.remoteValue);
    return false;
  };

  // Tombstones first: union them, then let them delete/block records.
  for (const rt of remote.tombstones ?? []) {
    const mine = local.tombstones.find((x) => x.kind === rt.kind && x.id === rt.id);
    if (!mine) local.tombstones.push(rt);
    else if (rt.deletedAt > mine.deletedAt) Object.assign(mine, rt);
  }
  const dead = (kind: string, id: string, updatedAt?: string) =>
    !!tombstoneFor(kind as Tombstone["kind"], { id }, updatedAt);
  const dropTombstone = (kind: string, id: string) => removeTombstone(kind as Tombstone["kind"], id);
  local.tasks = local.tasks.filter((t) => !dead("task", t.id, t.updatedAt));
  local.notes = local.notes.filter((n) => !dead("note", n.id, n.updatedAt));
  local.habits = local.habits.filter((h) => !dead("habit", h.id));
  local.projects = local.projects.filter((p) => !dead("project", p.id) && !tombstoneFor("project", { slug: p.slug }));
  for (const p of local.projects) {
    p.ideas = p.ideas.filter((i) => !dead("idea", i.id));
    p.visits = p.visits.filter((v) => !dead("visit", v.id));
    p.updates = (p.updates ?? []).filter((u) => !dead("update", u.id, u.updatedAt ?? undefined));
    // Person tombstones (defensive: kind "person" once the engine stamps
    // person deletes) delete unless the person was edited after the delete.
    const before = (p.people ?? []).length;
    p.people = (p.people ?? []).filter((person) => {
      const stamp = (person as { updatedAt?: string }).updatedAt;
      if (!dead("person", person.id, stamp)) return true;
      local.tasks.forEach((t) => { if (t.inquiryPersonId === person.id) t.inquiryPersonId = null; });
      return false;
    });
    if (p.people.length !== before) mark("people");
  }
  if (Array.isArray(local.health)) {
    const before = local.health.length;
    local.health = local.health.filter((d) => !dead("health", d.day, d.updatedAt));
    if (local.health.length !== before) mark("health");
  }
  const byId = <T extends { id: string; updatedAt?: string }>(mine: T[], theirs: T[], kind: "task" | "note",
      label: (x: T) => string, loserText: (x: T) => string) => {
    for (const r of theirs ?? []) {
      if (dead(kind, r.id, r.updatedAt)) continue; // deleted here (or there) at least as recently
      dropTombstone(kind, r.id); // a strictly newer remote copy resurrects deliberately
      const m = mine.find((x) => x.id === r.id);
      // Conflict copies are content-addressed by path; two devices that
      // independently kept the same loser hold different note ids for the
      // same path+content — keep one, not a duplicate path in the vault.
      const dupConflict = kind === "note" && !m && mine.some((x) =>
        (x as { path?: string }).path === (r as { path?: string }).path &&
        (x as { path?: string }).path?.startsWith("notes/conflicts/") &&
        (x as { content?: string }).content === (r as { content?: string }).content);
      if (dupConflict) continue;
      if (!m) { mine.push(r); mark(kind === "task" ? "tasks" : "notes"); }
      else if (JSON.stringify(m) !== JSON.stringify(r)) {
        conflicts.push(label(r));
        const remoteWins = (r.updatedAt ?? "") > (m.updatedAt ?? "");
        addConflictNote(`${kind}-${r.id}.md`, loserText(remoteWins ? m : r), `Conflict copy: ${label(r)}`);
        if (remoteWins) { Object.assign(m, r); mark(kind === "task" ? "tasks" : "notes"); }
      }
    }
  };
  // Follow-up merges by its own stamp, independent of the whole-task
  // last-writer rule: capture local first so a newer remote task body
  // can't clobber a newer local follow-up (or its clear tombstone).
  const localTaskFollowUps = new Map(local.tasks.map((t) => [t.id,
    { followUp: clone(t.followUp ?? null), stamp: followUpStamp(t) }]));
  // Same for topic metadata: newer topicUpdatedAt wins, clear included.
  const localTaskTopics = new Map(local.tasks.map((t) => [t.id,
    { topic: clone(t.topic ?? null), stamp: topicStamp(t) }]));
  byId(local.tasks, remote.tasks ?? [], "task", (t) => `task: ${t.title}`,
    (t) => `# Conflict copy: ${t.title}\n\nThis version lost a sync merge and was kept here instead of being dropped.\n\n\`\`\`json\n${JSON.stringify(t, null, 2)}\n\`\`\`\n`);
  byId(local.notes, remote.notes ?? [], "note", (n) => `note: ${n.path}`, (n) => n.content);
  for (const rt of remote.tasks ?? []) {
    const mt = local.tasks.find((x) => x.id === rt.id);
    if (!mt || dead("task", rt.id, rt.updatedAt)) continue;
    const captured = localTaskFollowUps.get(rt.id);
    const localStamp = captured?.stamp ?? followUpStamp(mt);
    const remoteStamp = followUpStamp(rt);
    if (remoteStamp > localStamp) {
      mt.followUp = normalizeFollowUp(clone(rt.followUp ?? null));
      mt.followUpUpdatedAt = remoteStamp; mark("follow-ups");
    } else if (captured && localStamp > remoteStamp &&
        JSON.stringify(mt.followUp ?? null) !== JSON.stringify(captured.followUp)) {
      mt.followUp = captured.followUp; mt.followUpUpdatedAt = localStamp; mark("follow-ups");
    } else if (!mt.followUpUpdatedAt && localStamp) mt.followUpUpdatedAt = localStamp;
    const capturedTopic = localTaskTopics.get(rt.id);
    const localTopicStamp = capturedTopic?.stamp ?? topicStamp(mt);
    const remoteTopicStamp = topicStamp(rt);
    if (remoteTopicStamp > localTopicStamp) {
      mt.topic = normalizeTopic(clone(rt.topic ?? null));
      mt.topicUpdatedAt = remoteTopicStamp; mark("topics");
    } else if (capturedTopic && localTopicStamp > remoteTopicStamp &&
        JSON.stringify(mt.topic ?? null) !== JSON.stringify(capturedTopic.topic)) {
      // A newer local topic (or its clear) survives an older remote task
      // body that won the whole-task merge; an unstamped legacy remote
      // topic never resurrects over a stamped local clear.
      mt.topic = capturedTopic.topic; mt.topicUpdatedAt = localTopicStamp; mark("topics");
    } else if (!mt.topicUpdatedAt && localTopicStamp) mt.topicUpdatedAt = localTopicStamp;
    else if (!capturedTopic && !localTopicStamp && !remoteTopicStamp && rt.topic && !mt.topic) {
      mt.topic = normalizeTopic(clone(rt.topic)); // new/unstamped gap-fill
      mt.topicUpdatedAt = mt.topic?.updatedAt || null;
      if (mt.topic) mark("topics");
    }
    delete mt.topicMeta; // card alias only; never let a stale alias win
  }

  type Person = LocalState["projects"][number]["people"][number] & { updatedAt?: string };
  const personAnchor = (slug: string, id: string) => `person:${slug}:${id}`;
  const setPersonAnchors = (slug: string, person: Person) => {
    for (const f of ["name", "role", "phone"] as const)
      setAnchor(`${personAnchor(slug, person.id)}:${f}`, person[f] ?? null);
  };
  const mergePeople = (mp: LocalState["projects"][number], rp: LocalState["projects"][number]) => {
    if (!has(rp, "people") || !Array.isArray(rp.people)) return; // legacy: never reset
    mp.people ??= [];
    for (const raw of rp.people as Person[]) {
      if (!raw?.id || !raw.name) continue;
      if (dead("person", raw.id, raw.updatedAt)) continue;
      dropTombstone("person", raw.id);
      // Same person created independently on both devices (different id,
      // same name+phone) merges into the local record instead of duplicating.
      let mine = mp.people.find((x) => x.id === raw.id) as Person | undefined
        ?? (raw.phone ? mp.people.find((x) => x.name === raw.name && x.phone === raw.phone) as Person | undefined : undefined);
      if (!mine) {
        mine = clone(raw); mp.people.push(mine); mark("people");
        setPersonAnchors(mp.slug, mine);
      } else {
        const localStamp = mine.updatedAt; // capture: an equal sibling field must not bump it mid-merge
        for (const f of ["name", "role", "phone"] as const) {
          if (!has(raw, f)) continue;
          mergeField({
            anchorKey: `${personAnchor(mp.slug, mine.id)}:${f}`, category: "people",
            label: `person: ${mine.name} (${f})`,
            localValue: mine[f] ?? null, remotePresent: true, remoteValue: raw[f] ?? null,
            localStamp, remoteStamp: raw.updatedAt,
            apply: (v) => { (mine as unknown as Record<string, unknown>)[f] = v; },
            applyStamp: (s) => { mine!.updatedAt = s; },
          });
        }
      }
    }
    // A person missing from the remote list is NOT deleted here: absence
    // cannot distinguish "deleted there" from "that snapshot predates /
    // never had this person", and guessing would drop contacts. Only a
    // person tombstone (above) deletes. Union is the safe direction.
  };

  for (const rp of remote.projects ?? []) {
    if (dead("project", rp.id) || tombstoneFor("project", { slug: rp.slug })) continue;
    dropTombstone("project", rp.id);
    const mp = local.projects.find((p) => p.slug === rp.slug);
    if (!mp) {
      if (!parseProjectArea(rp.area)) rp.area = inferProjectArea(rp.title ?? "", rp.slug);
      rp.people = Array.isArray(rp.people) ? rp.people : [];
      rp.ideas = Array.isArray(rp.ideas) ? rp.ideas : [];
      rp.visits = Array.isArray(rp.visits) ? rp.visits : [];
      rp.updates = Array.isArray(rp.updates) ? rp.updates : [];
      if (!rp.location || typeof rp.location !== "object") rp.location = { label: null, url: null };
      rp.followUp = normalizeFollowUp(rp.followUp);
      if (!rp.followUpUpdatedAt) rp.followUpUpdatedAt = rp.followUp?.updatedAt || null;
      local.projects.push(rp); mark("projects");
      if (rp.followUp) mark("follow-ups");
      if (rp.title) { setAnchor(`project:${rp.slug}:title`, rp.title); mark("project-title"); }
      for (const f of ["label", "url"] as const)
        if (has(rp.location, f)) setAnchor(`project:${rp.slug}:location:${f}`, rp.location[f] ?? null);
      if (rp.location.label || rp.location.url) mark("location");
      for (const person of rp.people as Person[]) if (person?.id) setPersonAnchors(rp.slug, person);
      if (rp.people.length) mark("people");
      if (rp.noteExtra?.trim()) { setAnchor(`project:${rp.slug}:noteExtra`, rp.noteExtra); mark("project-notes"); }
      if (Array.isArray(rp.noteFrontmatterExtra) && rp.noteFrontmatterExtra.length) mark("project-notes");
      continue;
    }
    const mSync = mp as typeof mp & ProjectSyncFields;
    const rSync = rp as typeof rp & ProjectSyncFields;
    // Title: absent/empty remote title never resets; rename adopts by
    // stamp, by anchor, or not at all (conflict-preserved).
    if (has(rp, "title") && typeof rp.title === "string" && rp.title.trim()) {
      mergeField({
        anchorKey: `project:${mp.slug}:title`, category: "project-title",
        label: `project title: ${mp.slug}`,
        localValue: mp.title, remotePresent: true, remoteValue: rp.title,
        localStamp: mSync.titleUpdatedAt, remoteStamp: rSync.titleUpdatedAt,
        apply: (v) => { mp.title = v as string; },
        applyStamp: (s) => { mSync.titleUpdatedAt = s; },
      });
    }
    // Location, field by field: one device can set the label while the
    // other sets the maps URL. Absent location/field never clears.
    if (has(rp, "location") && rp.location && typeof rp.location === "object") {
      mp.location ??= { label: null, url: null };
      const localLocStamp = mSync.locationUpdatedAt;
      for (const f of ["label", "url"] as const) {
        if (!has(rp.location, f)) continue;
        mergeField({
          anchorKey: `project:${mp.slug}:location:${f}`, category: "location",
          label: `location: ${mp.title} (${f})`,
          localValue: mp.location[f] ?? null, remotePresent: true, remoteValue: rp.location[f] ?? null,
          localStamp: localLocStamp, remoteStamp: rSync.locationUpdatedAt,
          apply: (v) => { mp.location![f] = v as string | null; },
          applyStamp: (s) => { mSync.locationUpdatedAt = s; },
        });
      }
    }
    mergePeople(mp, rp);
    // Project follow-up: newer stamp wins, clear tombstone included;
    // a legacy snapshot with no stamp never resets a local follow-up.
    if (followUpStamp(rp) > followUpStamp(mp)) {
      mp.followUp = normalizeFollowUp(clone(rp.followUp ?? null));
      mp.followUpUpdatedAt = followUpStamp(rp); mark("follow-ups");
    }
    // Freeform project-note text: absent/empty remote never resets local;
    // a gap fills, an anchored one-sided change adopts, and divergent
    // text on both sides keeps local with the remote preserved as a
    // conflict note (no stamp exists for noteExtra, so never guess).
    if (has(rp, "noteExtra")) {
      mergeField({
        anchorKey: `project:${mp.slug}:noteExtra`, category: "project-notes",
        label: `project note: ${mp.slug}`,
        localValue: mp.noteExtra ?? null, remotePresent: true,
        remoteValue: typeof rp.noteExtra === "string" && rp.noteExtra.trim() ? rp.noteExtra : null,
        apply: (v) => { mp.noteExtra = v as string | null; },
      });
    }
    // Unknown frontmatter lines union verbatim; the same key with a
    // different value on each side is a conflict (kept local, remote
    // preserved), never a duplicated key.
    if (has(rp, "noteFrontmatterExtra") && Array.isArray(rp.noteFrontmatterExtra)) {
      mp.noteFrontmatterExtra ??= [];
      const keyOf = (line: string) => line.match(/^([A-Za-z0-9_-]+)\s*:/)?.[1]?.toLowerCase() ?? null;
      const divergent: string[] = [];
      for (const line of rp.noteFrontmatterExtra) {
        if (typeof line !== "string" || !line.trim() || mp.noteFrontmatterExtra.includes(line)) continue;
        const k = keyOf(line);
        if (k && mp.noteFrontmatterExtra.some((x) => keyOf(x) === k)) divergent.push(line);
        else { mp.noteFrontmatterExtra.push(line); mark("project-notes"); }
      }
      if (divergent.length) preserveConflict(`project frontmatter: ${mp.slug}`,
        `project:${mp.slug}:noteFrontmatterExtra`, divergent);
    }
    // Section merge: the newer explicit move wins. A remote snapshot
    // from before areas existed carries no area/timestamp and must not
    // reset a section chosen here; a local legacy project adopts the
    // remote area when only the remote side has one.
    const remoteArea = parseProjectArea(rp.area);
    const localArea = parseProjectArea(mp.area);
    if (remoteArea && (!localArea || (rp.areaUpdatedAt ?? "") > (mp.areaUpdatedAt ?? ""))) {
      if (mp.area !== remoteArea) mark("area");
      mp.area = remoteArea; mp.areaUpdatedAt = rp.areaUpdatedAt ?? mp.areaUpdatedAt ?? null;
    } else if (!localArea) mp.area = inferProjectArea(mp.title ?? "", mp.slug);
    // Work info merge: newer explicit save wins (explicit clear included);
    // legacy snapshot with no timestamp/values never resets local values,
    // and a field absent from the remote project is never cleared.
    if ((rp.workInfoUpdatedAt && rp.workInfoUpdatedAt > (mp.workInfoUpdatedAt ?? "")) ||
        (!rp.workInfoUpdatedAt && (rp.workType || rp.quoteNo) && !mp.workType && !mp.quoteNo)) {
      const nextType = has(rp, "workType") ? rp.workType ?? null : mp.workType ?? null;
      const nextQuote = has(rp, "quoteNo") ? rp.quoteNo ?? null : mp.quoteNo ?? null;
      if (nextType !== (mp.workType ?? null) || nextQuote !== (mp.quoteNo ?? null)) mark("work-info");
      mp.workType = nextType; mp.quoteNo = nextQuote;
      mp.workInfoUpdatedAt = rp.workInfoUpdatedAt ?? mp.workInfoUpdatedAt ?? null;
    }
    for (const i of rp.ideas ?? []) {
      if (dead("idea", i.id)) continue;
      const mi = mp.ideas.find((x) => x.id === i.id);
      if (!mi) { mp.ideas.push(i); mark("ideas"); }
      else if (JSON.stringify(mi) !== JSON.stringify(i)) {
        conflicts.push(`idea: ${i.text}`);
        addConflictNote(`idea-${i.id}.md`, `# Conflict copy: idea\n\n${i.text}${i.topic ? `\n\nTopic: ${i.topic}` : ""}\n`, `Conflict copy: idea ${i.text}`);
      }
    }
    for (const v of rp.visits ?? []) {
      if (dead("visit", v.id)) continue;
      const mv = mp.visits.find((x) => x.id === v.id);
      if (!mv) { mp.visits.push(v); mark("visits"); }
      else if (JSON.stringify(mv) !== JSON.stringify(v)) {
        conflicts.push(`visit: ${v.site} ${v.date}`);
        addConflictNote(`visit-${v.id}.md`, `# Conflict copy: visit ${v.site} ${v.date}\n\n\`\`\`json\n${JSON.stringify(v, null, 2)}\n\`\`\`\n`, `Conflict copy: visit ${v.site}`);
      }
    }
    // Project updates: union by id (absence is never a delete — only an
    // "update" tombstone deletes). Same id edited on both sides: the
    // newer updatedAt stamp wins, so a stale snapshot never reverts a
    // local edit; equal/no stamps with different text keep local and
    // preserve the remote wording as a conflict copy (people pattern).
    if (has(rp, "updates") && Array.isArray(rp.updates)) {
      mp.updates ??= [];
      for (const u of rp.updates) {
        if (!u?.id || !u.text || dead("update", u.id, u.updatedAt ?? undefined)) continue;
        dropTombstone("update", u.id);
        const mu = mp.updates.find((x) => x.id === u.id);
        if (!mu) { mp.updates.push(clone(u)); mark("updates"); }
        else if (JSON.stringify(mu) !== JSON.stringify(u)) {
          if ((u.updatedAt ?? "") > (mu.updatedAt ?? "")) { Object.assign(mu, clone(u)); mark("updates"); }
          else if ((u.updatedAt ?? "") === (mu.updatedAt ?? "")) {
            conflicts.push(`update: ${u.text}`);
            addConflictNote(`update-${u.id}.md`, `# Conflict copy: project update\n\n${u.text}${u.date ? `\n\nDate: ${u.date}` : ""}\n`, `Conflict copy: update ${u.text}`);
          }
          // Older remote edit: superseded, not a conflict, never a revert.
        }
      }
    }
  }

  // Preserved freeform Markdown for managed files (inbox.md): same rules
  // as project note text — absent/empty never resets, gaps fill, anchored
  // one-sided changes adopt, divergent text conflict-preserves.
  if (has(remoteRec, "vaultExtra") && remote.vaultExtra && typeof remote.vaultExtra === "object") {
    local.vaultExtra ??= {};
    for (const [path, text] of Object.entries(remote.vaultExtra)) {
      if (typeof text !== "string") continue;
      mergeField({
        anchorKey: `vaultExtra:${path}`, category: "vault-extra",
        label: `vault file: ${path}`,
        localValue: local.vaultExtra[path] ?? null, remotePresent: true,
        remoteValue: text.trim() ? text : null,
        apply: (v) => { if (v) local.vaultExtra![path] = v as string; },
      });
    }
  }

  for (const rh of remote.habits ?? []) {
    if (!rh?.id || dead("habit", rh.id)) continue;
    const rSync = rh as typeof rh & HabitSyncFields;
    let mh = local.habits.find((h) => h.id === rh.id)
      ?? local.habits.find((h) => h.name === rh.name &&
          (!has(rh, "template") || (h.template ?? null) === (rh.template ?? null)));
    if (!mh) {
      mh = clone(rh);
      mh.config = (mh.config && typeof mh.config === "object") ? mh.config : {};
      mh.days ??= {}; mh.prayers ??= {}; mh.qadaCleared ??= {};
      local.habits.push(mh); mark("habits");
      if (mh.name) setAnchor(`habit:${mh.id}:name`, mh.name);
      if (has(rh, "template")) setAnchor(`habit:${mh.id}:template`, mh.template ?? null);
      for (const [k, v] of Object.entries(mh.config as Record<string, unknown>))
        setAnchor(`habit:${mh.id}:config:${k}`, v);
      if (Object.keys(mh.qadaCleared).length) mark("qada");
      continue;
    }
    const mSync = mh as typeof mh & HabitSyncFields;
    const localHabitStamp = mSync.updatedAt; // capture before sibling fields bump it
    const habitField = (field: string, localValue: unknown, remotePresent: boolean, remoteValue: unknown,
        apply: (v: never) => void) => mergeField({
      anchorKey: `habit:${mh!.id}:${field}`, category: "habit-config",
      label: `habit: ${mh!.name} (${field})`,
      localValue, remotePresent, remoteValue,
      localStamp: localHabitStamp, remoteStamp: rSync.updatedAt,
      apply, applyStamp: (s) => { mSync.updatedAt = s; },
    });
    if (has(rh, "name") && typeof rh.name === "string" && rh.name.trim())
      habitField("name", mh.name, true, rh.name, (v) => { mh!.name = v as string; });
    if (has(rh, "template"))
      habitField("template", mh.template ?? null, true, rh.template ?? null,
        (v) => { mh!.template = v as typeof mh.template; });
    if (has(rh, "config") && rh.config && typeof rh.config === "object") {
      mh.config = (mh.config && typeof mh.config === "object") ? mh.config : {};
      for (const [k, v] of Object.entries(rh.config as Record<string, unknown>)) {
        // Explicit config clear arrives as a null value (stamp/anchor
        // decides); a key absent from remote config never clears local.
        habitField(`config:${k}`, (mh.config as Record<string, unknown>)[k] ?? null, true, v ?? null,
          (next) => {
            if (next === null || next === undefined) delete (mh!.config as Record<string, unknown>)[k];
            else (mh!.config as Record<string, unknown>)[k] = next;
          });
      }
    }
    for (const [d, v] of Object.entries(rh.days ?? {}))
      if (typeof v === "number" && v > (mh.days[d] ?? 0)) { mh.days[d] = v; mark("habits"); }
    for (const [d, p] of Object.entries(rh.prayers ?? {})) {
      const before = JSON.stringify(mh.prayers[d] ?? {});
      mh.prayers[d] = { ...p, ...(mh.prayers[d] ?? {}) };
      if (JSON.stringify(mh.prayers[d]) !== before) mark("habits");
    }
    if (has(rh, "qadaCleared") && rh.qadaCleared && typeof rh.qadaCleared === "object") {
      mh.qadaCleared ??= {};
      for (const [k, v] of Object.entries(rh.qadaCleared as Record<string, unknown>))
        if (typeof v === "number" && v > ((mh.qadaCleared as Record<string, number>)[k] ?? 0)) {
          (mh.qadaCleared as Record<string, number>)[k] = v; mark("qada");
        }
      if (rSync.qadaUpdatedAt && rSync.qadaUpdatedAt > (mSync.qadaUpdatedAt ?? ""))
        mSync.qadaUpdatedAt = rSync.qadaUpdatedAt;
    }
  }

  // Health: union by day; per-field stamp/anchor/gap rules. A day absent
  // from the remote snapshot is kept (no health delete exists to propagate
  // except a defensive "health" tombstone, handled above); a field absent
  // from a remote day never clears the local field.
  if (has(remoteRec, "health") && Array.isArray(remote.health)) {
    local.health ??= [];
    for (const rd of remote.health) {
      if (!rd?.day || dead("health", rd.day, rd.updatedAt)) continue;
      dropTombstone("health", rd.day);
      const mine = local.health.find((x) => x.day === rd.day);
      if (!mine) {
        local.health.push(clone(rd)); mark("health");
        for (const [k, v] of Object.entries(rd))
          if (k !== "day" && k !== "updatedAt" && k !== "source") setAnchor(`health:${rd.day}:${k}`, v ?? null);
        continue;
      }
      for (const [k, v] of Object.entries(rd)) {
        if (k === "day" || k === "updatedAt" || k === "source") continue;
        mergeField({
          anchorKey: `health:${rd.day}:${k}`, category: "health",
          label: `health: ${rd.day} (${k})`,
          localValue: mine[k] ?? null, remotePresent: true, remoteValue: v ?? null,
          localStamp: mine.updatedAt, remoteStamp: rd.updatedAt,
          apply: (next) => { if (next === null) delete mine[k]; else mine[k] = next; },
          allowOlderGapFill: true,
        });
      }
      if ((rd.updatedAt ?? "") > (mine.updatedAt ?? "")) {
        mine.updatedAt = rd.updatedAt;
        if (typeof rd.source === "string") mine.source = rd.source;
      }
    }
    local.health.sort((a, b) => b.day.localeCompare(a.day));
  }

  // Prefs + settings: the mergeMigration anchor rule, generalised — a
  // remote value applies over a local default or an unchanged-since-anchor
  // local value; a local edit is never reverted by a stale snapshot.
  // Absent object/key never resets; secret-looking settings never travel.
  const prefDefaults: Record<string, unknown> = { name: "", theme: "auto", accent: "blue",
    startScreen: "today", weekStart: "sun", timeFormat: "24h", pausedUntil: null,
    workWindow: DEFAULT_WORK_WINDOW };
  const settingDefaults: Record<string, string> = { NAME: "", TIMEZONE: "Asia/Riyadh",
    QUIET_HOURS: "23:00-07:00", NAG_INTERVAL_MINUTES: "30", name: "", theme: "auto", accent: "blue",
    startScreen: "today", weekStart: "sun", timeFormat: "24h", timezone: "", quietHours: "23:00-07:00",
    everyOverdue: "30", ...workWindowToSettings(DEFAULT_WORK_WINDOW) };
  let adoptedPrefsName = false, adoptedSettingsName = false;
  let adoptedWorkWindow = false, adoptedWorkSettings = false;
  if (has(remoteRec, "prefs") && remote.prefs && typeof remote.prefs === "object") {
    localSync.prefsFieldUpdatedAt ??= {};
    const remoteStamps = (remote as LocalState & SyncFields).prefsFieldUpdatedAt ?? {};
    for (const [k, v] of Object.entries(remote.prefs as unknown as Record<string, unknown>)) {
      if (k === "pausedUntil" && typeof v === "string" && v <= new Date().toISOString()) continue; // expired pause never resurrects/clears
      const changed = mergeField({
        anchorKey: `prefs:${k}`, category: "prefs", label: `prefs: ${k}`,
        localValue: (local.prefs as unknown as Record<string, unknown>)[k] ?? null,
        remotePresent: true, remoteValue: v ?? null,
        localStamp: localSync.prefsFieldUpdatedAt[k], remoteStamp: remoteStamps[k],
        defaultValue: prefDefaults[k],
        apply: (next) => { (local.prefs as unknown as Record<string, unknown>)[k] = next; },
        applyStamp: (s) => { localSync.prefsFieldUpdatedAt![k] = s; },
      });
      if (k === "name" && changed) adoptedPrefsName = true;
      if (k === "workWindow" && changed) adoptedWorkWindow = true;
    }
  }
  if (has(remoteRec, "settings") && remote.settings && typeof remote.settings === "object") {
    localSync.settingsFieldUpdatedAt ??= {};
    const remoteStamps = (remote as LocalState & SyncFields).settingsFieldUpdatedAt ?? {};
    const secretKey = /(key|token|secret|password|credential|quotation|ajquote)/i;
    for (const [k, v] of Object.entries(remote.settings)) {
      if (secretKey.test(k) || typeof v !== "string") continue;
      const changed = mergeField({
        anchorKey: `settings:${k}`, category: "settings", label: `settings: ${k}`,
        localValue: local.settings[k] ?? null, remotePresent: true, remoteValue: v,
        localStamp: localSync.settingsFieldUpdatedAt[k], remoteStamp: remoteStamps[k],
        defaultValue: settingDefaults[k],
        apply: (next) => { local.settings[k] = next as string; },
        applyStamp: (s) => { localSync.settingsFieldUpdatedAt![k] = s; },
      });
      if (k === "NAME" && changed) adoptedSettingsName = true;
      if (changed && k in workWindowToSettings(DEFAULT_WORK_WINDOW)) adoptedWorkSettings = true;
    }
  }
  // NAME and prefs.name are one value in the engine; keep them in step with
  // whichever side this merge actually adopted (never a stale mirror).
  // prefs.workWindow and the flat work* settings keys are one value:
  // whichever side this merge adopted re-mirrors the other (prefs wins
  // if both moved). Normalize either way so old snapshots stay whole.
  const tzToday = todayStr(local.settings.TIMEZONE || undefined);
  local.prefs.workWindow = normalizeWorkWindow(local.prefs.workWindow, tzToday);
  if (adoptedWorkSettings && !adoptedWorkWindow) {
    local.prefs.workWindow = workWindowFromSettings(local.settings, local.prefs.workWindow, tzToday);
    setAnchor("prefs:workWindow", local.prefs.workWindow); mark("prefs");
  }
  if (adoptedWorkWindow || adoptedWorkSettings) {
    Object.assign(local.settings, workWindowToSettings(local.prefs.workWindow, tzToday));
    for (const [k, v] of Object.entries(workWindowToSettings(local.prefs.workWindow, tzToday)))
      setAnchor(`settings:${k}`, v);
  }
  if (adoptedSettingsName) {
    local.prefs.name = local.settings.NAME ?? "";
    setAnchor("prefs:name", local.prefs.name);
  } else if (adoptedPrefsName) {
    local.settings.NAME = local.prefs.name;
    setAnchor("settings:NAME", local.settings.NAME);
  }

  for (const [id, rec] of Object.entries(remote.ink ?? {}))
    if (!local.ink[id] || rec.updatedAt > local.ink[id]!.updatedAt) { local.ink[id] = rec; mark("ink"); }
  for (const [key, rec] of Object.entries(remote.attachments ?? {}))
    if (!local.attachments[key] || rec.updatedAt > local.attachments[key]!.updatedAt) { local.attachments[key] = rec; mark("attachments"); }
  for (const [taskId, plan] of Object.entries(remote.plans ?? {}))
    if (!local.plans[taskId] || plan.updatedAt > local.plans[taskId]!.updatedAt) { local.plans[taskId] = plan; mark("plans"); }
  save(); return { conflicts, merged: [...merged].sort() };
}
export const exportSnapshotJson = () => JSON.stringify({ format: "omnicore-standalone", version: 1, exportedAt: new Date().toISOString(), state: snapshot() }, null, 2);
export function importSnapshotJson(text: string): SnapshotMergeResult {
  const parsed = JSON.parse(text) as { format?: string; version?: unknown; state?: LocalState };
  if (parsed.format !== "omnicore-standalone" || !parsed.state) throw new Error("That file isn't an OmniCore standalone snapshot.");
  if (parsed.version !== undefined && parsed.version !== 1)
    throw new Error(`That snapshot is format version ${String(parsed.version)}, which this build doesn't understand. Update OmniCore first — nothing was merged.`);
  if (parsed.state.ai) parsed.state.ai.apiKey = ""; // snapshots never carry a key; ignore one if present
  stripQuotationSecrets(parsed.state); // nor a device-only quotation login
  return mergeSnapshot(parsed.state);
}

/* ---------- Google Drive (drive.appdata, snapshot file) ---------- */
const DRIVE_FILE = "omnicore-standalone.json";
let driveToken = "";
declare global { interface Window { google?: { accounts: { oauth2: { initTokenClient(c: Record<string, unknown>): { requestAccessToken(): void } } } } } }
export async function connectDrive(clientId: string): Promise<void> {
  if (!clientId) throw new Error("Add your Google OAuth web client ID first (Settings → Standalone → Google Drive).");
  if (!window.google) await new Promise<void>((resolve, reject) => {
    const s = document.createElement("script"); s.src = "https://accounts.google.com/gsi/client";
    s.onload = () => resolve(); s.onerror = () => reject(new Error("Couldn't load Google sign-in. Check your connection."));
    document.head.appendChild(s);
  });
  driveToken = await new Promise<string>((resolve, reject) => {
    const client = window.google!.accounts.oauth2.initTokenClient({
      client_id: clientId, scope: "https://www.googleapis.com/auth/drive.appdata",
      callback: (r: { access_token?: string; error?: string }) => r.access_token ? resolve(r.access_token) : reject(new Error(r.error ?? "Google sign-in was cancelled.")),
    });
    client.requestAccessToken();
  });
}
const driveFetch = async (url: string, init: RequestInit = {}) => {
  if (!driveToken) throw new Error("Connect Google Drive first.");
  const res = await fetch(url, { ...init, headers: { authorization: `Bearer ${driveToken}`, ...(init.headers ?? {}) } });
  if (!res.ok) throw new Error(`Google Drive answered ${res.status}. ${res.status === 401 ? "Reconnect Drive." : "Try again."}`);
  return res;
};
export async function syncDrive(): Promise<{ conflicts: string[]; direction: string; merged: string[] }> {
  const st = load();
  try {
    const list = await (await driveFetch(`https://www.googleapis.com/drive/v3/files?spaces=appDataFolder&q=name='${DRIVE_FILE}'&fields=files(id,modifiedTime)`)).json() as { files: { id: string; modifiedTime: string }[] };
    const remote = list.files[0];
    let conflicts: string[] = []; let merged: string[] = []; let direction = "uploaded";
    if (remote && remote.modifiedTime !== st.sync.drive.remoteUpdatedAt) {
      const text = await (await driveFetch(`https://www.googleapis.com/drive/v3/files/${remote.id}?alt=media`)).text();
      ({ conflicts, merged } = importSnapshotJson(text)); direction = "merged + uploaded";
    }
    const body = exportSnapshotJson();
    if (remote) {
      const meta = await (await driveFetch(`https://www.googleapis.com/upload/drive/v3/files/${remote.id}?uploadType=media&fields=id,modifiedTime`,
        { method: "PATCH", headers: { "content-type": "application/json" }, body })).json() as { modifiedTime: string };
      st.sync.drive.remoteUpdatedAt = meta.modifiedTime; st.sync.drive.fileId = remote.id;
    } else {
      const form = new FormData();
      form.append("metadata", new Blob([JSON.stringify({ name: DRIVE_FILE, parents: ["appDataFolder"] })], { type: "application/json" }));
      form.append("file", new Blob([body], { type: "application/json" }));
      const meta = await (await driveFetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,modifiedTime", { method: "POST", body: form })).json() as { id: string; modifiedTime: string };
      st.sync.drive.remoteUpdatedAt = meta.modifiedTime; st.sync.drive.fileId = meta.id;
    }
    st.sync.drive.lastSyncAt = new Date().toISOString(); st.sync.drive.lastError = null; save();
    return { conflicts, direction, merged };
  } catch (e) { st.sync.drive.lastError = e instanceof Error ? e.message : String(e); save(); throw e; }
}

/* ---------- Omni server sync + migration (vault-sync Markdown) ---------- */
export interface ServerSyncConfig { url: string; token: string }
const serverFetch = async (cfg: ServerSyncConfig, path: string, init: RequestInit = {}) => {
  const res = await fetch(`${cfg.url.replace(/\/+$/, "")}/api${path}`, { ...init,
    headers: { "x-omnicore": "1", authorization: `Bearer ${cfg.token}`, ...(init.body ? { "content-type": "application/json" } : {}) } })
    .catch(() => { throw new Error(`Couldn't reach the Omni server at ${cfg.url}.`); });
  if (!res.ok) {
    // Surface the server's own explanation (e.g. read-token scope) instead
    // of a bare status code.
    const detail = await res.json().then((b: { message?: string }) => b?.message ?? "").catch(() => "");
    throw new Error(`Omni server answered ${res.status}${res.status === 401 ? " — check the token" : ""}${detail ? ` — ${detail}` : ""}.`);
  }
  return res.json() as Promise<never>;
};

/* ---------- standalone migration merge (habits/health/settings) ---------- */
export interface MigrationData {
  habits?: { id: string; name: string; template: string | null; config?: Record<string, unknown>; createdAt?: string;
    days?: Record<string, number>; prayers?: Record<string, Record<string, boolean>>; qadaCleared?: Record<string, number> }[];
  health?: { day: string; source?: string; updatedAt?: string; [k: string]: unknown }[];
  prefs?: Record<string, unknown>; settings?: Record<string, string>;
  notifications?: Record<string, unknown>;
  ai?: { baseUrl?: string; model?: string; [k: string]: unknown };
  /** Device-only on standalone; a server export carrying it is ignored. */
  quotation?: unknown;
  drive?: { clientId?: string; [k: string]: unknown };
}
export interface MigrationCounts { habits: number; habitDays: number; healthDays: number; settings: number }
/**
 * Merge a server migration export into standalone state. Idempotent and
 * anchor-based: habits match by server id (then name+template), days/prayers/
 * qada only ever raise, health fills gaps (newer server row wins per day),
 * settings apply only where the device still holds the default or the last
 * imported value — a local edit after migration is never silently reverted.
 * Secrets are refused even if a server sent them.
 */
export function mergeMigration(data: MigrationData): MigrationCounts {
  stripQuotationSecrets(data); // quotation login is device-only, never migrated
  const st = load(); stripQuotationSecrets(st); const counts: MigrationCounts = { habits: 0, habitDays: 0, healthDays: 0, settings: 0 };
  for (const rh of data.habits ?? []) {
    if (!rh?.id || !rh.name) continue;
    let mh = st.habits.find((h) => h.id === rh.id)
      ?? st.habits.find((h) => h.name === rh.name && (h.template ?? null) === (rh.template ?? null));
    if (!mh) {
      mh = { id: rh.id, name: rh.name, template: (rh.template as never) ?? null,
        config: { ...((rh.config ?? {}) as object) } as never, days: {}, prayers: {}, qadaCleared: {},
        createdAt: rh.createdAt ?? new Date().toISOString() };
      st.habits.push(mh); counts.habits++;
    } else {
      // Fill config gaps only; local config choices win.
      for (const [k, v] of Object.entries(rh.config ?? {}))
        if ((mh.config as Record<string, unknown>)[k] === undefined) (mh.config as Record<string, unknown>)[k] = v;
    }
    for (const [d, v] of Object.entries(rh.days ?? {}))
      if (typeof v === "number" && v > (mh.days[d] ?? 0)) { mh.days[d] = v; counts.habitDays++; }
    for (const [d, marks] of Object.entries(rh.prayers ?? {})) {
      mh.prayers[d] ??= {};
      for (const [k, v] of Object.entries(marks ?? {}))
        if (v && !(mh.prayers[d] as Record<string, boolean>)[k]) {
          (mh.prayers[d] as Record<string, boolean>)[k] = true; counts.habitDays++;
        }
    }
    for (const [k, v] of Object.entries(rh.qadaCleared ?? {}))
      if (typeof v === "number" && v > ((mh.qadaCleared as Record<string, number>)[k] ?? 0))
        (mh.qadaCleared as Record<string, number>)[k] = v;
  }
  for (const rd of data.health ?? []) {
    if (!rd?.day) continue;
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rd)) if (v !== null && v !== undefined) clean[k] = v;
    const mine = st.health.find((x) => x.day === rd.day);
    if (!mine) { st.health.push({ source: "server", updatedAt: new Date().toISOString(), ...clean } as never); counts.healthDays++; }
    else if (String(rd.updatedAt ?? "") > String(mine.updatedAt ?? "")) {
      let changed = false;
      for (const [k, v] of Object.entries(clean)) if (JSON.stringify(mine[k]) !== JSON.stringify(v)) { mine[k] = v; changed = true; }
      if (changed) counts.healthDays++;
    } else {
      let changed = false;
      for (const [k, v] of Object.entries(clean)) if (mine[k] === undefined) { mine[k] = v; changed = true; }
      if (changed) counts.healthDays++;
    }
  }
  st.health.sort((a, b) => b.day.localeCompare(a.day));
  // Settings + prefs: server camelCase keys; standalone keeps a few uppercase
  // keys plus prefs. Anchor = last imported value per key.
  const imported = st.sync.server.importedSettings ??= {};
  const defaults: Record<string, string> = { name: "", theme: "auto", accent: "blue", startScreen: "today",
    weekStart: "sun", timeFormat: "24h", timezone: "", quietHours: "23:00-07:00", everyOverdue: "30",
    ...workWindowToSettings(DEFAULT_WORK_WINDOW) };
  const current = (key: string): string => {
    if (key === "timezone") return st.settings.TIMEZONE ?? "";
    if (key === "quietHours") return st.settings.QUIET_HOURS ?? "";
    if (key === "everyOverdue") return st.settings.NAG_INTERVAL_MINUTES ?? "30";
    if (key in workWindowToSettings(DEFAULT_WORK_WINDOW))
      return workWindowToSettings(normalizeWorkWindow(st.prefs.workWindow, todayStr(st.settings.TIMEZONE || undefined)),
        todayStr(st.settings.TIMEZONE || undefined))[key]!;
    if (key in st.prefs) return String((st.prefs as unknown as Record<string, unknown>)[key] ?? "");
    return st.settings[key] ?? "";
  };
  const apply = (key: string, value: string) => {
    if (key === "timezone") st.settings.TIMEZONE = value;
    else if (key === "quietHours") st.settings.QUIET_HOURS = value;
    else if (key === "everyOverdue") st.settings.NAG_INTERVAL_MINUTES = value;
    else if (key === "name") { st.prefs.name = value; st.settings.NAME = value; }
    else if (key in workWindowToSettings(DEFAULT_WORK_WINDOW)) {
      const tzToday = todayStr(st.settings.TIMEZONE || undefined);
      st.prefs.workWindow = workWindowFromSettings({ [key]: value },
        normalizeWorkWindow(st.prefs.workWindow, tzToday), tzToday);
      Object.assign(st.settings, workWindowToSettings(st.prefs.workWindow, tzToday));
      (st.prefsFieldUpdatedAt ??= {}).workWindow = new Date().toISOString();
    }
    else if (["theme", "accent", "startScreen", "weekStart", "timeFormat"].includes(key))
      (st.prefs as unknown as Record<string, unknown>)[key] = value;
    st.settings[key] = value;
  };
  const secretKey = /(key|token|secret|password|credential|quotation|ajquote)/i;
  for (const [key, raw] of Object.entries(data.settings ?? {})) {
    if (secretKey.test(key) || typeof raw !== "string") continue;
    const cur = current(key);
    if (cur === raw) { imported[key] = raw; continue; }
    if (cur === (defaults[key] ?? "") || cur === imported[key] || (key === "timezone" && imported[key] === undefined)) { apply(key, raw); imported[key] = raw; counts.settings++; }
  }
  // Server prefs.workWindow adopts only over a still-default local window
  // (flat work* settings above already applied win field by field).
  if (data.prefs?.workWindow && typeof data.prefs.workWindow === "object" &&
      JSON.stringify(normalizeWorkWindow(st.prefs.workWindow, todayStr(st.settings.TIMEZONE || undefined))) === JSON.stringify(DEFAULT_WORK_WINDOW)) {
    const incoming = normalizeWorkWindow(data.prefs.workWindow, todayStr(st.settings.TIMEZONE || undefined));
    if (JSON.stringify(incoming) !== JSON.stringify(DEFAULT_WORK_WINDOW)) {
      st.prefs.workWindow = incoming;
      Object.assign(st.settings, workWindowToSettings(incoming, todayStr(st.settings.TIMEZONE || undefined)));
      (st.prefsFieldUpdatedAt ??= {}).workWindow = new Date().toISOString();
      counts.settings++;
    }
  }
  const paused = data.prefs?.pausedUntil;
  if (typeof paused === "string" && paused > new Date().toISOString() && !st.prefs.pausedUntil) {
    st.prefs.pausedUntil = paused; counts.settings++;
  }
  // Non-secret AI/Drive config: fill only when the device has none. Any
  // apiKey/clientSecret a server might send is ignored by construction.
  if (data.ai?.baseUrl && !st.ai.baseUrl) { st.ai.baseUrl = String(data.ai.baseUrl); counts.settings++; }
  if (data.ai?.model && !st.ai.model) { st.ai.model = String(data.ai.model); counts.settings++; }
  if (data.drive?.clientId && typeof localStorage !== "undefined" && !localStorage.getItem("oc-drive-client"))
    try { localStorage.setItem("oc-drive-client", String(data.drive.clientId)); } catch { /* storage full/blocked */ }
  save(); return counts;
}

/** One-time migration: pull the whole server vault into standalone mode. */
export async function importFromServer(cfg: ServerSyncConfig) {
  const list = await serverFetch(cfg, "/vault-sync/list") as { files: { path: string; hash: string }[] };
  const files: { path: string; content: string }[] = [];
  for (const f of list.files) {
    const got = await serverFetch(cfg, `/vault-sync/file?path=${encodeURIComponent(f.path)}`) as { contentBase64: string };
    files.push({ path: f.path, content: b64decode(got.contentBase64) });
  }
  const result = importVaultFiles(files);
  // Habits/health/settings ride along. New servers expose one export read;
  // older servers fall back to the existing views (recent habit days only).
  let migration: MigrationCounts = { habits: 0, habitDays: 0, healthDays: 0, settings: 0 };
  try {
    migration = mergeMigration(await serverFetch(cfg, "/migration/export") as MigrationData);
  } catch {
    const [habits, health, prefs, settings] = await Promise.all([
      serverFetch(cfg, "/habits").catch(() => ({ habits: [] })) as Promise<{ habits: Record<string, unknown>[] }>,
      serverFetch(cfg, "/health").catch(() => ({ health: { days: [] } })) as Promise<{ health: { days: Record<string, unknown>[] } }>,
      serverFetch(cfg, "/prefs").catch(() => ({})) as Promise<Record<string, unknown>>,
      serverFetch(cfg, "/settings").catch(() => ({ groups: [] })) as Promise<{ groups: { items: { key: string; value: string }[] }[] }>,
    ]);
    const flat: Record<string, string> = {};
    for (const g of settings.groups ?? []) for (const i of g.items ?? []) flat[i.key] = i.value;
    migration = mergeMigration({
      habits: (habits.habits ?? []).map((h) => ({ id: String(h.id), name: String(h.name),
        template: (h.template as string | null) ?? null, config: h.config as Record<string, unknown>,
        createdAt: h.createdAt as string,
        days: Object.fromEntries(((h.last7 as { date: string; value: number }[]) ?? []).filter((d) => d.value > 0).map((d) => [d.date, d.value])) })),
      health: (health.health?.days ?? []) as never, prefs, settings: flat,
    });
  }
  const st = load(); st.sync.server.lastSyncAt = new Date().toISOString(); st.sync.server.lastError = null;
  // Base = the server's SHA-256 per file, so the next sync can tell who moved.
  st.sync.server.hashes = Object.fromEntries(list.files.filter((f) => isSha256(f.hash)).map((f) => [f.path, f.hash]));
  save();
  return { ...result, ...migration };
}
/** Two-way sync with the server vault; diverged files keep a conflict copy note. */
export async function syncServer(cfg: ServerSyncConfig): Promise<{ pushed: number; pulled: number; conflicts: string[] }> {
  const st = load();
  try {
    const list = await serverFetch(cfg, "/vault-sync/list") as { files: { path: string; hash: string }[] };
    const remote = new Map(list.files.map((f) => [f.path, f.hash]));
    const localFiles = vaultFiles(); const conflicts: string[] = []; let pushed = 0, pulled = 0;
    const pull: { path: string; content: string }[] = [];
    const nextBase: Record<string, string> = {};
    const fetchFile = async (path: string) =>
      b64decode((await serverFetch(cfg, `/vault-sync/file?path=${encodeURIComponent(path)}`) as { contentBase64: string }).contentBase64);
    const pushFile = async (path: string, content: string, baseHash: string | null) => {
      await serverFetch(cfg, "/vault-sync/file", { method: "PUT", body: JSON.stringify({ path, contentBase64: b64encode(content), baseHash }) });
      pushed++;
    };
    for (const f of localFiles) {
      const localHash = checksum(f.content); // SHA-256 hex, same as the server's
      const rawBase = st.sync.server.hashes[f.path];
      const base = isSha256(rawBase) ? rawBase : undefined; // legacy hash = unknown base
      const remoteHash = remote.get(f.path);
      remote.delete(f.path);
      if (remoteHash === localHash) { nextBase[f.path] = localHash; continue; } // identical (or both absent handled below)
      const localChanged = base !== undefined && base !== localHash;
      const remoteChanged = remoteHash !== undefined && base !== undefined && base !== remoteHash;
      if (remoteHash !== undefined && (base === undefined || (localChanged && remoteChanged))) {
        // Diverged (or no trustworthy base): keep the server version as a
        // conflict copy NOTE (never merged into the project), then push local.
        conflicts.push(f.path);
        addConflictNote(f.path, await fetchFile(f.path), `Conflict copy: ${f.path}`);
        await pushFile(f.path, f.content, remoteHash);
        nextBase[f.path] = localHash;
      } else if (remoteChanged) {
        pull.push({ path: f.path, content: await fetchFile(f.path) }); pulled++;
        nextBase[f.path] = remoteHash!;
      } else if (localChanged || remoteHash === undefined) {
        await pushFile(f.path, f.content, remoteHash ?? null);
        nextBase[f.path] = localHash;
      } else nextBase[f.path] = localHash;
    }
    for (const [path, remoteHash] of remote) { // new on server only
      if (tombstoneFor("note", { path }) || tombstoneFor("project", { path })) {
        nextBase[path] = remoteHash; // deleted here: remember the base, don't resurrect
        continue;
      }
      pull.push({ path, content: await fetchFile(path) }); pulled++;
      nextBase[path] = remoteHash;
    }
    if (pull.length) importVaultFiles(pull);
    st.sync.server.hashes = nextBase;
    st.sync.server.lastSyncAt = new Date().toISOString(); st.sync.server.lastError = null; save();
    return { pushed, pulled, conflicts };
  } catch (e) { st.sync.server.lastError = e instanceof Error ? e.message : String(e); save(); throw e; }
}
export { replaceState };
