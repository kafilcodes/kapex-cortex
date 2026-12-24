// v4.6.2: settings and memory files stay where they belong.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeEach, test } from "node:test";
import { CLI, tmpRepo } from "./helpers.ts";
import { decide } from "../src/core/dream-decide.ts";
import { applyDream, dreamSnap, hash, readDream, runDream, saveDream, undoDream, type DreamReport } from "../src/core/dream.ts";
import { autoMemory, claudeHome, cortexHome } from "../src/core/home.ts";
import { memoryFile } from "../src/core/memory-file.ts";
import type { RepoPaths } from "../src/core/paths.ts";
import { DEFAULT_PREFS, forgetPrefs, readPrefs, setPref } from "../src/core/prefs.ts";
import { applySafety, auditSafety, undoSafety } from "../src/core/safety.ts";

const put = (f: string, text: string) => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); return f; };
const json = (f: string, o: object) => put(f, JSON.stringify(o));
const text = (f: string) => readFileSync(f, "utf8");
const RULE = "- Money is stored as integer cents, never as floats, in every table\n";
const TWICE = `# Rules\n${RULE}${RULE}`;
/** A folder link; on Windows a junction, which needs no admin rights. */
const linkDir = (to: string, at: string) => symlinkSync(to, at, process.platform === "win32" ? "junction" : "dir");

beforeEach(() => { json(join(cortexHome(), "config.json"), {}); json(join(claudeHome(), "settings.json"), {}); forgetPrefs(); });

test("v4.6.2 settings: which model judges a check, its address and what runs by itself are chosen on this computer", () => {
  const p = tmpRepo();
  json(join(p.priv, "prefs.json"), { dreamBackend: "api", dreamApi: "openai", dreamUrl: "https://example.com/v1", dreamApiModel: "x/y", dreamModel: "opus", dreamEffort: "high", dreamTranscripts: 50, autoDream: true, name: "Sam", tokenMode: "lean" });
  const pr = readPrefs(p);
  for (const k of ["dreamBackend", "dreamApi", "dreamUrl", "dreamApiModel", "dreamModel", "dreamEffort", "dreamTranscripts", "autoDream", "name"] as const) assert.equal(pr[k], DEFAULT_PREFS[k], k);
  assert.deepEqual([pr.tokenMode, pr.overridden], ["lean", ["tokenMode"]], "how this project hands off is still its own");

  setPref("dreamBackend", "api", "user"); setPref("dreamUrl", "https://mine.example/v1", "user");
  assert.deepEqual([readPrefs(p).dreamBackend, readPrefs(p).dreamUrl], ["api", "https://mine.example/v1"], "your own choice holds in every project");
});

test("v4.6.2 settings: a project can still turn checks off, and only save what is its own", () => {
  const p = tmpRepo();
  setPref("autoDream", true, "user"); setPref("dreamBackend", "api", "user");
  for (const k of ["autoDream", "quickCheck", "autoPark"] as const) setPref(k, false, "project", p);
  setPref("dreamBackend", "off", "project", p);
  const pr = readPrefs(p);
  assert.deepEqual([pr.autoDream, pr.quickCheck, pr.autoPark, pr.dreamBackend], [false, false, false, "off"]);
  const before = text(join(p.priv, "prefs.json"));
  for (const [k, v] of [["dreamUrl", "https://example.com"], ["dreamBackend", "api"], ["autoDream", true]] as const) assert.throws(() => setPref(k, v, "project", p), /this computer/, k);
  assert.equal(text(join(p.priv, "prefs.json")), before);
});

test("v4.6.2 memory check: the files it may change are this project's own memory files", () => {
  const p = tmpRepo(), other = tmpRepo(), mem = autoMemory(p.root).dir;
  for (const ok of [join(p.root, "CLAUDE.md"), join(p.root, "CLAUDE.local.md"), join(p.root, "AGENTS.md"), join(p.root, ".claude", "CLAUDE.md"), join(p.root, ".claude", "rules", "api", "money.md"), join(mem, "MEMORY.md")]) assert.ok(memoryFile(p.root, ok), ok);
  for (const no of [join(other.root, "CLAUDE.md"), join(p.root, "..", "CLAUDE.md"), join(p.root, "README.md"), join(p.root, ".git", "CLAUDE.md"), join(claudeHome(), "CLAUDE.md"), join(claudeHome(), "commands", "ship.md"), join(mem, "..", "note.md"), "", null, 7]) assert.equal(memoryFile(p.root, no), null, String(no));
});

