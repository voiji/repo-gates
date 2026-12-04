// A host whose default branch is `trunk`. The published ref the receipts gate checks comes from
// origin/HEAD when git knows it; without one the installer falls back to origin/main, and says it guessed.
import './lib/home.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { bdEnv } from './lib/home.js';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'repo-gates.js');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const init = (cwd, ...args) => {
	const env = bdEnv();
	delete env.PUBLISHED_REF;
	delete env.HOOK_RECEIPTS_CUTOFF;
	return execFileSync(process.execPath, [CLI, 'init', ...args], { cwd, encoding: 'utf8', env });
};

/** A host on `trunk`, with lefthook as a dependency (a stub binary) so the receipts gate is installed. */
function trunkHost({ originHead = false, board = false, branch = 'trunk', remoteBranch = 'trunk' } = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-trunk-'));
	writeFileSync(
		join(dir, 'package.json'),
		JSON.stringify({ name: 'fx', version: '1.0.0', scripts: { test: 'echo ok' }, devDependencies: { lefthook: '^1.0.0' } }),
	);
	writeFileSync(join(dir, '.gitignore'), 'node_modules\n');
	mkdirSync(join(dir, 'node_modules/.bin'), { recursive: true });
	writeFileSync(join(dir, 'node_modules/.bin/lefthook'), '#!/bin/sh\nexit 0\n');
	chmodSync(join(dir, 'node_modules/.bin/lefthook'), 0o755);
	if (board) mkdirSync(join(dir, '.beads'));
	if (board) writeFileSync(join(dir, '.beads/config.yaml'), 'issue-prefix: fx\n');
	git(dir, 'init', '-q', '-b', branch);
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'before the install');
	if (originHead) {
		git(dir, 'remote', 'add', 'origin', join(dir, '.nowhere'));
		git(dir, 'update-ref', `refs/remotes/origin/${remoteBranch}`, 'HEAD');
		git(dir, 'symbolic-ref', 'refs/remotes/origin/HEAD', `refs/remotes/origin/${remoteBranch}`);
	}
	return dir;
}

const publishedIn = (dir) => /^const PUBLISHED_REF = '([^']*)';/m.exec(readFileSync(join(dir, 'scripts/check-hook-receipts.mjs'), 'utf8'))[1];

test('a trunk host takes the published ref from origin/HEAD; with none it falls back to origin/main and the note says it guessed', () => {
	const known = trunkHost({ originHead: true });
	const knownOut = init(known).replace(/\s+/g, ' ');
	assert.equal(publishedIn(known), 'origin/trunk');
	assert.match(knownOut, /ancestors of origin\/trunk/);
	assert.doesNotMatch(knownOut, /a guess/);

	const none = trunkHost();
	const noneOut = init(none).replace(/\s+/g, ' ');
	assert.equal(publishedIn(none), 'origin/main');
	assert.match(noneOut, /ancestors of origin\/main \(a guess: this repo has no origin\/HEAD; set PUBLISHED_REF=<ref> at init to name it\)/);
});

test('a re-run with PUBLISHED_REF set and no --force names the ref the installed file holds, which the gate uses', () => {
	const dir = trunkHost();
	init(dir);
	assert.equal(publishedIn(dir), 'origin/main');
	const env = { ...bdEnv(), PUBLISHED_REF: 'origin/develop' };
	delete env.HOOK_RECEIPTS_CUTOFF;
	const out = execFileSync(process.execPath, [CLI, 'init'], { cwd: dir, encoding: 'utf8', env }).replace(/\s+/g, ' ');
	assert.equal(publishedIn(dir), 'origin/main');
	assert.match(out, /the installed scripts\/check-hook-receipts\.mjs holds origin\/main and the gate uses that, not origin\/develop; edit PUBLISHED_REF there, or re-run with --force/);
});

// The branch the project integrates on is `origin/HEAD`, else an existing main or master, else the
// repository's only branch (said to be a guess), else `main` (also a guess). The board layer needs `--with-board` and a `bd` on the PATH.
const stub = mkdtempSync(join(tmpdir(), 'repo-gates-trunk-bd-'));
writeFileSync(join(stub, 'bd'), '#!/bin/sh\nexit 0\n');
chmodSync(join(stub, 'bd'), 0o755);
const withBd = (args = ['--with-board']) => {
	const env = { ...bdEnv(), PATH: `${stub}${delimiter}${process.env.PATH}` };
	delete env.PUBLISHED_REF;
	delete env.HOOK_RECEIPTS_CUTOFF;
	return (cwd) => execFileSync(process.execPath, [CLI, 'init', ...args], { cwd, encoding: 'utf8', env: { ...env } }).replace(/\s+/g, ' ');
};
const installedIn = (dir) => [
	/^\s+branches: \[(\S+)\]$/m.exec(readFileSync(join(dir, '.github/workflows/gates.yml'), 'utf8'))[1],
	/^export const MAIN_BRANCH = '([^']*)';$/m.exec(readFileSync(join(dir, 'scripts/lib/board.mjs'), 'utf8'))[1],
];
const GUESS = /The integration branch is a guess: (\S+) \(([^)]*)\)/;

