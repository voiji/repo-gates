// Where a test finds a package or binary it does not ship: repo-gates' own
// node_modules (npm install), and nowhere else. A found result names the
// node_modules directory to lend to a scratch host; a missing one carries a skip
// reason naming what is missing and where it looked.
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** The node_modules directories to look in: repo-gates' own, the only one. */
export function moduleRoots() {
	return [join(ROOT, 'node_modules')];
}

/**
 * The first node_modules directory (of `roots`) holding every path in `needs` (relative to
 * it, e.g. 'lefthook/bin/index.js', '.bin/vitest'). `dir` is that directory, or
 * null with `skip` naming where it looked; `skip` is false when found, so the
 * result drops straight into `{ skip }`.
 */
export function borrow(needs, roots = moduleRoots()) {
	const dir = roots.find((r) => needs.every((n) => existsSync(join(r, n))));
	if (dir) return { dir, skip: false };
	return { dir: null, skip: `no ${needs.join(' + ')} under ${roots.join(' or ')} (run npm install in repo-gates)` };
}
