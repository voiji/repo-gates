// What the installer writes must not break the host it is
// written into.
//
//  - Everything repo-gates installs passes the lint config repo-gates installs,
//    on every layer combination (the real oxlint, borrowed from
//    repo-gates' own node_modules, over the whole installed tree).
//  - The lefthook-chain hook writes nothing into the tree when it finds no
//    lefthook, and says so.
import './lib/home.js';
import { BD_ON, bdSkip } from './lib/bd.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { before, test } from 'node:test';
import { borrow } from './lib/borrow.js';
import { bdEnv } from './lib/home.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLI = join(ROOT, 'bin', 'repo-gates.js');

const cleanEnv = (extra = {}) => {
	const env = { ...bdEnv(), BD_NON_INTERACTIVE: '1' };
	for (const k of Object.keys(env)) {
		if (/^(BEADS_|BD_ACTOR$|BOARD_SYNC_|GIT_DIR$|GIT_WORK_TREE$|GIT_INDEX_FILE$|CLAUDE_PROJECT_DIR$)/.test(k)) delete env[k];
	}
	delete env.HOOK_RECEIPTS_CUTOFF;
	delete env.PUBLISHED_REF;
	return { ...env, ...extra };
};
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: cleanEnv() }).trim();
const commitAll = (cwd, msg) => {
	git(cwd, 'add', '-A');
	git(cwd, '-c', 'core.hooksPath=/dev/null', 'commit', '-q', '-m', msg);
};

// ----------------------------------------------- installed lint ---

const { dir: MODULES, skip: NO_OXLINT } = borrow(['oxlint/bin/oxlint', '@oxlint/plugins']);
const OXLINT = join(MODULES ?? '', 'oxlint', 'bin', 'oxlint');

const DEPS = { vitest: '^2.0.0', typescript: '^5.0.0', '@playwright/test': '^1.40.0', lefthook: '^1.0.0', oxlint: '1.82.0', '@oxlint/plugins': '1.82.0' };

function plainHost() {
	const dir = mkdtempSync(join(tmpdir(), 'rg-prefix-'));
	writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'fx', version: '1.0.0', scripts: { test: 'echo ok' }, devDependencies: DEPS }));
	writeFileSync(join(dir, 'tsconfig.json'), '{"compilerOptions":{"strict":true}}\n');
	writeFileSync(join(dir, '.gitignore'), 'node_modules\ntest-results\n');
	git(dir, 'init', '-q', '-b', 'main');
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	commitAll(dir, 'before the install');
	return dir;
}

let template = null;
before(() => {
	if (!BD_ON || NO_OXLINT) return;
	template = plainHost();
	execFileSync('bd', ['init', '--prefix', 'tst', '--skip-hooks', '--non-interactive', '--quiet'], { cwd: template, env: cleanEnv(), stdio: 'ignore' });
	if (git(template, 'status', '--porcelain')) commitAll(template, 'bd init');
});

/** The template-copy helper: an independent repo and bd database per test. */
function bdHost() {
	const dir = mkdtempSync(join(tmpdir(), 'rg-prefix-bd-'));
	cpSync(template, dir, { recursive: true });
	return dir;
}

/** A fake `npx` that succeeds and answers a Playwright listing; nothing it says is a measurement. */
function npxShim() {
	const bin = mkdtempSync(join(tmpdir(), 'rg-prefix-shim-'));
	const f = join(bin, 'npx');
	writeFileSync(f, '#!/bin/sh\ncase "$*" in\n*"playwright test"*"--list"*) echo "Total: 0 tests in 0 files" ;;\nesac\nexit 0\n');
	chmodSync(f, 0o755);
	return bin;
}

function install(dir, args) {
	const env = cleanEnv({ PATH: `${npxShim()}${delimiter}${process.env.PATH}` });
	const r = spawnSync(process.execPath, [CLI, 'init', ...args], { cwd: dir, encoding: 'utf8', env });
	assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
	commitAll(dir, 'install repo-gates');
}

/** The installed config over the whole installed tree, with the borrowed oxlint, exactly as the pre-commit `slop` command and the `slop-check` gate run it. */
function lint(dir) {
	mkdirSync(join(dir, 'node_modules', '@oxlint'), { recursive: true });
	symlinkSync(join(MODULES, '@oxlint', 'plugins'), join(dir, 'node_modules', '@oxlint', 'plugins'));
	const r = spawnSync(process.execPath, [OXLINT, '--format=json'], { cwd: dir, encoding: 'utf8', env: cleanEnv() });
	const j = JSON.parse(r.stdout);
	// What oxlint should have walked: every tracked script file outside the vendored plugin.
	const expected = git(dir, 'ls-files')
		.split('\n')
		.filter((f) => /\.[cm]?[jt]sx?$/.test(f) && !f.startsWith('tools/oxlint/anti-slop/'));
	const errors = j.diagnostics.filter((d) => d.severity === 'error').map((d) => `${d.filename}:${d.labels?.[0]?.span?.line ?? '?'} ${d.code}`);
	return { status: r.status, errors, total: j.diagnostics.length, files: j.number_of_files, expected: expected.length };
}

