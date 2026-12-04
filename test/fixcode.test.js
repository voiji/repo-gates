// Fixes from a final review: the board drains to zero, the hooks
// path, the install notes and the report. Tests that need a real bd skip,
// saying so, when it is not on the PATH.
import './lib/home.js';
import { BD_ON, bdSkip } from './lib/bd.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { before, test } from 'node:test';
import { borrow } from './lib/borrow.js';
import { bdEnv } from './lib/home.js';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'repo-gates.js');

const cleanEnv = (extra = {}) => {
	const env = { ...bdEnv(), BD_NON_INTERACTIVE: '1' };
	for (const k of Object.keys(env)) {
		if (/^(BEADS_|BD_ACTOR$|BOARD_SYNC_|GIT_DIR$|GIT_WORK_TREE$|GIT_INDEX_FILE$)/.test(k)) delete env[k];
	}
	delete env.HOOK_RECEIPTS_CUTOFF;
	delete env.PUBLISHED_REF;
	return { ...env, ...extra };
};
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: cleanEnv() }).trim();
const bd = (cwd, ...args) => execFileSync('bd', args, { cwd, encoding: 'utf8', env: cleanEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
const run = (cwd, cmd, args, env = {}) => {
	const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', env: cleanEnv(env) });
	return { status: r.status, out: r.stdout + r.stderr, stdout: r.stdout };
};
const init = (cwd, args = [], env = {}) => run(cwd, process.execPath, [CLI, 'init', ...args], env);
const node = (cwd, script, ...args) => run(cwd, process.execPath, [script, ...args]);
const commitAll = (cwd, msg) => {
	git(cwd, 'add', '-A');
	git(cwd, 'commit', '-q', '-m', msg);
};

function plainRepo(pkg = { name: 'fx', version: '1.0.0', scripts: { test: 'echo ok' } }) {
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-fixcode-'));
	writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg));
	writeFileSync(join(dir, '.gitignore'), 'node_modules\n');
	git(dir, 'init', '-q', '-b', 'main');
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	commitAll(dir, 'before the install');
	return dir;
}


let template = null;
before(() => {
	if (!BD_ON) return;
	template = plainRepo();
	bd(template, 'init', '--prefix', 'tst', '--skip-hooks', '--non-interactive', '--quiet');
	if (git(template, 'status', '--porcelain')) commitAll(template, 'bd init');
});

// ------------------------------------------------------------------- S1 ---