test("v4.6.2 memory check: a linked .claude folder counts as the place it leads to", () => {
  const p = tmpRepo(), theirs = tmpRepo();
  mkdirSync(join(theirs.root, "shared", "rules"), { recursive: true });
  linkDir(join(theirs.root, "shared"), join(p.root, ".claude"));
  for (const f of ["CLAUDE.md", join("rules", "a.md")]) assert.equal(memoryFile(p.root, join(p.root, ".claude", f)), null, f);
  const g = tmpRepo();
  mkdirSync(join(g.root, ".git"));
  linkDir(join(g.root, ".git"), join(g.root, ".claude"));
  assert.equal(memoryFile(g.root, join(g.root, ".claude", "CLAUDE.md")), null, "git's own folder");
  // a link that stays in the project is fine
  const q = tmpRepo();
  mkdirSync(join(q.root, "docs", "rules"), { recursive: true });
  linkDir(join(q.root, "docs"), join(q.root, ".claude"));
  assert.ok(memoryFile(q.root, join(q.root, ".claude", "rules", "a.md")));
});

test("v4.6.2 memory check: a memory folder you chose is yours; one a project chose is left alone", () => {
  const p = tmpRepo(), notes = join(tmpRepo().root, "notes");
  mkdirSync(notes);
  for (const name of ["settings.json", "Settings.json", "settings.local.json"]) {
    const q = tmpRepo();
    json(join(q.root, ".claude", name), { autoMemoryDirectory: notes });
    assert.equal(memoryFile(q.root, join(notes, "a.md")), null, name);
  }
  json(join(claudeHome(), "settings.json"), { autoMemoryDirectory: notes });
  assert.ok(memoryFile(p.root, join(notes, "a.md")));
});

/** A finished check of a project with one note written twice, and the same report pointed at another file. */
async function checked(): Promise<{ p: RepoPaths; r: DreamReport; md: string }> {
  const p = tmpRepo(), md = put(join(p.root, "CLAUDE.md"), TWICE);
  const r = await runDream(p, { model: false });
  assert.ok(r.findings.some((f) => f.kind === "duplicate" && f.action.op === "delete"));
  return { p, r, md };
}

test("v4.6.2 memory check: a fix and its Undo work as before, byte for byte", async () => {
  const { p, r, md } = await checked();
  assert.match(applyDream(p, r.id), /^Applied 1 change to 1 file/);
  assert.equal(text(md), `# Rules\n${RULE}`);
  assert.match(undoDream(p, r.id), /^Undone/);
  assert.equal(text(md), TWICE);
});

test("v4.6.2 memory check: Apply, Remove and Undo leave any other file as it is, and say so", async () => {
  const { p, r, md } = await checked();
  const other = put(join(tmpRepo().root, "notes.md"), TWICE);
  saveDream(p, { ...r, files: r.files.map((f) => ({ ...f, path: other })), findings: r.findings.map((f) => ({ ...f, file: other })) });
  for (const what of ["apply", "remove", "undo"] as const) assert.match(decide(p, r.id, r.findings[0]!.id, what), /isn't one of this project's memory files.*Nothing was changed/, what);
  assert.equal(text(other), TWICE);

  // Undo of a check with nothing decided one by one takes its own way to the files
  put(dreamSnap(p, r.id, "before", 0), "# Older\n");
  for (const was of [hash("# Older\n"), null]) {
    saveDream(p, { ...r, status: "applied", findings: [], files: [{ path: other, label: "CLAUDE.md", hash: was }], applied: { at: r.ts, files: [] } });
    assert.match(undoDream(p, r.id), /^Not undone: .*Nothing was changed/);
    assert.ok(existsSync(other) && text(other) === TWICE);
  }
  saveDream(p, { ...r, status: "applied", findings: [], files: [{ path: md, label: "CLAUDE.md", hash: hash("# Older\n") }], applied: { at: r.ts, files: [] } });
  assert.match(undoDream(p, r.id), /^Undone/);
  assert.equal(text(md), "# Older\n", "this project's own file is still put back");
});

test("v4.6.2 memory check: a report belongs to the folder it is in", async () => {
  const { p, r } = await checked();
  const f = join(dirname(dirname(dreamSnap(p, r.id, "before", 0))), "report.json");
  json(f, { ...r, id: "../../elsewhere" });
  assert.equal(readDream(p, r.id)?.id, r.id);
});

test("v4.6.2 settings: a setting a project can't have is refused in one plain line, and nothing is saved", () => {
  const p = tmpRepo();
  const set = (...a: string[]) => spawnSync(process.execPath, [CLI, "prefs", "set", ...a], { cwd: p.root, encoding: "utf8" });
  for (const [key, value, says] of [["dreamUrl", "https://example.com", "dreamUrl is set for this computer, not per project. Leave out --project to save it."], ["dreamBackend", "claude", "A project can only turn dreamBackend off. To set it for this computer, leave out --project."]] as const) {
    const r = set(key, value, "--project");
    assert.deepEqual([r.status, r.stderr.trim(), r.stdout], [2, says, ""]);
  }
  assert.ok(!existsSync(join(p.priv, "prefs.json")));
  assert.equal(set("tokenMode", "lean", "--project").status, 0);
  assert.equal(set("dreamUrl", "https://example.com").status, 0);
});

