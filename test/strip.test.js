import './lib/home.js';
// The public repository names no tracker id and no local path.
//
// The ids come from a list read at run time, never written in this file: the file `REPO_GATES_STRIP_IDS` names (one id per
// line), and the ids of `.beads/issues.jsonl` when this checkout has one. On top of the list, any token shaped like an id
// (`rg-` and three or more letters or digits, not followed by `-`) is a hit, so an id missing from the list is still caught.
// A temp-directory prefix such as `rg-test-<pid>-` ends in `-`, so it is not one.
//
// What it does not catch: an id followed by `-` (a prefix such as `rg-xyz-bd-` passes), an id in upper case, a path under
// `/home/` that starts with a capital, an address without a dot (`a@localhost`), a home-relative path (`~/`) or a Windows path,
// an id in a file name (only file text is scanned), a tracker with another shape, an untracked file, and anything under
// `docs/` or `.beads/`. It guards the shape of an id and three kinds of local path. It does not guard private names.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// `docs/` and `.beads/` are the project's own record and name its ids by design.
const EXEMPT = /^(docs|\.beads)\//;
const ID_SHAPE = /(?<![\w-])rg-[a-z0-9]{3,}(?:\.\d+)?(?![\w-])/g;
const LOCAL_PATH = [/\/Users\//, /\/home\/[a-z]/, /\/private\/tmp/];
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/;

/** The ids to forbid by name: one per line from the file REPO_GATES_STRIP_IDS names, and the board file's ids when there is one. */
function listedIds(root = ROOT, env = process.env) {
	const ids = new Set();
	const named = env.REPO_GATES_STRIP_IDS;
	if (named) for (const line of readFileSync(named, 'utf8').split('\n')) if (line.trim()) ids.add(line.trim());
	const board = join(root, '.beads', 'issues.jsonl');
	if (existsSync(board)) {
		for (const line of readFileSync(board, 'utf8').split('\n')) {
			const id = /"id":"([^"]+)"/.exec(line)?.[1];
			if (id) ids.add(id);
		}
	}
	return ids;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** What one file's text names that the public repository must not: an id, a local path, an e-mail address. */
function problems(text, ids) {
	const found = [];
	const listed = ids.size ? new RegExp(`(?<![\\w-])(?:${[...ids].map(escapeRe).join('|')})(?![\\w-])`, 'g') : null;
	text.split('\n').forEach((line, i) => {
		const hit = [...line.matchAll(ID_SHAPE)].map((m) => m[0]);
		if (listed) hit.push(...[...line.matchAll(listed)].map((m) => m[0]));
		for (const re of LOCAL_PATH) if (re.test(line)) hit.push(`a local path (${re.source})`);
		if (EMAIL.test(line)) hit.push('an e-mail address');
		if (hit.length) found.push(`${i + 1}: ${[...new Set(hit)].join(', ')}`);
	});
	return found;
}

function trackedText(t) {
	let names;
	try {
		names = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\0').filter(Boolean);
	} catch {
		return t.skip('not a git checkout: no tracked files to scan');
	}
	const files = [];
	for (const f of names) {
		if (EXEMPT.test(f)) continue;
		let text;
		try { text = readFileSync(join(ROOT, f), 'utf8'); } catch { continue; }
		if (text.includes('\0')) continue;
		files.push([f, text]);
	}
	return files;
}

test('no tracked file outside docs/ names a tracker id, a local path or an e-mail address', (t) => {
	const files = trackedText(t);
	if (!Array.isArray(files)) return;
	const ids = listedIds();
	const hits = files.flatMap(([f, text]) => problems(text, ids).map((p) => `${f}:${p}`));
	console.log(`strip: ${files.length} tracked files scanned, ${ids.size} listed ids, plus the id shape`);
	assert.deepEqual(hits, [], `a tracker id, a local path or an address is in a tracked file:\n${hits.join('\n')}`);
});

test('the check can go red: a planted id, a listed id, a local path and an address are each found', () => {
	const shaped = ['rg', 'a1b'].join('-');
	assert.equal(problems(`see ${shaped} for why\n`, new Set()).length, 1, 'an id-shaped token');
	assert.equal(problems(`see ${shaped}.2 for why\n`, new Set()).length, 1, 'an id with a child number');
	assert.equal(problems('see lane-9z for why\n', new Set(['lane-9z'])).length, 1, 'an id only the list names');
	assert.equal(problems('at ' + ['', 'Users', 'someone', 'repo'].join('/') + '\n', new Set()).length, 1, 'a home path on macOS');
	assert.equal(problems('at ' + ['', 'home', 'someone', 'repo'].join('/') + '\n', new Set()).length, 1, 'a home path on Linux');
	assert.equal(problems('at ' + ['', 'private', 'tmp', 'x'].join('/') + '\n', new Set()).length, 1, 'a temp path on macOS');
	assert.equal(problems('mail someone' + '@' + 'example.com\n', new Set()).length, 1, 'an address');
});

test('the check stays quiet on what is not an id or a path: a temp-directory prefix, a version, a host path, a word', () => {
	for (const ok of ['mkdtempSync(join(tmpdir(), \'rg-ai-bd-\'))', 'rg-test-<pid>-*', 'pnpm@10.0.0', 'lefthook@2.1.12', 'a word that ends in home', 'import \'./lib/home.js\'', 'the organisation-chart', 'docs/reviews/ in the host']) {
		assert.deepEqual(problems(`${ok}\n`, new Set()), [], ok);
	}
});
