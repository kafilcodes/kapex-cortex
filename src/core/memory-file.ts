import { readFileSync, rmSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { atomicWriteIfChanged } from "../util/atomic.ts";
import { autoMemory } from "./home.ts";
import { canonical, inside } from "./inside.ts";

/**
 * The only files a memory check may change, worked out again each time one is written (v4.6.2).
 * Allowed: this project's own memory files (CLAUDE.md, CLAUDE.local.md, AGENTS.md, .claude/CLAUDE.md, .claude/rules)
 * and the notes in Claude Code's memory folder for this project. The name has to be one of those, and the file it
 * really is, every link followed, has to be a .md file in the same place. So CLAUDE.md may be a link to AGENTS.md or
 * docs/claude.md, never to a git hook, to your home folder, or to another project.
 */
const NAMES = /^(?:CLAUDE(?:\.local)?\.md|AGENTS\.md|\.claude\/CLAUDE\.md|\.claude\/rules\/(?:[^/]+\/)*[^/]+\.md)$/;

/** What `path` is called from `root`, however the way there is spelled (/tmp or /private/tmp, C:\Users or an 8.3 name). */
function named(root: string, path: string): string | null {
  const r = canonical(root), f = resolve(path);
  if (!r) return null;
  for (let d = dirname(f); ; d = dirname(d)) {
    if (canonical(d) === r) return relative(d, f).replace(/\\/g, "/");
    if (d === dirname(d)) return null;
  }
}

/** The file on disk to read or write for this memory file, links followed; null when it isn't one a check may touch. */
export function memoryFile(root: string, path: unknown): string | null {
  if (typeof path !== "string" || !path || path.includes("\0")) return null;
  const real = canonical(path);
  if (!real || !/\.md$/i.test(real)) return null;
  const name = named(root, path);
  if (name && NAMES.test(name)) { const at = inside(root, path); return at && !/^\.git(?:\/|$)/i.test(at) ? real : null; }
  const mem = autoMemory(root);
  const note = mem.theirs ? null : named(mem.dir, path);
  return note && /^[^/]+\.md$/.test(note) && inside(mem.dir, path) ? real : null;
}

/** Why a file was left alone, for the person reading. */
export const notOurs = (label: string): string => `${label} leads to a file that isn't one of this project's memory files, so Cortex doesn't touch it. Nothing was changed.`;

/** Write (or, with null, remove) one memory file. The path is worked out again here, at the last moment. */
export function putMemoryFile(root: string, path: string, data: string | null): void {
  const at = memoryFile(root, path);
  if (!at) throw Object.assign(new Error(`refused: ${path}`), { code: "outside the project" });
  if (data === null) rmSync(at, { force: true });
  else atomicWriteIfChanged(at, data);
}
export const readMemoryFile = (root: string, path: string): Buffer | null => { const at = memoryFile(root, path); try { return at ? readFileSync(at) : null; } catch { return null; } };
