// npm, yarn 1 and bun run lefthook's postinstall, which writes an example
// lefthook.yml (42 lines, all comments) when none exists. `init` must treat that
// stub as "no lefthook.yml yet", and must leave any file an owner wrote alone.
import './lib/home.js';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'repo-gates.js');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
const run = (cwd, ...args) => execFileSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8' });

// The file lefthook 2.1.12 and 2.2.4 write on npm 10 and 11, yarn 1.22.22 and bun 1.4.4, byte for byte.
const STUB = [
	'# EXAMPLE USAGE:',
	'#',
	'#   Refer for explanation to following link:',
	'#   https://lefthook.dev/configuration/',
	'#',
	'# pre-push:',
	'#   jobs:',
	'#     - name: packages audit',
	'#       tags:',
	'#         - frontend',
	'#         - security',
	'#       run: yarn audit',
	'#',
	'#     - name: gems audit',
	'#       tags:',
	'#         - backend',
	'#         - security',
	'#       run: bundle audit',
	'#',
	'# pre-commit:',
	'#   parallel: true',
	'#   jobs:',
	'#     - run: yarn eslint {staged_files}',
	'#       glob: "*.{js,ts,jsx,tsx}"',
	'#',
	'#     - name: rubocop',
	'#       glob: "*.rb"',
	'#       exclude:',
	'#         - config/application.rb',
	'#         - config/routes.rb',
	'#       run: bundle exec rubocop --force-exclusion -- {all_files}',
	'#',
	'#     - name: govet',
	'#       files: git ls-files -m',
	'#       glob: "*.go"',
	'#       run: go vet -- {files}',
	'#',
	'#     - script: "hello.js"',
	'#       runner: node',
	'#',
	'#     - script: "hello.go"',
	'#       runner: go run',
	'',
].join('\n');

// A host with a package.json and, optionally, a lefthook.yml, committed or not.
function host(yml, { tracked = false } = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-stub-'));
	writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'fx', version: '1.0.0', scripts: { test: 'echo ok' } }, null, 2));
	writeFileSync(join(dir, 'eslint.config.js'), 'export default [];\n');
	git(dir, 'init', '-q');
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	if (yml !== null && tracked) writeFileSync(join(dir, 'lefthook.yml'), yml);
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'init');
	if (yml !== null && !tracked) writeFileSync(join(dir, 'lefthook.yml'), yml);
	return dir;
}
const yml = (dir) => readFileSync(join(dir, 'lefthook.yml'), 'utf8');

test('an untracked stub is replaced by the installer\'s own lefthook.yml, and the note says so', () => {
	const dir = host(STUB);
	const out = run(dir, 'init');
	assert.match(out, /\+ lefthook\.yml$/m, 'listed as written, not as appended to');
	assert.doesNotMatch(out, /lefthook\.yml \(\+/);
	assert.match(out, /lefthook\.yml was lefthook's example stub \(first line `# EXAMPLE USAGE:`, every line a comment\)/);
	assert.match(out, /held no configuration and was replaced/);
	assert.doesNotMatch(out, /tracked file/);
	const body = yml(dir);
	assert.match(body, /^pre-push:/m);
	for (const line of STUB.split('\n').filter(Boolean)) assert.ok(!body.split('\n').includes(line), `the stub line survives: ${line}`);
	assert.equal(git(dir, 'status', '--porcelain', '--', 'lefthook.yml').trim(), '?? lefthook.yml');
});

test('a tracked stub is replaced too, and the note says it is now a modified tracked file', () => {
	const dir = host(STUB, { tracked: true });
	const out = run(dir, 'init');
	assert.match(out, /lefthook\.yml was lefthook's example stub/);
	assert.match(out, /tracked, so the replacement shows as a modification of a tracked file/);
	assert.doesNotMatch(yml(dir), /EXAMPLE USAGE/);
	assert.match(yml(dir), /^pre-push:/m);
	assert.equal(git(dir, 'status', '--porcelain', '--', 'lefthook.yml').trim(), 'M lefthook.yml');
});

test('--dry-run prints the same wrote line and note and leaves the stub as it was', () => {
	const dir = host(STUB);
	const out = run(dir, 'init', '--dry-run');
	assert.match(out, /\+ lefthook\.yml$/m);
	assert.match(out, /lefthook\.yml was lefthook's example stub/);
	assert.equal(yml(dir), STUB);
});

test('--no-lefthook leaves the stub alone', () => {
	const dir = host(STUB);
	const out = run(dir, 'init', '--no-lefthook');
	assert.doesNotMatch(out, /example stub/);
	assert.equal(yml(dir), STUB);
});

test('an owner\'s own all-comment lefthook.yml, without the stub\'s first line, is appended to as before', () => {
	const own = '# hooks for this repo go here\n# (none yet)\n';
	const dir = host(own);
	const out = run(dir, 'init');
	assert.doesNotMatch(out, /example stub/);
	assert.match(out, /lefthook\.yml \(\+ /);
	assert.ok(yml(dir).startsWith(own), 'the owner\'s lines stay on top');
	assert.match(yml(dir), /^pre-push:/m);
});

test('a lefthook.yml that carries the stub\'s first line and defines a hook is appended to as before', () => {
	const mine = `${STUB}\npre-commit:\n  commands:\n    mine:\n      run: echo mine\n`;
	const dir = host(mine);
	const out = run(dir, 'init');
	assert.doesNotMatch(out, /example stub/);
	assert.match(out, /already defines pre-commit/);
	assert.ok(yml(dir).startsWith(mine), 'nothing of it is rewritten');
	assert.match(yml(dir), /run: echo mine/);
	assert.match(yml(dir), /^pre-push:/m);
});

test('with no lefthook.yml at all, init writes one as before', () => {
	const dir = host(null);
	const out = run(dir, 'init');
	assert.match(out, /\+ lefthook\.yml$/m);
	assert.doesNotMatch(out, /example stub/);
	assert.match(yml(dir), /^pre-push:/m);
});
