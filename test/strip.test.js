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
// `docs/` or `.beads/`. It guards the shape of an id and three kinds of local path.
//
// Private names (other projects, an employer, directory names of a machine) are never written in the repository, so no list of
// them lives here. When a terms file is present, a second test guards them: the file `REPO_GATES_STRIP_TERMS` names, or else
// `.strip-terms` at the repository root (one term per line, blank lines and lines that start with `#` ignored; the file is
// ignored by git and must never be committed). A term is a case-insensitive substring of a tracked file's text or path, and the
// report names the file, the line and the position of the term in the list, never the term. No path is exempt, docs/ included. It does not catch a name split
// across lines, a name in another spelling, a name in the text of a file that holds a NUL byte (binary, UTF-16: only its path is
// checked), git history, commit messages, untracked files, and any name at all when no terms file
// is present (the test is then skipped). A terms file with no term fails, because it guards nothing.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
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

/** The terms from a terms file's text: one per line, blank lines and `#` lines ignored. */
function parseTerms(text) {
	return text
		.split('\n')
		.map((l) => l.trim())
		.filter((l) => l && !l.startsWith('#'));
}

/** The terms file to read: the one REPO_GATES_STRIP_TERMS names, else `.strip-terms` at the root when it exists, else null. */
function termsFile(root = ROOT, env = process.env) {
	if (env.REPO_GATES_STRIP_TERMS) return env.REPO_GATES_STRIP_TERMS;
	const local = join(root, '.strip-terms');
	return existsSync(local) ? local : null;
}

/** One case-insensitive pattern per term. Matching and masking both use it, so they cannot disagree on case folding. */
const termRe = (term, flags = 'iu') => new RegExp(escapeRe(term), flags);

/** The path with each term replaced by `[term N]`, longest term first in one pass, so that no part of a longer term stays. */
function maskTerms(path, terms) {
	const order = terms.map((term, i) => [term, i]).sort((a, b) => b[0].length - a[0].length);
	const all = new RegExp(order.map(([term]) => `(${escapeRe(term)})`).join('|'), 'giu');
	return path.replace(all, (...groups) => `[term ${order[groups.slice(1, order.length + 1).findIndex((g) => g !== undefined)][1] + 1}]`);
}

/** Where a file's path or text names a term, as `path: term N` and `line: term N`. The term itself is never in the report. */
function termProblems(file, text, terms) {
	const found = [];
	const res = terms.map((term) => termRe(term));
	const at = (s) => res.flatMap((re, i) => (re.test(s) ? [`term ${i + 1}`] : []));
	const inPath = at(file);
	if (inPath.length) found.push(`${maskTerms(file, terms)}: path names ${inPath.join(', ')}`);
	text.split('\n').forEach((line, i) => {
		const hit = at(line);
		if (hit.length) found.push(`${maskTerms(file, terms)}:${i + 1}: ${hit.join(', ')}`);
	});
	return found;
}

/** Tracked text files as [path, text], with `.names` holding every tracked path. `exempt: false` keeps docs/ and .beads/. */
function trackedText(t, { exempt = true, root = ROOT } = {}) {
	let names;
	try {
		names = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
			.split('\0')
			.filter(Boolean);
	} catch {
		return t.skip('not a git checkout: no tracked files to scan');
	}
	const files = [];
	for (const f of names) {
		if (exempt && EXEMPT.test(f)) continue;
		let text;
		try {
			text = readFileSync(join(root, f), 'utf8');
		} catch {
			continue;
		}
		if (text.includes('\0')) continue;
		files.push([f, text]);
	}
	files.names = names;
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
	for (const ok of [
		"mkdtempSync(join(tmpdir(), 'rg-ai-bd-'))",
		'rg-test-<pid>-*',
		'pnpm@10.0.0',
		'lefthook@2.1.12',
		'a word that ends in home',
		"import './lib/home.js'",
		'the organisation-chart',
		'docs/reviews/ in the host',
	]) {
		assert.deepEqual(problems(`${ok}\n`, new Set()), [], ok);
	}
});

const TERMS_SKIP = 'no terms file: set REPO_GATES_STRIP_TERMS to a file of private names (one per line), or keep one at .strip-terms in the repository root';

