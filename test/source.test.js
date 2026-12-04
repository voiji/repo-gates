// The install log names the repo-gates commit the payload was COPIED FROM.
// A skill that reads HEAD once at preflight and prints it in the receipt says the
// wrong commit when the checkout moves between the two steps (a real-host case:
// receipt said f672267, files came from 4f5328a). So the installer, which is the
// thing that copies, prints what it copies from, on every run.
//
// Every row runs a COPY of repo-gates made under mktemp, with its own checkout where
// the row needs one; the real checkout this suite lives in is never the subject.
import './lib/home.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, cpSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { sourceLine as lineFor } from '../lib/source.js';

const HERE = join(dirname(fileURLToPath(import.meta.url)), '..');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

function host() {
	const dir = mkdtempSync(join(tmpdir(), 'rg-rev-host-'));
	writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'fx', version: '1.0.0', scripts: { test: 'echo ok' } }));
	git(dir, 'init', '-q');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'init');
	return dir;
}

// A scratch copy of repo-gates: only what ships (package.json "files"), no .git.
function copy(parent = tmpdir()) {
	const dir = mkdtempSync(join(parent, 'rg-rev-src-'));
	for (const f of ['bin', 'lib', 'payload', 'package.json', 'README.md']) cpSync(join(HERE, f), join(dir, f), { recursive: true });
	return dir;
}
function checkout() {
	const dir = copy();
	git(dir, 'init', '-q');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'one');
	return dir;
}

const install = (src, cwd, { vars = {}, args = ['init', '--dry-run'], via = join(src, 'bin', 'repo-gates.js') } = {}) => {
	const r = spawnSync(process.execPath, [via, ...args], { cwd, encoding: 'utf8', env: { ...process.env, ...vars } });
	return { ...r, lines: r.stdout.split('\n') };
};
const sourceLine = (r) => r.lines.find((l) => l.startsWith('source:'));

test('a clean checkout: one line near the top names the sha the payload is copied from', () => {
	const src = checkout();
	const r = install(src, host());
	assert.equal(r.status, 0, r.stderr);
	assert.equal(sourceLine(r), `source: repo-gates ${git(src, 'rev-parse', '--short', 'HEAD')}`);
	assert.ok(r.lines.indexOf(sourceLine(r)) <= 2, 'near the top');
});

test('a real install prints it too, not only --dry-run', () => {
	const src = checkout();
	const r = install(src, host(), { args: ['init'] });
	assert.equal(r.status, 0, r.stderr);
	assert.equal(sourceLine(r), `source: repo-gates ${git(src, 'rev-parse', '--short', 'HEAD')}`);
});

test('an uncommitted change under payload/ is counted and named, and the install still runs', () => {
	const src = checkout();
	appendFileSync(join(src, 'payload', 'scripts', 'lib', 'git-env.sh'), '# edited\n');
	writeFileSync(join(src, 'lib', 'new-file.js'), 'export {};\n');
	const r = install(src, host());
	assert.equal(r.status, 0, r.stderr);
	assert.equal(sourceLine(r), `source: repo-gates ${git(src, 'rev-parse', '--short', 'HEAD')} + 2 uncommitted changes in bin, lib, payload`);
});

test('a changed file outside bin, lib and payload leaves the line clean', () => {
	const src = checkout();
	appendFileSync(join(src, 'README.md'), 'edited\n');
	const r = install(src, host());
	assert.equal(sourceLine(r), `source: repo-gates ${git(src, 'rev-parse', '--short', 'HEAD')}`);
});

test('a copy with no .git gives the package version, not a sha', () => {
	const src = copy();
	const version = JSON.parse(execFileSync('cat', [join(src, 'package.json')], { encoding: 'utf8' })).version;
	const r = install(src, host());
	assert.equal(r.status, 0, r.stderr);
	assert.equal(sourceLine(r), `source: repo-gates ${version} (no git checkout)`);
});

test('an npm package inside the HOST repo is not mistaken for the host checkout', () => {
	const h = host();
	mkdirSync(join(h, 'node_modules'));
	const src = copy(join(h, 'node_modules'));
	const r = install(src, h);
	assert.match(sourceLine(r), /^source: repo-gates \d+\.\d+\.\d+\S* \(no git checkout\)$/, `host sha leaked into the line:\n${r.stdout}`);
});

