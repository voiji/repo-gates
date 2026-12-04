// Hook receipts through a REAL lefthook, and the gate in a REAL shallow clone.
// test/receipts.test.js wires a two-line stand-in for lefthook's hook and pins
// an absent sha to imitate a shallow clone; this file does neither. The
// lefthook binary is borrowed read-only through test/lib/borrow.js,
// as test/hooks.test.js does.
import './lib/home.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { borrow } from './lib/borrow.js';
import { bdEnv } from './lib/home.js';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'repo-gates.js');
const GATE = 'scripts/check-hook-receipts.mjs';
const { dir: UPSTREAM_MODULES, skip: lefthookSkip } = borrow(['lefthook/bin/index.js']);

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const cleanEnv = () => {
	const env = bdEnv();
	delete env.HOOK_RECEIPTS_CUTOFF;
	delete env.PUBLISHED_REF;
	return env;
};
const gate = (cwd) => {
	const r = spawnSync(process.execPath, [GATE], { cwd, encoding: 'utf8', env: cleanEnv() });
	return { status: r.status, out: r.stdout + r.stderr };
};
const trailer = (dir, rev) => git(dir, 'log', '-1', '--format=%(trailers:key=Hook-Receipt,valueonly)', rev);

/** A host with lefthook as a real dependency, history before the install, repo-gates installed. */
function host() {
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-rcpt-lh-'));
	writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'fx', version: '1.0.0', scripts: { test: 'echo ok' }, devDependencies: { lefthook: '^1.0.0' } }));
	writeFileSync(join(dir, '.gitignore'), 'node_modules\n');
	mkdirSync(join(dir, 'node_modules/.bin'), { recursive: true });
	symlinkSync(join(UPSTREAM_MODULES, 'lefthook'), join(dir, 'node_modules/lefthook'));
	symlinkSync('../lefthook/bin/index.js', join(dir, 'node_modules/.bin/lefthook'));
	git(dir, 'init', '-q', '-b', 'main');
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'before the install');
	return dir;
}
const commitFile = (dir, name, msg, ...flags) => {
	writeFileSync(join(dir, name), `${name}\n`);
	git(dir, 'add', name);
	git(dir, 'commit', '-q', ...flags, '-m', msg);
	return git(dir, 'rev-parse', 'HEAD');
};
/** init (which runs the real `lefthook install`), then commit the install through the hooks. */
function installedWithLefthook() {
	const dir = host();
	const r = spawnSync(process.execPath, [CLI, 'init'], { cwd: dir, encoding: 'utf8', env: cleanEnv() });
	assert.equal(r.status, 0, r.stderr);
	return { dir, out: r.stdout };
}

test('real lefthook: a normal commit gets its Hook-Receipt from lefthook\'s commit-msg hook; --no-verify is red', { skip: lefthookSkip }, () => {
	const { dir } = installedWithLefthook();
	// The hook on disk is lefthook's own, not a test stand-in.
	const hook = readFileSync(join(dir, '.git/hooks/commit-msg'), 'utf8');
	assert.match(hook, /call_lefthook run "commit-msg"/);
	assert.match(hook, /lefthook/);

	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'install repo-gates');
	const install = git(dir, 'rev-parse', 'HEAD');
	assert.equal(trailer(dir, 'HEAD'), 'lefthook', 'the install commit itself is receipted by lefthook');

	commitFile(dir, 'a.txt', 'a normal commit');
	assert.equal(trailer(dir, 'HEAD'), 'lefthook', 'lefthook\'s commit-msg hook wrote the trailer');
	let r = gate(dir);
	assert.equal(r.status, 0, r.out);
	assert.match(r.out, new RegExp(`ok  1 commit\\(s\\) after cutoff ${install.slice(0, 8)}, every one carries a Hook-Receipt trailer`));
	const all = spawnSync('bash', ['scripts/gates.sh'], { cwd: dir, encoding: 'utf8', env: cleanEnv() });
	assert.match(all.stdout + all.stderr, /hook-receipts\s+ok/);

	const bare = commitFile(dir, 'b.txt', 'made with hooks off', '--no-verify');
	assert.equal(trailer(dir, 'HEAD'), '', 'no hook ran, so no trailer');
	r = gate(dir);
	assert.equal(r.status, 1, r.out);
	assert.match(r.out, new RegExp(`${bare.slice(0, 8)}  no Hook-Receipt trailer\\n  says:  made with hooks off`));
	assert.match(r.out, new RegExp(`check-hook-receipts FAILED — 1 of 2 commit\\(s\\) after ${install.slice(0, 8)}`));
});

const shallowClone = (dir) => {
	const clone = join(mkdtempSync(join(tmpdir(), 'repo-gates-rcpt-shallow-')), 'clone');
	git(dir, 'rev-parse', 'HEAD');
	execFileSync('git', ['clone', '-q', '--depth', '1', `file://${dir}`, clone], { encoding: 'utf8' });
	assert.equal(git(clone, 'rev-parse', '--is-shallow-repository'), 'true');
	assert.equal(git(clone, 'rev-list', '--count', 'HEAD'), '1');
	return clone;
};

test('real shallow clone, cutoff pinned to the install commit (absent from the clone): the gate says SKIP, never ok', { skip: lefthookSkip }, () => {
	const dir = host();
	assert.equal(spawnSync(process.execPath, [CLI, 'init'], { cwd: dir, encoding: 'utf8', env: cleanEnv() }).status, 0);
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'install repo-gates', '--no-verify');
	const install = git(dir, 'rev-parse', 'HEAD');
	// The install is committed with the cutoff pinned to it, then two more
	// commits bury it past --depth 1.
	const src = readFileSync(join(dir, GATE), 'utf8');
	writeFileSync(join(dir, GATE), src.replace("const CUTOFF = '';", `const CUTOFF = '${install}';`));
	git(dir, 'add', GATE);
	commitFile(dir, 'a.txt', 'pin the cutoff', '--no-verify');
	commitFile(dir, 'b.txt', 'later work', '--no-verify');

	const clone = shallowClone(dir);
	assert.notEqual(spawnSync('git', ['cat-file', '-e', `${install}^{commit}`], { cwd: clone }).status, 0, 'the install commit is not in the clone');
	const r = gate(clone);
	assert.equal(r.status, 0, r.out);
	assert.equal(r.out.trimEnd().split('\n').at(-1), `SKIP: cutoff ${install.slice(0, 8)} not in this clone (shallow? no history to walk)`);
	assert.doesNotMatch(r.out, /^ok /m);
});

test('real shallow clone, cutoff derived: the gate says SKIP (shallow), never ok', { skip: lefthookSkip }, () => {
	const dir = host();
	assert.equal(spawnSync(process.execPath, [CLI, 'init'], { cwd: dir, encoding: 'utf8', env: cleanEnv() }).status, 0);
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'install repo-gates', '--no-verify');
	commitFile(dir, 'a.txt', 'later work', '--no-verify');
	const head = git(dir, 'rev-parse', 'HEAD');
	const clone = shallowClone(dir);
	const r = gate(clone);
	assert.equal(r.status, 0, r.out);
	assert.equal(r.out.trimEnd().split('\n').at(-1), 'SKIP: shallow clone, cutoff not derivable — NO commit was checked for a Hook-Receipt trailer');
	assert.doesNotMatch(r.out, /^ok /m);
	assert.doesNotMatch(r.out, new RegExp(head.slice(0, 8)));
});