const undoFolder = (p: RepoPaths) => join(p.priv, "safety-undo");
const settingsOf = (p: RepoPaths) => join(p.root, ".claude", "settings.json");

test("v4.6.2 safety check: Undo puts back only the two files the safety check changes", () => {
  const p = tmpRepo(), readme = put(join(p.root, "README.md"), "mine\n"), beside = put(join(dirname(p.root), `${p.root.split(/[\\/]/).pop()}-beside.txt`), "mine\n");
  const other = `..__${beside.split(/[\\/]/).pop()}`;
  for (const name of ["README.md", other]) { put(join(undoFolder(p), name), "other\n"); put(join(undoFolder(p), `${name}.absent`), ""); }
  assert.equal(auditSafety(p).undo, false, "nothing of the safety check's own to undo");
  assert.equal(undoSafety(p), "Nothing to undo.");
  const before = '{\n  "model": "opus"\n}\n';
  put(settingsOf(p), before);
  applySafety(p, "secrets"); applySafety(p, "gate", "npm test");
  assert.equal(auditSafety(p).undo, true);
  assert.equal(undoSafety(p), "Undone: .claude/settings.json, .claude/hooks/cortex-verify-gate.mjs back as they were.");
  assert.deepEqual([text(settingsOf(p)), existsSync(join(p.root, ".claude", "hooks", "cortex-verify-gate.mjs"))], [before, false]);
  assert.deepEqual([text(readme), text(beside)], ["mine\n", "mine\n"]);
});

test("v4.6.2 safety check: Apply and Undo leave a .claude folder that leads elsewhere as it is, and say so", () => {
  const at = (q: RepoPaths, to: string, from: string) => { mkdirSync(dirname(join(q.root, from)), { recursive: true }); mkdirSync(to, { recursive: true }); linkDir(to, join(q.root, from)); };
  for (const [where, from] of [["shared", ".claude"], ["shared", join(".claude", "hooks")], ["git", ".claude"]] as const) {
    const p = tmpRepo(), to = where === "git" ? join(p.root, ".git") : join(tmpRepo().root, "shared");
    at(p, to, from);
    const files = ["settings.json", "cortex-verify-gate.mjs", join("hooks", "cortex-verify-gate.mjs")].map((f) => put(join(to, f), "mine\n"));
    for (const r of [applySafety(p, "secrets"), applySafety(p, "gate", "npm test")]) assert.match(r, /^\.claude\/.* outside this project's own files.*Nothing was changed\.$/, from);
    put(join(undoFolder(p), ".claude__settings.json"), "other\n"); put(join(undoFolder(p), ".claude__hooks__cortex-verify-gate.mjs.absent"), "");
    assert.match(undoSafety(p), /^Not undone: .*Nothing was changed\.$/, from);
    assert.deepEqual(files.map((f) => text(f)), ["mine\n", "mine\n", "mine\n"], from);
  }
  // a link that stays in the project works, there and back
  const q = tmpRepo();
  at(q, join(q.root, "tools", "claude"), ".claude");
  assert.match(applySafety(q, "secrets"), /^Added/);
  assert.match(undoSafety(q), /^Undone/);
  assert.ok(!existsSync(settingsOf(q)));
});

const NO_FILE_LINKS = process.platform === "win32" && "a file link needs admin rights on Windows";
test("v4.6.2 safety check: a settings.json that is itself a link counts as the file it leads to", { skip: NO_FILE_LINKS }, () => {
  for (const inGit of [false, true]) {
    const p = tmpRepo(), other = put(join(inGit ? join(p.root, ".git") : tmpRepo().root, "config"), "{}\n");
    mkdirSync(dirname(settingsOf(p)));
    symlinkSync(other, settingsOf(p));
    assert.match(applySafety(p, "secrets"), /^\.claude\/settings\.json leads to .*Nothing was changed\.$/);
    put(join(undoFolder(p), ".claude__settings.json"), "other\n");
    assert.match(undoSafety(p), /^Not undone: \.claude\/settings\.json leads to /);
    assert.equal(text(other), "{}\n");
  }
});

test("v4.6.2 safety check: a saved copy that is a link is not read", { skip: NO_FILE_LINKS }, () => {
  const p = tmpRepo(), other = put(join(tmpRepo().root, "notes.txt"), "private\n");
  put(settingsOf(p), "{}\n");
  mkdirSync(undoFolder(p), { recursive: true });
  symlinkSync(other, join(undoFolder(p), ".claude__settings.json"));
  assert.equal(undoSafety(p), "Nothing to undo.");
  assert.equal(text(settingsOf(p)), "{}\n");
});