test('a leaked GIT_DIR, GIT_WORK_TREE and GIT_INDEX_FILE name the host, and the line still names repo-gates', () => {
	const src = checkout();
	const h = host();
	const r = install(src, h, {
		vars: { GIT_DIR: join(h, '.git'), GIT_WORK_TREE: h, GIT_INDEX_FILE: join(h, '.git', 'index') },
	});
	assert.equal(r.status, 0, r.stderr);
	assert.equal(sourceLine(r), `source: repo-gates ${git(src, 'rev-parse', '--short', 'HEAD')}`);
});

test('a leaked GIT_DIR cannot make a copy with no .git look like a checkout', () => {
	const src = copy();
	const h = host();
	const r = install(src, h, { vars: { GIT_DIR: join(h, '.git') } });
	assert.match(sourceLine(r), /\(no git checkout\)$/);
});

test('run through a symlink to bin/repo-gates.js, the line is the checkout the symlink points into', () => {
	const src = checkout();
	const links = mkdtempSync(join(tmpdir(), 'rg-rev-link-'));
	const via = join(links, 'repo-gates');
	symlinkSync(join(src, 'bin', 'repo-gates.js'), via);
	const r = install(src, host(), { via });
	assert.equal(r.status, 0, r.stderr);
	assert.equal(sourceLine(r), `source: repo-gates ${git(src, 'rev-parse', '--short', 'HEAD')}`);
});

test('HEAD moved after a first look: the next run names the new HEAD (a real-host case)', () => {
	const src = checkout();
	const h = host();
	const before = git(src, 'rev-parse', '--short', 'HEAD');
	assert.equal(sourceLine(install(src, h)), `source: repo-gates ${before}`);
	writeFileSync(join(src, 'lib', 'more.js'), 'export {};\n');
	git(src, 'add', '-A');
	git(src, 'commit', '-qm', 'two');
	const after = git(src, 'rev-parse', '--short', 'HEAD');
	assert.notEqual(after, before);
	assert.equal(sourceLine(install(src, h)), `source: repo-gates ${after}`);
});

test('a git call that fails never stops the install, and the line says why there is no sha', () => {
	const src = copy();
	git(src, 'init', '-q'); // a checkout with no commit: HEAD does not resolve
	const r = install(src, host());
	assert.equal(r.status, 0, r.stderr);
	assert.match(sourceLine(r), /^source: repo-gates \S+ \(no sha: .+\)$/);
	assert.doesNotMatch(sourceLine(r), /no git checkout/);
});

test('a checkout whose .git git cannot read says why there is no sha, and the install still runs', () => {
	const src = checkout();
	writeFileSync(join(src, '.git', 'HEAD'), 'garbage\n');
	const r = install(src, host());
	assert.equal(r.status, 0, r.stderr);
	assert.match(sourceLine(r), /^source: repo-gates \S+ \(no sha: .+\)$/);
	assert.doesNotMatch(sourceLine(r), /no git checkout/);
});

test('no git binary at all: the line says it could not run git (the probe, called directly)', () => {
	const line = lineFor(join(checkout(), 'payload'), { git: '/nonexistent/git' });
	assert.match(line, /^source: repo-gates \S+ \(no sha: could not run git: ENOENT\)$/);
});

test('a new untracked directory under payload/ with two files counts as two changes', () => {
	const src = checkout();
	mkdirSync(join(src, 'payload', 'brand-new'));
	writeFileSync(join(src, 'payload', 'brand-new', 'a.txt'), 'a\n');
	writeFileSync(join(src, 'payload', 'brand-new', 'b.txt'), 'b\n');
	const r = install(src, host());
	assert.equal(sourceLine(r), `source: repo-gates ${git(src, 'rev-parse', '--short', 'HEAD')} + 2 uncommitted changes in bin, lib, payload`);
});

test('git status failing after rev-parse worked: the sha is kept and the line says the changes are unknown', () => {
	const src = checkout();
	const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
	const wrapper = join(mkdtempSync(join(tmpdir(), 'rg-rev-git-')), 'git');
	// args are `-C <root> <subcommand> ...`
	writeFileSync(wrapper, `#!/bin/sh\n[ "$3" = status ] && { echo 'fatal: status refused' >&2; exit 128; }\nexec ${realGit} "$@"\n`);
	chmodSync(wrapper, 0o755);
	const line = lineFor(join(src, 'payload'), { git: wrapper });
	assert.equal(line, `source: repo-gates ${git(src, 'rev-parse', '--short', 'HEAD')} (changes unknown: git status failed: fatal: status refused)`);
});