/** Every hit of a term in the tracked files of `root`, paths and text. Unlike the id check, no path is exempt: whatever is
 * tracked here is public. Returns undefined when `root` is not a git checkout (the test is then skipped). */
function termHits(t, terms, root = ROOT) {
	const files = trackedText(t, { exempt: false, root });
	if (!Array.isArray(files)) return undefined;
	const text = new Map(files);
	return { files, hits: files.names.flatMap((f) => termProblems(f, text.get(f) ?? '', terms)) };
}

test('no tracked file or path names a private term from the terms file', { skip: termsFile() ? false : TERMS_SKIP }, (t) => {
	const terms = parseTerms(readFileSync(termsFile(), 'utf8'));
	assert.ok(terms.length > 0, 'the terms file lists no term (empty, or only comments): a check against 0 terms guards nothing');
	const r = termHits(t, terms);
	if (!r) return;
	console.log(`strip: ${r.files.names.length} tracked paths and ${r.files.length} files checked against ${terms.length} terms`);
	assert.deepEqual(r.hits, [], `a private term is in a tracked file (the terms file lists them by position):\n${r.hits.join('\n')}`);
});

test('the terms check reads every tracked file, docs/ and .beads/ included: a planted term there is found', (t) => {
	const dir = mkdtempSync(join(tmpdir(), 'rg-strip-terms-'));
	try {
		execFileSync('git', ['init', '-q'], { cwd: dir });
		mkdirSync(join(dir, 'docs'));
		mkdirSync(join(dir, '.beads'));
		writeFileSync(join(dir, 'docs', 'n.md'), 'a zorblax here\n');
		writeFileSync(join(dir, '.beads', 'x.md'), 'zorblax\n');
		writeFileSync(join(dir, 'clean.md'), 'nothing\n');
		execFileSync('git', ['add', '.'], { cwd: dir });
		const r = termHits(t, ['zorblax'], dir);
		assert.deepEqual(r.hits.sort(), ['.beads/x.md:1: term 1', 'docs/n.md:1: term 1']);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test('no terms file is tracked: a committed terms file is itself the leak', (t) => {
	const files = trackedText(t);
	if (!Array.isArray(files)) return;
	assert.ok(!files.names.includes('.strip-terms'), 'a tracked .strip-terms is itself the leak: remove it from git, it is ignored on purpose');
});

test('the terms matcher: text, path, case, comments, no exempt path, and a report that never prints the term', () => {
	const terms = parseTerms('# private names\n\nzorblax\n  \n# another\nQuuxel\n');
	assert.deepEqual(terms, ['zorblax', 'Quuxel'], 'comment and blank lines are ignored');
	assert.deepEqual(termProblems('lib/a.js', 'one\nuse zorblax here\n', terms), ['lib/a.js:2: term 1'], 'a hit in text');
	assert.deepEqual(termProblems('lib/quuxel-helper.js', 'clean\n', terms), ['lib/[term 2]-helper.js: path names term 2'], 'a hit in a path, the term masked');
	assert.deepEqual(termProblems('lib/a.js', 'ZORBLAX and quUXEL\n', terms), ['lib/a.js:1: term 1, term 2'], 'case-insensitive');
	// Unlike ids, no path is exempt: whatever is tracked here is public, a docs/ folder included.
	assert.deepEqual(termProblems('docs/n.md', 'zorblax\n', terms), ['docs/n.md:1: term 1'], 'docs/ is checked too');
	assert.equal(maskTerms('lib/abcd.md', ['ab', 'abc']), 'lib/[term 2]d.md', 'overlapping terms: the longest is masked whole');
	assert.deepEqual(termProblems('\u212Ailo.md', '', ['kilo']), ['[term 1].md: path names term 1'], 'match and mask fold case the same way');
	const report = termProblems('lib/a.js', 'zorblax\n', terms).join('\n');
	assert.match(report, /term 1/);
	assert.doesNotMatch(report, /zorblax/i, 'the report names the position, not the term');
	assert.doesNotMatch(termProblems('docs/ZORBLAX/zorblax.md', 'zorblax\n', terms).join('\n'), /zorblax/i, 'a path that holds the term is masked in path hits and text hits');
});
