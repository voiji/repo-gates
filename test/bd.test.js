// The opt-in group of tests that need a real bd: test/lib/bd.js owns the decision.
// The mechanism runs in a child `node --test` over a three-test fixture, with PATH and
// REPO_GATES_TEST_BD controlled, so it needs no machine without bd; the guard reads the test files.
import './lib/home.js';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { BD_OPT_IN } from './lib/bd.js';
import { bdEnv } from './lib/home.js';

const here = dirname(fileURLToPath(import.meta.url));
const HELPER = join(here, 'lib', 'bd.js');

const scratch = mkdtempSync(join(tmpdir(), 'rg-bdgroup-'));
const stubDir = join(scratch, 'with-bd');
const emptyDir = join(scratch, 'without-bd');
mkdirSync(stubDir);
mkdirSync(emptyDir);
writeFileSync(join(stubDir, 'bd'), '#!/bin/sh\nexit 0\n');
chmodSync(join(stubDir, 'bd'), 0o755);
const fixture = join(scratch, 'fixture.test.js');
writeFileSync(
	fixture,
	`import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { bdSkip } from ${JSON.stringify(HELPER)};
test('plain', () => {});
test('needs bd', { skip: bdSkip() }, () => { execFileSync('bd', ['--version'], { stdio: 'pipe' }); });
test('needs bd and more', { skip: bdSkip('the other reason') }, () => { execFileSync('bd', ['--version'], { stdio: 'pipe' }); });
`,
);

/** node's own counts from a child run of the fixture, read from the spec reporter (Node 22 prints TAP when stdout is not a terminal); PATH holds only `pathDir`. */
function child(pathDir, optIn) {
	const env = { ...bdEnv(), PATH: pathDir };
	delete env[BD_OPT_IN];
	delete env.NODE_TEST_CONTEXT; // set inside `node --test`; a child that inherits it refuses to run tests
	if (optIn) env[BD_OPT_IN] = '1';
	const r = spawnSync(process.execPath, ['--test', '--test-reporter=spec', fixture], { encoding: 'utf8', env });
	const out = r.stdout + r.stderr;
	const n = (k) => Number(new RegExp(`^ℹ ${k} (\\d+)`, 'm').exec(out)?.[1]);
	return { out, status: r.status, pass: n('pass'), fail: n('fail'), skipped: n('skipped'), tests: n('tests') };
}

for (const [where, dir] of [
	['bd on PATH', stubDir],
	['bd not on PATH', emptyDir],
]) {
	test(`${BD_OPT_IN} unset, ${where}: both bd tests skip, naming the command that runs them, and the file says how many`, () => {
		const r = child(dir, false);
		assert.deepEqual([r.tests, r.pass, r.fail, r.skipped], [3, 1, 0, 2], r.out);
		assert.equal(r.status, 0);
		assert.match(r.out, /needs a real bd: npm run test:all runs it/);
		assert.match(r.out, /ℹ 2 tests in this file left out: needs a real bd: npm run test:all runs it/);
	});
}

test(`${BD_OPT_IN}=1, bd on PATH: the bd test runs; another condition still skips`, () => {
	const r = child(stubDir, true);
	assert.deepEqual([r.tests, r.pass, r.fail, r.skipped], [3, 2, 0, 1], r.out);
	assert.match(r.out, /the other reason/);
	assert.doesNotMatch(r.out, /left out/);
});

test(`${BD_OPT_IN}=1, bd NOT on PATH: the bd test FAILS naming bd and where to get it, and is not a skip`, () => {
	const r = child(emptyDir, true);
	assert.deepEqual([r.tests, r.pass, r.fail, r.skipped], [3, 1, 1, 1], r.out);
	assert.notEqual(r.status, 0);
	assert.match(r.out, /bd is not on PATH, and REPO_GATES_TEST_BD=1 asks for the tests that need it\. Install bd: brew install beads \(https:\/\/github\.com\/gastownhall\/beads\)/);
});

/** What in a test file brings back a private bd condition, or runs bd without the helper. */
function bdSkipProblems(files) {
	const bad = [];
	for (const [f, text] of Object.entries(files)) {
		if (f === 'bd.test.js') continue; // its own patterns
		const lines = text.split('\n');
		lines.forEach((line, i) => {
			const where = `test/${f}:${i + 1}: ${line.trim()}`;
			if (/spawnSync\(\s*'bd'\s*,\s*\['--version'\]/.test(line)) bad.push(`${where}  (probes for bd itself)`);
			if (/\b(HAS_BD|NO_BD|haveBd)\b/.test(line)) bad.push(`${where}  (a private bd condition)`);
			if (/['"`]bd is not on (the )?PATH/.test(line)) bad.push(`${where}  (a private bd skip reason)`);
		});
		const runsBd = /\b(execFileSync|spawnSync|execSync)\(\s*'bd'|\brun\([^)\n]*,\s*'bd'\s*,/.test(text);
		if (runsBd && !/^import\b.*from '\.\/lib\/bd\.js';?$/m.test(text)) bad.push(`test/${f}: runs a real bd and does not import ./lib/bd.js`);
	}
	return bad;
}
const readTests = () =>
	Object.fromEntries(
		readdirSync(here)
			.filter((n) => n.endsWith('.test.js'))
			.map((n) => [n, readFileSync(join(here, n), 'utf8')]),
	);

test('guard: no test file decides for itself whether bd is there; the helper owns it', () => {
	assert.deepEqual(bdSkipProblems(readTests()), []);
});

test('guard inversion: a private condition, a private reason, a bd probe and a file that runs bd without the helper are each red', () => {
	const base = readTests();
	for (const [plant, what] of [
		['const HAS_BD = true;\n', /private bd condition/],
		["const x = { skip: 'bd is not on the PATH' };\n", /private bd skip reason/],
		["const p = spawnSync('bd', ['--version']);\n", /probes for bd itself/],
	]) {
		const r = bdSkipProblems({ ...base, 'planted.test.js': plant });
		assert.ok(
			r.some((p) => what.test(p)),
			`${plant} -> ${r}`,
		);
	}
	const r = bdSkipProblems({ ...base, 'planted.test.js': "import './lib/home.js';\nexecFileSync('bd', ['init']);\n" });
	assert.deepEqual(r, ['test/planted.test.js: runs a real bd and does not import ./lib/bd.js']);
	assert.deepEqual(bdSkipProblems({ ...base, 'planted.test.js': "import { bdSkip } from './lib/bd.js';\nexecFileSync('bd', ['init']);\n" }), []);
});
