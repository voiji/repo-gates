// On a pnpm host, lefthook as a devDependency fails `pnpm install` (and the CI
// workflow's `pnpm install --frozen-lockfile`) with ERR_PNPM_IGNORED_BUILDS on pnpm 11 and 12.
// The installer prints the one change that clears it and writes nothing itself. The real pnpm
// runs are measured in the lane report; these tests read only the installer's output and writes.
import './lib/home.js';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'repo-gates.js');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });

const LOCKS = { pnpm: 'pnpm-lock.yaml', bun: 'bun.lock', yarn: 'yarn.lock', npm: 'package-lock.json' };

// A directory of do-nothing package managers first on PATH: `init` runs `<pm> lefthook install`
// when lefthook is a dependency, and no test here may reach a real pnpm, bun or yarn (or the network).
const stubs = mkdtempSync(join(tmpdir(), 'repo-gates-pnpm-stubs-'));
for (const pm of ['pnpm', 'bun', 'yarn', 'npx']) {
	writeFileSync(join(stubs, pm), '#!/bin/sh\nexit 0\n');
	chmodSync(join(stubs, pm), 0o755);
}

function scratch(pm, { lefthook = true, files = {} } = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-pnpm-'));
	writeFileSync(
		join(dir, 'package.json'),
		JSON.stringify({ name: 'fx', version: '1.0.0', scripts: { test: 'echo ok' }, ...(lefthook ? { devDependencies: { lefthook: '2.1.12' } } : {}) }, null, 2),
	);
	writeFileSync(join(dir, 'eslint.config.js'), 'export default [];\n');
	writeFileSync(join(dir, LOCKS[pm]), '');
	for (const [p, body] of Object.entries(files)) {
		mkdirSync(dirname(join(dir, p)), { recursive: true });
		writeFileSync(join(dir, p), body);
	}
	git(dir, 'init', '-q');
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'init');
	return dir;
}

const init = (cwd, ...args) =>
	execFileSync(process.execPath, [CLI, 'init', ...args], { cwd, encoding: 'utf8', env: { ...process.env, PATH: `${stubs}${delimiter}${process.env.PATH}` } });

const NOTE = /ERR_PNPM_IGNORED_BUILDS/;
const CHANGE = /pnpm-workspace\.yaml[^]*allowBuilds:\s+lefthook: false/;