test('a host whose only branch is trunk and has no origin integrates on trunk, says it guessed, and the board writes there', () => {
	const dir = trunkHost({ board: true });
	const out = withBd()(dir);
	assert.deepEqual(installedIn(dir), ['trunk', 'trunk']);
	const m = GUESS.exec(out);
	assert.equal(m?.[1], 'trunk', out);
	assert.match(m[2], /only branch/);
	assert.match(out, /MAIN_BRANCH in scripts\/lib\/board\.mjs/);
	assert.match(out, /branches in \.github\/workflows\/gates\.yml/);
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'install');
	const w = spawnSync(process.execPath, ['scripts/board-sync.mjs', '--write'], { cwd: dir, encoding: 'utf8', env: { ...bdEnv(), PATH: `${stub}${delimiter}${process.env.PATH}` } });
	assert.doesNotMatch(w.stdout + w.stderr, /refused on/);
	assert.equal(w.status, 0, w.stdout + w.stderr);
});

test('a feature branch cut from trunk is not taken as the integration branch: main stays, and the note says it guessed', () => {
	const dir = trunkHost({ board: true });
	git(dir, 'checkout', '-q', '-b', 'work');
	const out = withBd()(dir);
	assert.deepEqual(installedIn(dir), ['main', 'main']);
	assert.equal(GUESS.exec(out)?.[1], 'main', out);
});

test('a host with origin/HEAD, or with a main branch, gets no guess note', () => {
	const known = trunkHost({ board: true, originHead: true });
	assert.doesNotMatch(withBd()(known), /integration branch is a guess/);
	assert.deepEqual(installedIn(known), ['trunk', 'trunk']);
	const main = trunkHost({ board: true, branch: 'main' });
	assert.doesNotMatch(withBd()(main), /integration branch is a guess/);
	assert.deepEqual(installedIn(main), ['main', 'main']);
});

test('a re-run keeps the installed files and says nothing of the guess; --force rewrites them and says it again', () => {
	const dir = trunkHost({ board: true });
	withBd()(dir);
	const again = withBd()(dir);
	assert.doesNotMatch(again, /integration branch is a guess/);
	assert.deepEqual(installedIn(dir), ['trunk', 'trunk']);
	assert.match(withBd(['--with-board', '--force'])(dir), GUESS);
});

// Branch names git allows but the two written files cannot hold: a quote ends the JS string, `$` sequences are special to
// a replacement string, a comma splits the workflow's branch list. Both sources of the name are covered.
const oddHost = (source, name) => (source === 'only' ? trunkHost({ board: true, branch: name }) : trunkHost({ board: true, originHead: true, branch: 'zz', remoteBranch: name }));

for (const source of ['only', 'origin']) {
	for (const name of ["x'y", 'a$&b']) {
		test(`a branch named ${name} (${source}) is not written into board.mjs or gates.yml: main is, and the note says why`, () => {
			const dir = oddHost(source, name);
			const out = withBd()(dir);
			execFileSync(process.execPath, ['--check', join(dir, 'scripts/lib/board.mjs')]);
			assert.deepEqual(installedIn(dir), ['main', 'main']);
			const m = GUESS.exec(out);
			assert.equal(m?.[1], 'main', out);
			if (source === 'origin') assert.match(m[2], /remote's default branch is named .* cannot be written safely/);
		});
	}
	for (const name of ['feature/x', 'v1.2-rc_3']) {
		test(`a branch named ${name} (${source}) is written as it is`, () => {
			const dir = oddHost(source, name);
			const out = withBd()(dir);
			assert.deepEqual(installedIn(dir), [name, name]);
			assert.equal(GUESS.test(out), source === 'only', out);
			assert.doesNotMatch(out, /cannot be written safely/);
		});
	}
}

test('a re-run that keeps board.mjs names the MAIN_BRANCH the file holds in the board note', () => {
	const dir = trunkHost({ board: true });
	git(dir, 'checkout', '-q', '-b', 'work');
	withBd()(dir);
	assert.deepEqual(installedIn(dir), ['main', 'main']);
	git(dir, 'remote', 'add', 'origin', join(dir, '.nowhere'));
	git(dir, 'update-ref', 'refs/remotes/origin/trunk', 'HEAD');
	git(dir, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk');
	const again = withBd()(dir);
	assert.match(again, /A row is added on main \(board writes/);
});
