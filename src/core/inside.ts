import { lstatSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";

/**
 * Where a path really leads (v4.6.2). Before Cortex writes to a path it did not work out itself, it asks where that
 * path ends up: every link followed, every ".." resolved, on the disk as it is now.
 */

/** The real path, every link followed. For a file that isn't there yet: its nearest real folder, then the rest.
 * Null when part of it is a link that leads nowhere (or in a circle): nobody can say where a write would land. */
export function canonical(path: string): string | null {
  const rest: string[] = [];
  for (let at = resolve(path); ;) {
    try { return join(realpathSync.native(at), ...rest.reverse()); } catch { /* not there, or a link to nothing */ }
    try { lstatSync(at); return null; } catch { /* really not there */ }
    const up = dirname(at);
    if (up === at) return null;
    rest.push(basename(at));
    at = up;
  }
}

/** The path inside `root` that `path` really is ("rules/a.md", always with "/"), or null when it leads outside it. */
export function inside(root: string, path: string): string | null {
  const r = canonical(root), f = canonical(path);
  if (!r || !f) return null;
  const base = r.endsWith(sep) ? r : r + sep;
  return f.startsWith(base) ? f.slice(base.length).split(sep).join("/") : null;
}