test('a pnpm host with lefthook as a devDependency gets the note, dry run and real run, and no file is written', () => {
	for (const args of [['--dry-run'], []]) {
		const dir = scratch('pnpm');
		const out = init(dir, ...args);
		assert.match(out, NOTE, args.join(' '));
		assert.match(out, /Ignored build scripts: lefthook/, 'it names the pnpm message');
		assert.match(out, /pnpm 11\.29\.0 and 12\.12\.0/, 'it names the measured versions that fail');
		assert.match(out, CHANGE, 'it names the file and the lines');
		assert.match(out, /CI workflow's frozen install/, 'it says the CI install step fails too, whether or not a workflow is kept');
		assert.equal(existsSync(join(dir, 'pnpm-workspace.yaml')), false, 'the installer writes nothing to pnpm-workspace.yaml');
	}
});

test('the note is left out where it does not apply: lefthook already decided in pnpm-workspace.yaml, or --no-lefthook', () => {
	const decided = scratch('pnpm', { files: { 'pnpm-workspace.yaml': 'allowBuilds:\n  lefthook: false\n' } });
	assert.doesNotMatch(init(decided), NOTE);
	assert.doesNotMatch(init(scratch('pnpm'), '--no-lefthook'), NOTE);
});

test('a pnpm host without lefthook: the add-lefthook note carries the pnpm information, change first', () => {
	for (const args of [['--dry-run'], []]) {
		const out = init(scratch('pnpm', { lefthook: false }), ...args);
		assert.match(out, /lefthook is not a dependency here/, args.join(' '));
		assert.match(out, /pnpm add -D lefthook/);
		assert.match(out, /on pnpm 11\.29\.0 and 12\.12\.0, `pnpm add -D lefthook` exits 1/, 'step 1 names the versions measured');
		assert.match(out, NOTE);
		assert.match(out, CHANGE);
		assert.ok(out.search(/allowBuilds:/) < out.search(/pnpm add -D lefthook/), 'the file comes before the add, or the add exits 1 on pnpm 11 and 12');
	}
});

test('bun, yarn and npm hosts do not get the pnpm note, with lefthook or without', () => {
	for (const pm of ['bun', 'yarn', 'npm']) {
		for (const lefthook of [true, false]) {
			const out = init(scratch(pm, { lefthook }), '--dry-run');
			assert.match(out, new RegExp(`manager\\s+${pm}`));
			assert.doesNotMatch(out, /ERR_PNPM|allowBuilds|pnpm-workspace/, `${pm} lefthook=${lefthook}`);
		}
	}
});

// Defects 1 and 2 of the audit: only a lefthook key inside the top-level allowBuilds block leaves the note out.
const CASES = [
	['block, false', 'allowBuilds:\n  lefthook: false\n', false],
	['block, true', 'allowBuilds:\n  lefthook: true\n', false],
	['block, CRLF line ends', 'allowBuilds:\r\n  lefthook: false\r\n', false],
	['block, CRLF line ends, beside other packages', 'packages:\r\n  - pkgs/*\r\nallowBuilds:\r\n  esbuild: true\r\n  lefthook: false\r\n', false],
	['bare CR, then a commented lefthook line', 'allowBuilds:\n  esbuild: true\r#  lefthook: false\n', true],
	['bare CR ends a line: allowBuilds after a packages line', 'packages: [a]\rallowBuilds:\n  lefthook: false\n', false],
	['double-quoted allowBuilds key', '"allowBuilds":\n  lefthook: false\n', false],
	['single-quoted allowBuilds key', "'allowBuilds':\n  lefthook: false\n", false],
	['block, double-quoted key', 'allowBuilds:\n  "lefthook": false\n', false],
	['block, single-quoted key', "allowBuilds:\n  'lefthook': false\n", false],
	['block, beside other packages', 'packages:\n  - pkgs/*\nallowBuilds:\n  esbuild: true\n  lefthook: false\n', false],
	['flow, alone', 'allowBuilds: { lefthook: false }\n', false],
	['flow, with others', 'allowBuilds: { esbuild: true, lefthook: false }\n', false],
	['catalog entry', 'catalog:\n  lefthook: ^2.1.12\n', true],
	['named catalog entry', 'catalogs:\n  tools:\n    lefthook: ^2.1.12\n', true],
	['overrides entry', 'overrides:\n  lefthook: 2.1.12\n', true],
	['onlyBuiltDependencies list', 'onlyBuiltDependencies:\n  - lefthook\n', true],
	['ignoredBuiltDependencies list', 'ignoredBuiltDependencies:\n  - lefthook\n', true],
	['allowBuilds without lefthook', 'allowBuilds:\n  esbuild: true\n', true],
	['comment line', 'allowBuilds:\n  esbuild: true\n  # lefthook: false\n', true],
	['key that contains the word', 'allowBuilds:\n  lefthook-extra: false\n', true],
	['allowBuilds not at the top level', 'other:\n  allowBuilds:\n    lefthook: false\n', true],
	['allowBuilds block, then catalog with lefthook', 'allowBuilds:\n  esbuild: true\ncatalog:\n  lefthook: ^2.1.12\n', true],
];
test('the note is left out only when lefthook is a key inside the top-level allowBuilds', () => {
	const wrong = [];
	for (const [name, yml, note] of CASES) {
		const out = init(scratch('pnpm', { files: { 'pnpm-workspace.yaml': yml } }), '--dry-run');
		if (NOTE.test(out) !== note) wrong.push(`${name}: note ${note ? 'missing' : 'printed'}`);
	}
	assert.deepEqual(wrong, []);
});

test('a host without lefthook where bd owns the hooks path: the continuation line sits under step 2', () => {
	const shim = (h) => `#!/usr/bin/env sh\n# --- BEGIN BEADS INTEGRATION v1.3.4 ---\nif command -v bd >/dev/null 2>&1; then\n  bd hooks run ${h} "$@"\nfi\n# --- END BEADS INTEGRATION v1.3.4 ---\n`;
	const files = Object.fromEntries(['post-checkout', 'post-merge', 'pre-commit', 'pre-push', 'prepare-commit-msg'].map((h) => [`.beads/hooks/${h}`, shim(h)]));
	const dir = scratch('pnpm', { lefthook: false, files });
	git(dir, 'config', 'core.hooksPath', join(realpathSync(dir), '.beads/hooks'));
	const out = init(dir, '--dry-run');
	assert.match(out, /\n {6}2\. pnpm add -D lefthook, then re-run repo-gates init\. NOT `lefthook install`:\n {9}it refuses bd's hooks path/);
	assert.match(out.split('\n').find((l) => l.includes('it refuses')) ?? '', /^ {9}it refuses/);
});

test('a bun host without lefthook where bd owns the hooks path: the note is the base installer\'s two lines, 6 spaces each', () => {
	const shim = (h) => `#!/usr/bin/env sh\n# --- BEGIN BEADS INTEGRATION v1.3.4 ---\nif command -v bd >/dev/null 2>&1; then\n  bd hooks run ${h} "$@"\nfi\n# --- END BEADS INTEGRATION v1.3.4 ---\n`;
	const files = Object.fromEntries(['post-checkout', 'post-merge', 'pre-commit', 'pre-push', 'prepare-commit-msg'].map((h) => [`.beads/hooks/${h}`, shim(h)]));
	const dir = scratch('bun', { lefthook: false, files });
	git(dir, 'config', 'core.hooksPath', join(realpathSync(dir), '.beads/hooks'));
	const out = init(dir, '--dry-run');
	assert.ok(
		out.includes("      bun add -D lefthook, then re-run repo-gates init. NOT `lefthook install`:\n      it refuses bd's hooks path, and with --force it renames bd's shims to .old, where they never run."),
	);
});
