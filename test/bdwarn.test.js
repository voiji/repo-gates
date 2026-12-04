// Where bd owns the git hooks and `bd` is not on PATH, bd's shims run nothing:
// pre-commit and pre-push do not run, so a push with no gate stamp goes through.
// The owner ruled (2026-11-24) that this stays open and is WARNED about:
// every place repo-gates' own code runs says so on stderr, and nothing blocks.
// These tests run real scratch hosts with a real `bd init` and a real lefthook,
// borrowed read-only through test/lib/borrow.js (this repo's own node_modules).
import './lib/home.js';
import { bdSkip } from './lib/bd.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { borrow } from './lib/borrow.js';
import { bdEnv } from './lib/home.js';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'repo-gates.js');
const { dir: MODULES, skip: NO_BORROW } = borrow(['lefthook/bin/index.js']);

const WARNING = /repo-gates: bd is not on PATH\.\n {2}On this machine the pre-commit and pre-push checks did not run, so a push without a green gate stamp will not be refused here\.\n {2}Install bd or put it on PATH: brew install beads \(https:\/\/github\.com\/gastownhall\/beads\)\./;
const countWarnings = (text) => text.split('repo-gates: bd is not on PATH.').length - 1;

/** bd writes under HOME: bdEnv keeps it out of the real one. */
const env = (extra = {}) => {
	const e = bdEnv({ BD_NON_INTERACTIVE: '1', ...extra });
	for (const k of Object.keys(e)) if (/^(BEADS_|BD_ACTOR$|BOARD_SYNC_|GIT_DIR$|GIT_WORK_TREE$|GIT_INDEX_FILE$|HOOK_RECEIPTS_CUTOFF$|PUBLISHED_REF$)/.test(k)) delete e[k];
	return { ...e, ...extra };
};
const run = (cwd, cmd, args, e = env()) => spawnSync(cmd, args, { cwd, encoding: 'utf8', env: e });
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: env() }).trim();
const out = (r) => r.stdout + r.stderr;

/** PATH with git, node and sh but no bd. */
const noBd = () => {
	const bin = mkdtempSync(join(tmpdir(), 'repo-gates-bdwarn-bin-'));
	for (const tool of ['git', 'node']) symlinkSync(execFileSync('sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).trim(), join(bin, tool));
	// The host's `test` gate is `npm test` (`echo ok`); the machine's npm is a version-manager shim that needs more PATH than this.
	writeFileSync(join(bin, 'npm'), '#!/bin/sh\necho ok\n');
	chmodSync(join(bin, 'npm'), 0o755);
	return env({ PATH: `${bin}:/usr/bin:/bin` });
};

const initOut = new Map();
/** The installer's bd-owned note: from its first line to the blank line after it. */
const bdNote = (dir) => (initOut.get(dir) ?? '').split('! bd owns the git hooks')[1]?.split('\n\n')[0] ?? '';

/** A host with real lefthook, repo-gates installed, hooks owned by bd (`owner: 'bd'`) or by lefthook. */
function host(owner, extraYml = '') {
	const dir = mkdtempSync(join(tmpdir(), `repo-gates-bdwarn-${owner}-`));
	writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'fx', version: '1.0.0', scripts: { test: 'echo ok' }, devDependencies: { lefthook: '^2.0.0' } }));
	writeFileSync(join(dir, '.gitignore'), 'node_modules\n');
	git(dir, 'init', '-q', '-b', 'main');
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'init');
	if (owner === 'bd') assert.equal(run(dir, 'bd', ['init', '-q', '--non-interactive', '--prefix', 'fx', '--skip-agents']).status, 0);
	mkdirSync(join(dir, 'node_modules/.bin'), { recursive: true });
	symlinkSync(join(MODULES, 'lefthook'), join(dir, 'node_modules/lefthook'));
	symlinkSync('../lefthook/bin/index.js', join(dir, 'node_modules/.bin/lefthook'));
	const mark = (hook) => `${hook}:\n  commands:\n    mark:\n      run: echo ${hook} >> "$(git rev-parse --git-common-dir)/fired"\n`;
	writeFileSync(join(dir, 'lefthook.yml'), ['pre-commit', 'pre-merge-commit'].map(mark).join('\n') + extraYml);
	git(dir, 'add', '-A');
	assert.equal(run(dir, 'git', ['commit', '-q', '--allow-empty', '-m', 'host setup']).status, 0);
	// The ai layer (the process section these tests read) and, on a bd-owned host, the board layer: each by its flag.
	const r = spawnSync(process.execPath, [CLI, 'init', '--with-ai', ...(owner === 'bd' ? ['--with-board'] : [])], { cwd: dir, encoding: 'utf8', env: env() });
	assert.equal(r.status, 0, r.stderr);
	initOut.set(dir, out(r));
	git(dir, 'add', '-A');
	assert.equal(run(dir, 'git', ['commit', '-q', '-m', 'install repo-gates']).status, 0);
	return dir;
}
const touch = (dir, name) => {
	writeFileSync(join(dir, name), `${name}\n`);
	git(dir, 'add', name);
};