test('S1: a board drained to zero is BROKEN by default, and --accept-empty-board="<reason>" records it', { skip: bdSkip() }, () => {
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-fixcode-bd-'));
	cpSync(template, dir, { recursive: true });
	const r = init(dir, ['--with-board']);
	assert.equal(r.status, 0, r.out);
	commitAll(dir, 'install repo-gates');

	const meta = JSON.stringify({ 'board.what': 'w', 'board.default': 'd', 'board.cost': 'c', 'board.condition': 'after:2099-01-01' });
	const id = JSON.parse(bd(dir, 'create', '--title', 'row', '--labels', 'board', '--metadata', meta, '--json')).id;
	const w0 = node(dir, 'scripts/board-sync.mjs', '--write');
	assert.equal(w0.status, 0, w0.out);
	commitAll(dir, 'board sync');
	const w1 = node(dir, 'scripts/check-parked-items.mjs', '--write', '--raise-baseline');
	assert.equal(w1.status, 0, w1.out);
	commitAll(dir, 'a board of one');

	bd(dir, 'close', id);
	const sync = run(dir, process.execPath, ['scripts/board-sync.mjs', '--write'], { BOARD_SYNC_ACCEPT_DROPS: id });
	assert.equal(sync.status, 0, sync.out);
	commitAll(dir, 'the board is empty');

	const die = node(dir, 'scripts/check-parked-items.mjs');
	assert.equal(die.status, 1, die.out);
	assert.match(die.out, /boards do not\nempty themselves/);
	assert.match(die.out, /--write --accept-empty-board="<reason>"/, 'the die names the way out');
	assert.equal(node(dir, 'scripts/check-parked-items.mjs', '--write').status, 1, '--write alone still refuses');

	const bare = node(dir, 'scripts/check-parked-items.mjs', '--write', '--accept-empty-board');
	assert.equal(bare.status, 1);
	assert.match(bare.out, /needs a reason/);
	const alone = node(dir, 'scripts/check-parked-items.mjs', '--accept-empty-board=because');
	assert.equal(alone.status, 1);
	assert.match(alone.out, /qualifies `--write`/);

	const ok = node(dir, 'scripts/check-parked-items.mjs', '--write', '--accept-empty-board=every row closed in bd');
	assert.equal(ok.status, 0, ok.out);
	const base = JSON.parse(readFileSync(join(dir, 'scripts/board-baseline.json'), 'utf8'));
	assert.equal(base.openRows, 0);
	assert.match(base.note, /--accept-empty-board: every row closed in bd/);
	commitAll(dir, 'accept the empty board');

	const after = node(dir, 'scripts/check-parked-items.mjs');
	assert.equal(after.status, 0, after.out);
	assert.doesNotMatch(readFileSync(join(dir, 'scripts/board-baseline.json'), 'utf8'), /--write` lowers them,/);
});

// ------------------------------------------------------ M1, M2, M3, M5 ---

const { dir: UPSTREAM_MODULES, skip: NO_LEFTHOOK } = borrow(['lefthook/bin/index.js']);

function lendLefthook(dir) {
	mkdirSync(join(dir, 'node_modules/.bin'), { recursive: true });
	symlinkSync(join(UPSTREAM_MODULES, 'lefthook'), join(dir, 'node_modules/lefthook'));
	symlinkSync('../lefthook/bin/index.js', join(dir, 'node_modules/.bin/lefthook'));
}
const withLefthook = { name: 'fx', version: '1.0.0', scripts: { test: 'echo ok' }, devDependencies: { lefthook: '^2.0.0' } };

test('M1: core.hooksPath set explicitly to git\'s own dir installs lefthook with --force, and the hook lands', { skip: NO_LEFTHOOK }, () => {
	const dir = plainRepo(withLefthook);
	lendLefthook(dir);
	git(dir, 'config', 'core.hooksPath', '.git/hooks');
	const r = init(dir);
	assert.equal(r.status, 0, r.out);
	assert.match(r.out, /\+ git hooks installed \(lefthook install\)/);
	assert.doesNotMatch(r.out, /could not run `lefthook install`/);
	assert.ok(existsSync(join(dir, '.git/hooks/pre-push')), 'lefthook wrote its pre-push wrapper');
	assert.match(readFileSync(join(dir, '.git/hooks/pre-push'), 'utf8'), /lefthook/);
});

test('M1: when lefthook cannot be run, the advised command carries --force for an explicit path', () => {
	const dir = plainRepo(withLefthook);
	mkdirSync(join(dir, 'node_modules/.bin'), { recursive: true });
	writeFileSync(join(dir, 'node_modules/.bin/lefthook'), '#!/bin/sh\nexit 1\n');
	chmodSync(join(dir, 'node_modules/.bin/lefthook'), 0o755);
	git(dir, 'config', 'core.hooksPath', '.git/hooks');
	const r = init(dir);
	assert.equal(r.status, 0, r.out);
	assert.match(r.out, /could not run `lefthook install` — do it by hand: \S+ lefthook install --force/);
});

test('M2: no lefthook dependency and a foreign pre-push in git\'s hooks dir: init proceeds, the hook is untouched and noted', () => {
	const dir = plainRepo();
	const mine = '#!/bin/sh\nmake check\n';
	writeFileSync(join(dir, '.git/hooks/pre-push'), mine);
	chmodSync(join(dir, '.git/hooks/pre-push'), 0o755);
	const r = init(dir);
	assert.equal(r.status, 0, r.out);
	assert.doesNotMatch(r.out, /refusing to install git hooks/);
	assert.equal(readFileSync(join(dir, '.git/hooks/pre-push'), 'utf8'), mine);
	assert.ok(!existsSync(join(dir, '.git/hooks/pre-push.old')));
	assert.match(r.out, /pre-push: lefthook is not a dependency, so nothing here runs `lefthook install` and the\n\s+hook is left alone/);
});

test('M2: with lefthook a dependency, the same foreign pre-push is still refused', () => {
	const dir = plainRepo(withLefthook);
	writeFileSync(join(dir, '.git/hooks/pre-push'), '#!/bin/sh\nmake check\n');
	const r = init(dir);
	assert.equal(r.status, 1);
	assert.match(r.out, /refusing to install git hooks/);
});

test('M3: the no-linter note is not printed where oxlint is detected, and does not claim a hook runs without lefthook', () => {
	// Plain oxlint is the merge hook's lint job now: there is nothing to say it does not run.
	const ox = plainRepo({ name: 'fx', version: '1.0.0', scripts: { test: 'echo ok' }, devDependencies: { oxlint: '^1.0.0' } });
	const a = init(ox);
	assert.equal(a.status, 0, a.out);
	assert.doesNotMatch(a.out, /No linter detected/);
	assert.doesNotMatch(a.out, /No biome or eslint detected/);
	// With the anti-slop setup oxlint runs as `slop-check`, which no merge hook runs: that is still said.
	const slop = plainRepo({ name: 'fx', version: '1.0.0', scripts: { test: 'echo ok' }, devDependencies: { oxlint: '^1.0.0', '@oxlint/plugins': '^1.0.0' } });
	const c = init(slop);
	assert.equal(c.status, 0, c.out);
	assert.doesNotMatch(c.out, /No linter detected/);
	assert.match(c.out, /No biome or eslint detected \(oxlint is, but no merge hook runs it\)/);

	// No lefthook dependency, a block that exists only for the board layer: no hook runs.
	const bare = plainRepo();
	const b = init(bare);
	assert.equal(b.status, 0, b.out);
	assert.doesNotMatch(b.out, /the pre-merge-commit hook lints NOTHING/);
});

test('M5: a second init over bd-chained hooks reports them unchanged, not wrote', { skip: bdSkip(NO_LEFTHOOK) }, () => {
	const home = mkdtempSync(join(tmpdir(), 'repo-gates-fixcode-home-'));
	const dir = plainRepo(withLefthook);
	const bdr = run(dir, 'bd', ['init', '-q', '--non-interactive', '--prefix', 'fx', '--skip-agents'], { HOME: home });
	assert.equal(bdr.status, 0, bdr.out);
	lendLefthook(dir);
	git(dir, 'add', '-A');
	assert.equal(run(dir, 'git', ['commit', '-q', '--allow-empty', '-m', 'host setup'], { HOME: home }).status, 0);
	const first = run(dir, process.execPath, [CLI, 'init'], { HOME: home });
	assert.equal(first.status, 0, first.out);
	assert.match(first.out, /\+ \.beads\/hooks\/pre-push\.old/);
	git(dir, 'add', '-A');
	assert.equal(run(dir, 'git', ['commit', '-q', '--allow-empty', '-m', 'install'], { HOME: home }).status, 0);
	const second = run(dir, process.execPath, [CLI, 'init'], { HOME: home });
	assert.equal(second.status, 0, second.out);
	assert.doesNotMatch(second.out, /\+ \.beads\/hooks\//, 'identical bytes are not "wrote"');
	assert.match(second.out, /- \.beads\/hooks\/pre-push\.old \(unchanged\)/);
	assert.equal(git(dir, 'status', '--porcelain'), '');
});
