// The installed drift guard (tests/drift-referents.test.ts) is a vitest file and
// repo-gates' own vitest (npm install) is lent
// read-only through a symlinked node_modules in a scratch dir (test/lib/borrow.js);
// the tests SKIP, with the reason stated, when it is not there.
import './lib/home.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { borrow } from './lib/borrow.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLI = join(ROOT, 'bin', 'repo-gates.js');
const { dir: MODULES, skip: SKIP } = borrow(['.bin/vitest']);
const VITEST = join(MODULES ?? '', '.bin', 'vitest');

const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' });

function scratch() {
	const dir = mkdtempSync(join(tmpdir(), 'rg-selfdrift-'));
	git(dir, 'init', '-q');
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	return dir;
}

// `--with-ai` because the guard refuses a corpus with no present-tense markdown document ("scans a corpus that
// is actually there"), and these hosts have none of their own: the ai layer's process section is the one it reads.
// (The copy of repo-gates itself also cites files only the ai layer writes, such as `.claude/settings.json`.)
function installAndRun(dir, extra = []) {
	execFileSync(process.execPath, [CLI, 'init', '--with-drift', '--with-ai', ...extra], { cwd: dir, encoding: 'utf8' });
	git(dir, 'add', '-A');
	symlinkSync(MODULES, join(dir, 'node_modules'));
	const run = spawnSync(VITEST, ['run', 'tests/drift-referents.test.ts', '--reporter=default', '--reporter=json', `--outputFile=${join(dir, '.vitest-out.json')}`], { cwd: dir, encoding: 'utf8' });
	const j = JSON.parse(readFileSync(join(dir, '.vitest-out.json'), 'utf8'));
	const msgs = j.testResults.flatMap((t) => t.assertionResults.filter((a) => a.status === 'failed').map((a) => a.failureMessages.join('\n')));
	// vitest's json failureMessages elide arrays (`Array(1)`); its default reporter
	// prints the offending paths/entries, so a red carries that text.
	const detail = run.stdout + run.stderr;
	return { detail, passed: j.numPassedTests, total: j.numTotalTests, failed: j.numFailedTests, msgs };
}

test('--with-drift into a copy of repo-gates itself: the drift guard is green', { skip: SKIP }, () => {
	const dir = scratch();
	// TRACKED files only, taken as they are in the working tree (so an uncommitted
	// edit under test is exercised). Untracked scratch files (a note or report that
	// cites a path this repo lacks) are not part of what is installed or shipped.
	const files = git(ROOT, 'ls-files', '--cached').split('\n').filter(Boolean);
	for (const f of files) {
		if (!existsSync(join(ROOT, f))) continue;
		mkdirSync(dirname(join(dir, f)), { recursive: true });
		copyFileSync(join(ROOT, f), join(dir, f));
	}
	// The guard's own config for this repository (what is not ours to police, and the one path that is fixture data) travels
	// with the tests, so the copy reads the same config wherever this checkout lives.
	copyFileSync(join(ROOT, 'test/lib/self-drift-referents.json'), join(dir, '.drift-referents.json'));
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'copy');
	const r = installAndRun(dir);
	assert.equal(r.failed, 0, r.detail.slice(0, 6000));
	assert.ok(r.passed > 30 && r.passed === r.total, `${r.passed} of ${r.total}`);
});

test('60 staged-not-committed files sorting before the committed one do not redden the install commit', { skip: SKIP }, () => {
	const dir = scratch();
	writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'fx', version: '1.0.0', scripts: { test: 'echo ok' } }));
	writeFileSync(join(dir, 'zzz.txt'), 'x\n');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'init');
	for (let i = 0; i < 60; i++) writeFileSync(join(dir, `a${String(i).padStart(2, '0')}.txt`), 'x\n');
	// package.json sorts after a*.txt; it and zzz.txt are the only files HEAD carries.
	const r = installAndRun(dir);
	assert.equal(r.failed, 0, r.detail.slice(0, 6000));
	assert.ok(r.passed > 30, `${r.passed} of ${r.total}`);
});

/** Commit a host with one extra tracked file and run the installed guard on it. */
function guardOn(files) {
	const dir = scratch();
	writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'fx', version: '1.0.0', scripts: { test: 'echo ok' } }));
	for (const [p, body] of Object.entries(files)) {
		mkdirSync(dirname(join(dir, p)), { recursive: true });
		writeFileSync(join(dir, p), body);
	}
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'init');
	return installAndRun(dir);
}
const DEAD = 'See `src/no-such-dir/gone.ts` for details.\n';

test('a vendor/ note at any depth is not policed; a dead path in a host document with the word still is', { skip: SKIP }, () => {
	const ok = guardOn({ 'tools/plugin/vendor/lib/UPSTREAM.md': DEAD, 'third_party/x/NOTE.md': DEAD });
	assert.equal(ok.failed, 0, ok.detail.slice(0, 4000));
	for (const f of ['src/vendors/NOTE.md', 'docs/vendor-list.md']) {
		const bad = guardOn({ [f]: DEAD });
		assert.ok(bad.failed > 0 && bad.detail.includes('no-such-dir/gone.ts'), `${f} must still be policed:\n${bad.detail.slice(0, 3000)}`);
	}
});

test('the lanes-e2e payload (spec-set.mjs and the rest) names only what exists in a host: the installed drift guard is green with Playwright', { skip: SKIP }, () => {
	const dir = scratch();
	writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'fx', version: '1.0.0', scripts: { test: 'echo ok' }, devDependencies: { '@playwright/test': '^1.40.0' } }));
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'init');
	assert.ok(!existsSync(join(dir, 'scripts/lib/spec-set.mjs')));
	const r = installAndRun(dir, ['--with-lanes']);
	assert.ok(existsSync(join(dir, 'scripts/lib/spec-set.mjs')), 'the host carries the helper the guard must read');
	assert.equal(r.failed, 0, r.detail.slice(0, 6000));
});

test('the self drift-referents fact has one copy: no root .drift-referents.json is tracked', () => {
	const tracked = git(ROOT, 'ls-files', '--cached', '--', '.drift-referents.json').split('\n').filter(Boolean);
	assert.deepEqual(tracked, [], 'a root .drift-referents.json would be a second copy that can disagree: edit test/lib/self-drift-referents.json, the one place for this fact');
});