test('bd-owned host, bd off PATH: a commit and a merge warn from the chain files and are not refused', { skip: bdSkip(NO_BORROW) }, () => {
	const dir = host('bd');
	assert.match(git(dir, 'config', '--get', 'core.hooksPath'), /\.beads\/hooks$/);
	const e = noBd();
	touch(dir, 'a.txt');
	const c = run(dir, 'git', ['commit', '-m', 'no bd'], e);
	assert.equal(c.status, 0, out(c));
	assert.match(out(c), /lefthook-chain: bd is not on PATH, so bd's pre-commit shim ran nothing/);
	assert.match(out(c), /no Hook-Receipt is written\./);
	assert.match(out(c), WARNING);
	assert.equal(countWarnings(out(c)), 1, 'one warning per commit');

	git(dir, 'checkout', '-qb', 'side');
	touch(dir, 'side.txt');
	assert.equal(run(dir, 'git', ['commit', '-qm', 'side', '--no-verify'], e).status, 0);
	git(dir, 'checkout', '-q', 'main');
	touch(dir, 'main.txt');
	assert.equal(run(dir, 'git', ['commit', '-qm', 'main', '--no-verify'], e).status, 0);
	const m = run(dir, 'git', ['merge', '--no-ff', '-m', 'merge side', 'side'], e);
	assert.equal(m.status, 0, out(m));
	assert.match(out(m), WARNING, 'pre-merge-commit is repo-gates\' own chain file and runs without bd');
});

test('bd-owned host, bd off PATH: scripts/gates.sh warns at the start and beside the stamp line, and exits by its gates', { skip: bdSkip(NO_BORROW) }, () => {
	const dir = host('bd');
	const e = noBd();
	// Without bd the board-sync gate cannot read the board and is red: the warning must not change that.
	const red = run(dir, 'bash', ['scripts/gates.sh'], e);
	assert.equal(red.status, 1, out(red));
	assert.match(red.stderr, WARNING);
	assert.equal(countWarnings(red.stderr), 1, 'a red run warns once, at the start');
	// With board-sync bypassed (a stamped bypass, said so) the run reaches the stamp line.
	const green = run(dir, 'bash', ['scripts/gates.sh'], { ...e, BOARD_SYNC_BYPASS: '1' });
	assert.equal(green.status, 0, out(green));
	assert.match(green.stdout, /gates passed in \d+s — stamped \w+, BYPASSING: board-sync\./);
	assert.match(green.stderr, WARNING);
	assert.equal(countWarnings(green.stderr), 2, 'at the start and again after the stamp line');
	// Where each one sits, in the order a terminal shows them (stderr merged into stdout).
	const merged = run(dir, 'sh', ['-c', 'bash scripts/gates.sh --no-stamp 2>&1; bash scripts/gates.sh 2>&1'], { ...e, BOARD_SYNC_BYPASS: '1' }).stdout;
	const first = merged.indexOf('repo-gates: bd is not on PATH.');
	assert.ok(first >= 0 && first < merged.indexOf('ci-skips'), 'the first warning comes before the first gate row');
	assert.ok(merged.lastIndexOf('repo-gates: bd is not on PATH.') > merged.lastIndexOf('stamped '), 'the last one comes after the stamp line');
	// --no-stamp has no stamp line: the start warning only.
	const ns = run(dir, 'bash', ['scripts/gates.sh', '--no-stamp'], { ...e, BOARD_SYNC_BYPASS: '1' });
	assert.equal(ns.status, 0, out(ns));
	assert.equal(countWarnings(ns.stderr), 1);
});

test('the push itself still goes through without a stamp when bd is off PATH: the documented residual, the owner\'s ruling', { skip: bdSkip(NO_BORROW) }, () => {
	const dir = host('bd');
	const remote = mkdtempSync(join(tmpdir(), 'repo-gates-bdwarn-remote-'));
	git(remote, 'init', '-q', '--bare', '--initial-branch=trunk'); // HEAD not main, so `branch --list` has no `* ` marker
	git(dir, 'remote', 'add', 'origin', remote);
	// THIS ASSERTS A KNOWN HOLE ON PURPOSE. bd's pre-push shim runs nothing without bd, so the
	// stamp check never runs. The owner ruled on 2026-11-24: no fail-closed change,
	// bd's shims stay unedited, warn instead. A later change that starts BLOCKING here makes
	// this test red, so that someone notices and rules again, not by accident.
	assert.ok(!existsSync(join(dir, '.git/gates-ok')), 'no gate stamp');
	const p = run(dir, 'git', ['push', '-q', 'origin', 'main'], noBd());
	assert.equal(p.status, 0, out(p));
	assert.equal(git(remote, 'branch', '--list').trim(), 'main', 'the commit reached the remote with no stamp');
	// With bd on PATH the same push is refused: the hole is the missing bd and nothing else.
	touch(dir, 'later.txt');
	assert.equal(run(dir, 'git', ['commit', '-qm', 'later']).status, 0);
	const blocked = run(dir, 'git', ['push', '-q', 'origin', 'main']);
	assert.notEqual(blocked.status, 0);
	assert.match(out(blocked), /pre-push: no gate stamp/);
});

test('bd-owned host, bd on PATH: no warning from a commit, a merge or the gates', { skip: bdSkip(NO_BORROW) }, () => {
	const dir = host('bd');
	touch(dir, 'a.txt');
	const c = run(dir, 'git', ['commit', '-m', 'with bd']);
	assert.equal(c.status, 0, out(c));
	assert.doesNotMatch(out(c), /bd is not on PATH/);
	const g = run(dir, 'bash', ['scripts/gates.sh']);
	assert.equal(g.status, 0, out(g));
	assert.doesNotMatch(out(g), /bd is not on PATH/);
});

test('a host whose hooks lefthook owns directly, bd off PATH: no warning', { skip: NO_BORROW }, () => {
	const dir = host('lefthook');
	assert.equal(spawnSync('git', ['config', '--get', 'core.hooksPath'], { cwd: dir, encoding: 'utf8' }).stdout.trim(), '');
	const e = noBd();
	touch(dir, 'a.txt');
	const c = run(dir, 'git', ['commit', '-m', 'lefthook only'], e);
	assert.equal(c.status, 0, out(c));
	assert.doesNotMatch(out(c), /bd is not on PATH/);
	const g = run(dir, 'bash', ['scripts/gates.sh', '--no-stamp'], e);
	assert.doesNotMatch(out(g), /bd is not on PATH/);
});

test('--ci prints no warning, bd-owned host and bd off PATH', { skip: bdSkip(NO_BORROW) }, () => {
	const dir = host('bd');
	const g = run(dir, 'bash', ['scripts/gates.sh', '--ci'], noBd());
	assert.doesNotMatch(out(g), /bd is not on PATH/);
	assert.match(out(g), /ci-skips/, 'the run did start');
});

const SENTENCE = /Where bd owns the git hooks and `bd` is not on PATH,[\s\S]*CI is the backstop, and so is the hook-receipts gate where this repository has it\./;
const reinit = (dir) => {
	const r = spawnSync(process.execPath, [CLI, 'init'], { cwd: dir, encoding: 'utf8', env: env() });
	assert.equal(r.status, 0, r.stderr);
};
const section = (dir) => readFileSync(join(dir, 'CLAUDE.md'), 'utf8');

test('process section, bd-owned host with the pre-push check: carries the bd-off-PATH sentence, no marker, stable on a second init', { skip: bdSkip(NO_BORROW) }, () => {
	const dir = host('bd');
	const doc = section(dir);
	assert.match(doc, SENTENCE);
	assert.doesNotMatch(doc, /<!-- \/?repo-gates:(?!process)[^>]*-->/);
	reinit(dir);
	assert.equal(section(dir), doc);
});

test('process section, bd-owned host without the receipts gate: the new backstop sentence, never "the receipts gate and CI"', { skip: bdSkip(NO_BORROW) }, () => {
	const doc = section(host('bd', '\ncommit-msg:\n  commands:\n    own:\n      run: "true"\n'));
	assert.match(doc, SENTENCE);
	assert.doesNotMatch(doc, /the receipts gate and CI/);
});

test('process section, lefthook-owned host with the pre-push check: no bd-off-PATH sentence, no bd text, stable on a second init', { skip: NO_BORROW }, () => {
	const dir = host('lefthook');
	const doc = section(dir);
	assert.match(doc, /The `pre-push` hook is a millisecond stamp check/);
	assert.doesNotMatch(doc, SENTENCE);
	assert.doesNotMatch(doc, /\bbd\b|board|PARKED|needs-human/i);
	assert.doesNotMatch(doc, /<!-- \/?repo-gates:(?!process)[^>]*-->/);
	reinit(dir);
	assert.equal(section(dir), doc);
});

test('installer note, bd-owned host with the receipts gate: the backstop is the hook-receipts gate and CI, never the stamp', { skip: bdSkip(NO_BORROW) }, () => {
	const note = bdNote(host('bd'));
	assert.match(note, /bd's shims run lefthook's jobs only when `bd` is on PATH/);
	assert.match(note, /hook-receipts gate and CI remain the backstop/);
	assert.doesNotMatch(note, /stamp/);
});

test('installer note, bd-owned host without the receipts gate (its own commit-msg job): CI alone is the backstop, no stamp, no receipts gate', { skip: bdSkip(NO_BORROW) }, () => {
	const note = bdNote(host('bd', '\ncommit-msg:\n  commands:\n    own:\n      run: "true"\n'));
	assert.match(note, /bd's shims run lefthook's jobs only when `bd` is on PATH/);
	assert.match(note, /CI remains the backstop/);
	assert.doesNotMatch(note, /stamp|receipts/);
});

test('bd-owned host with bd\'s shims and no repo-gates chained job, bd off PATH: a commit prints the no-receipt message and no warning', { skip: bdSkip(NO_BORROW) }, () => {
	const dir = host('bd');
	for (const f of ['pre-commit.old', 'pre-push.old']) rmSync(join(dir, '.beads/hooks', f), { force: true });
	const e = noBd();
	touch(dir, 'a.txt');
	const c = run(dir, 'git', ['commit', '-m', 'no chain'], e);
	assert.equal(c.status, 0, out(c));
	assert.match(out(c), /no Hook-Receipt is written\./, 'the receipt skip keeps its condition: bd\'s pre-commit shim');
	assert.doesNotMatch(out(c), /bd is not on PATH\.\n/, 'no chained job exists, so nothing was skipped that the warning could name');
});