test('an all-layers install passes the oxlint config it installs: zero errors over every installed file', { skip: bdSkip(NO_OXLINT) }, () => {
	const dir = bdHost();
	install(dir, ['--all']);
	assert.ok(existsSync(join(dir, 'scripts/check-parked-items.mjs')), 'the board layer is installed');
	assert.ok(existsSync(join(dir, '.oxlintrc.json')), 'the installed config is the one in use');
	const r = lint(dir);
	assert.equal(r.files, r.expected, `oxlint walked ${r.files} files, the install tracks ${r.expected}`);
	assert.deepEqual(r.errors, [], `${r.errors.length} error(s) of ${r.total} diagnostic(s) in ${r.files} files`);
	assert.equal(r.status, 0);
});

test('a default (non --all) install passes the oxlint config it installs', { skip: bdSkip(NO_OXLINT) }, () => {
	const dir = bdHost();
	install(dir, []);
	const r = lint(dir);
	assert.equal(r.files, r.expected, `oxlint walked ${r.files} files, the install tracks ${r.expected}`);
	assert.deepEqual(r.errors, [], `${r.errors.length} error(s) of ${r.total} diagnostic(s) in ${r.files} files`);
	assert.equal(r.status, 0);
});

// ------------------------------------- the chain hook, no runner ---

const CHAIN = readFileSync(join(ROOT, 'payload', 'hooks', 'lefthook-chain.sh'), 'utf8');
const RUNNERS_THAT_WRITE = ['swift', 'mint', 'uv', 'bundle', 'go', 'mise', 'devbox'];

/**
 * A PATH holding git and the few tools the script itself needs (symlinks), and
 * a stand-in for every runner lefthook's wrapper falls through to that can write
 * into a tree: each drops `.ran-<name>` in the working directory and exits 1,
 * as `swift package` and `uv run` measurably do. No lefthook is on it.
 */
function barePath() {
	const bin = mkdtempSync(join(tmpdir(), 'rg-prefix-bin-'));
	for (const t of ['git', 'uname', 'tr', 'sed', 'dirname', 'grep', 'cat']) {
		const found = spawnSync('sh', ['-c', `command -v ${t}`], { encoding: 'utf8' }).stdout.trim();
		if (found) symlinkSync(found, join(bin, t));
	}
	for (const name of RUNNERS_THAT_WRITE) {
		writeFileSync(join(bin, name), `#!/bin/sh\n: > ".ran-${name}"\nexit 1\n`);
		chmodSync(join(bin, name), 0o755);
	}
	return bin;
}

function chainHost(hook = 'pre-push') {
	const dir = mkdtempSync(join(tmpdir(), 'rg-prefix-chain-'));
	git(dir, 'init', '-q', '-b', 'main');
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	writeFileSync(join(dir, 'a.txt'), 'a\n');
	commitAll(dir, 'a');
	const script = join(mkdtempSync(join(tmpdir(), 'rg-prefix-chainfile-')), hook);
	writeFileSync(script, CHAIN.replaceAll('@@HOOK@@', hook));
	chmodSync(script, 0o755);
	return { dir, script };
}

test('the chain hook with no lefthook anywhere writes nothing into the tree, says lefthook was not found, and exits 0', () => {
	const { dir, script } = chainHost('pre-push');
	const before = git(dir, 'status', '--porcelain', '--ignored');
	const r = spawnSync('/bin/sh', [script], { cwd: dir, encoding: 'utf8', env: { PATH: barePath(), HOME: process.env.HOME } });
	assert.match(r.stdout + r.stderr, /Can't find lefthook in PATH/);
	assert.equal(r.status, 0, 'a missing lefthook fails open (it matches the default mode)');
	assert.equal(git(dir, 'status', '--porcelain', '--ignored'), before, 'the tree is as it was');
	assert.deepEqual(
		RUNNERS_THAT_WRITE.filter((n) => existsSync(join(dir, `.ran-${n}`))),
		[],
		'no runner that can write was run',
	);
});

test('the chain hook still runs a lefthook it can find: LEFTHOOK_BIN, with the hook name and --no-auto-install', () => {
	const { dir, script } = chainHost('commit-msg');
	const fake = join(mkdtempSync(join(tmpdir(), 'rg-prefix-fake-')), 'lefthook');
	writeFileSync(fake, '#!/bin/sh\necho "fake-lefthook $*"\nexit 7\n');
	chmodSync(fake, 0o755);
	const r = spawnSync('/bin/sh', [script, '.git/COMMIT_EDITMSG'], { cwd: dir, encoding: 'utf8', env: { PATH: barePath(), HOME: process.env.HOME, LEFTHOOK_BIN: fake } });
	assert.match(r.stdout, /fake-lefthook run --no-auto-install commit-msg \.git\/COMMIT_EDITMSG/);
	assert.equal(r.status, 7, "lefthook's exit status is the hook's");
});
