// md-fence installs with its importers, the pre-commit `slop`
// command, and the self-install copy is tracked files only.
import './lib/home.js';
import { bdSkip } from './lib/bd.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { borrow } from './lib/borrow.js';
import { bdEnv } from './lib/home.js';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'repo-gates.js');
const { dir: MODULES, skip: NO_BORROW } = borrow(['lefthook/bin/index.js', 'oxlint/bin/oxlint', '@oxlint/plugins']);

const env = () => {
	const e = { ...bdEnv(), BD_NON_INTERACTIVE: '1' };
	for (const k of Object.keys(e)) if (/^(BEADS_|BD_ACTOR$|GIT_DIR$|GIT_WORK_TREE$|GIT_INDEX_FILE$)/.test(k)) delete e[k];
	return e;
};
const git = (cwd, ...a) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...a], { cwd, encoding: 'utf8', env: env() });
const init = (cwd, ...a) => spawnSync(process.execPath, [CLI, 'init', ...a], { cwd, encoding: 'utf8', env: env() });

function host(devDependencies = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'rg-tidy-'));
	writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'fx', version: '1.0.0', type: 'module', scripts: { test: 'echo ok' }, devDependencies }));
	writeFileSync(join(dir, '.gitignore'), 'node_modules\n');
	git(dir, 'init', '-q', '-b', 'main');
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'init');
	return dir;
}

// --- md-fence ---

test('a lefthook host without bd gets the receipts files but not md-fence', () => {
	const dir = host({ lefthook: '2.0.0' });
	const r = spawnSync(process.execPath, [CLI, 'init'], { cwd: dir, encoding: 'utf8', env: { ...env(), PATH: `${join(dir, 'nobin')}:/usr/bin:/bin:${dirname(process.execPath)}` } });
	assert.equal(r.status, 0, r.stdout + r.stderr);
	assert.ok(existsSync(join(dir, 'scripts/check-hook-receipts.mjs')), 'receipts are on');
	assert.ok(existsSync(join(dir, 'scripts/lib/git-reachable.mjs')));
	assert.ok(!existsSync(join(dir, 'scripts/lib/md-fence.mjs')), 'nothing imports md-fence here');
	assert.ok(!existsSync(join(dir, 'scripts/check-review-undone.mjs')));
});

test('a bd host gets md-fence with its importers', { skip: bdSkip() }, () => {
	const dir = host({ lefthook: '2.0.0' });
	execFileSync('bd', ['init', '--prefix', 'tst', '--skip-hooks', '--non-interactive', '--quiet'], { cwd: dir, env: env(), stdio: 'pipe' });
	const r = init(dir, '--with-board');
	assert.equal(r.status, 0, r.stdout + r.stderr);
	for (const f of ['scripts/lib/md-fence.mjs', 'scripts/check-review-undone.mjs', 'scripts/check-lane-pending.mjs']) assert.ok(existsSync(join(dir, f)), f);
});

// --- the pre-commit slop command ---

const OX = { oxlint: '1.82.0', '@oxlint/plugins': '1.82.0', lefthook: '2.0.0' };
const preCommit = (dir) => /^pre-commit:\n(?:[ #].*\n|\n)*/m.exec(readFileSync(join(dir, 'lefthook.yml'), 'utf8'))?.[0] ?? '';

test('with oxlint + @oxlint/plugins + the plugin loaded, pre-commit gets a check-only whole-repo slop command', () => {
	const dir = host(OX);
	assert.equal(init(dir).status, 0);
	const pc = preCommit(dir);
	assert.match(pc, /^ {4}slop:\n {6}run: npx oxlint\n/m);
	assert.doesNotMatch(/^ {4}slop:\n(?: {6}.*\n)+/m.exec(pc)[0], /--fix|stage_fixed/);
	assert.match(readFileSync(join(dir, 'scripts/gates.sh'), 'utf8'), /slop-check/);
});

test('without the plugin dependency there is neither gate nor command (same predicate)', () => {
	for (const deps of [{ oxlint: '1.82.0', lefthook: '2.0.0' }, { lefthook: '2.0.0' }]) {
		const dir = host(deps);
		assert.equal(init(dir).status, 0);
		const yml = readFileSync(join(dir, 'lefthook.yml'), 'utf8');
		assert.doesNotMatch(yml, /slop/);
		assert.doesNotMatch(readFileSync(join(dir, 'scripts/gates.sh'), 'utf8'), /slop-check/);
	}
});

test('a host oxlint config that does not load the plugin gets neither the gate nor the command', () => {
	const dir = host(OX);
	writeFileSync(join(dir, '.oxlintrc.json'), '{"rules":{}}\n');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'cfg');
	assert.equal(init(dir).status, 0);
	assert.doesNotMatch(readFileSync(join(dir, 'lefthook.yml'), 'utf8'), /slop/);
	assert.doesNotMatch(readFileSync(join(dir, 'scripts/gates.sh'), 'utf8'), /slop-check/);
});

test('a real commit with a chained type assertion is refused at pre-commit, naming the rule', { skip: NO_BORROW }, () => {
	const dir = host(OX);
	mkdirSync(join(dir, 'node_modules/@oxlint'), { recursive: true });
	mkdirSync(join(dir, 'node_modules/.bin'), { recursive: true });
	symlinkSync(join(MODULES, 'oxlint'), join(dir, 'node_modules/oxlint'));
	symlinkSync(join(MODULES, '@oxlint/plugins'), join(dir, 'node_modules/@oxlint/plugins'));
	symlinkSync('../oxlint/bin/oxlint', join(dir, 'node_modules/.bin/oxlint'));
	symlinkSync(join(MODULES, 'lefthook'), join(dir, 'node_modules/lefthook'));
	symlinkSync('../lefthook/bin/index.js', join(dir, 'node_modules/.bin/lefthook'));
	assert.equal(init(dir).status, 0);
	execFileSync(join(dir, 'node_modules/.bin/lefthook'), ['install'], { cwd: dir, env: { ...env(), LEFTHOOK_VERBOSE: '' }, stdio: 'pipe' });
	const commit = (msg) => spawnSync('git', ['commit', '-q', '-m', msg], { cwd: dir, encoding: 'utf8', env: { ...env(), HOOK_RECEIPTS_CUTOFF: '' } });
	mkdirSync(join(dir, 'src'), { recursive: true });
	writeFileSync(join(dir, 'src/planted.ts'), 'export const laundered = {} as unknown as number;\n');
	git(dir, 'add', 'src/planted.ts');
	const red = commit('planted');
	assert.notEqual(red.status, 0, 'the commit was accepted');
	assert.match(red.stdout + red.stderr, /anti-slop\(no-chained-type-assertions\)/);
	writeFileSync(join(dir, 'src/planted.ts'), 'export const fine: number = 1;\n');
	git(dir, 'add', 'src/planted.ts');
	const ok = commit('clean');
	assert.equal(ok.status, 0, ok.stdout + ok.stderr);
});
