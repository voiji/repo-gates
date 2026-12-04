// `lane.sh new` clones the main checkout's node_modules by reflink before
// the install, so the install only reconciles the lane's own lockfile. The install
// itself is a stub on PATH: no network, and the stub records what it found.
import './lib/home.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, realpathSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'repo-gates.js');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
const run = (cwd, ...args) => execFileSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8' });
const laneDirOf = (dir, name) => join(dirname(dir), `${basename(dir)}-${name}`);

// Its own port window, apart from the other lane test files.
const BASE = 38000 + (process.pid % 20) * 100;

/** A repo with lanes installed, committed, and a node_modules in the MAIN checkout. */
function fixture({ withModules = true } = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-'));
	writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'fx', version: '1.0.0', scripts: { test: 'echo ok' } }));
	writeFileSync(join(dir, 'eslint.config.js'), 'export default [];\n');
	git(dir, 'init', '-q', '-b', 'main');
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	run(dir, 'init', '--with-lanes');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'lanes');
	if (withModules) {
		const nm = join(dir, 'node_modules');
		mkdirSync(join(nm, 'pkg'), { recursive: true });
		mkdirSync(join(nm, '.bin'));
		writeFileSync(join(nm, 'pkg', 'index.js'), 'module.exports = 1;\n');
		symlinkSync('../pkg/index.js', join(nm, '.bin', 'pkg'));
	}
	return dir;
}

/** Can this filesystem reflink? Same question the script asks, asked of a scratch file. */
function reflinkWorks(dir) {
	const a = join(dir, '.probe-a');
	writeFileSync(a, 'x');
	const flags = process.platform === 'darwin' ? ['-c'] : ['--reflink=always'];
	const ok = spawnSync('cp', [...flags, a, join(dir, '.probe-b')]).status === 0;
	return ok && (process.platform !== 'darwin' || spawnSync('df', ['-T', 'apfs', dir], { encoding: 'utf8' }).stdout.trim().split('\n').length === 2);
}

/** A PATH directory holding a stub installer that logs what it found, plus any extra stubs. */
function shim(extra = {}) {
	const bin = mkdtempSync(join(tmpdir(), 'shim-'));
	const log = join(bin, 'install.log');
	writeFileSync(
		join(bin, 'npm'),
		`#!/bin/bash\n{ echo "ran in $PWD"; echo "pkg: $([ -f node_modules/pkg/index.js ] && echo present || echo absent)"; echo "partial: $([ -e node_modules/partial ] && echo present || echo absent)"; } >> ${JSON.stringify(log)}\n`,
	);
	chmodSync(join(bin, 'npm'), 0o755);
	for (const [name, body] of Object.entries(extra)) {
		writeFileSync(join(bin, name), body);
		chmodSync(join(bin, name), 0o755);
	}
	return { bin, log, env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}` } };
}

let n = 0;
const laneNew = (dir, name, { env = {}, from = dir } = {}) =>
	spawnSync('bash', ['scripts/lane.sh', 'new', name], {
		cwd: from,
		encoding: 'utf8',
		env: { ...process.env, LANE_PORT_BASE: String(BASE + 10 * n++), ...env },
	});

const logOf = (s) => (existsSync(s.log) ? readFileSync(s.log, 'utf8') : '');

test('new clones the main checkout node_modules, then runs the install on that warm tree', (t) => {
	const dir = fixture();
	if (!reflinkWorks(dir)) return t.skip('this filesystem cannot reflink');
	const s = shim();
	const r = laneNew(dir, 'warm', { env: s.env });
	assert.equal(r.status, 0, r.stderr);
	assert.match(r.stdout, /node_modules: reflink clone of .*\/node_modules, then npm install/);
	const lane = laneDirOf(dir, 'warm');
	assert.match(logOf(s), /pkg: present/, 'the install found the cloned tree, not an empty one');
	// A clone is a real directory of real files, never a link to main's.
	assert.ok(lstatSync(join(lane, 'node_modules')).isDirectory());
	assert.ok(!lstatSync(join(lane, 'node_modules')).isSymbolicLink());
	// The symlink was copied as a link, still relative, so it stays inside the lane.
	assert.equal(readlinkSync(join(lane, 'node_modules', '.bin', 'pkg')), '../pkg/index.js');
	// The lane owns its tree: a write in one lane never reaches the other.
	writeFileSync(join(lane, 'node_modules', 'pkg', 'index.js'), 'module.exports = 2;\n');
	writeFileSync(join(lane, 'node_modules', 'only-in-lane'), 'x');
	assert.equal(readFileSync(join(dir, 'node_modules', 'pkg', 'index.js'), 'utf8'), 'module.exports = 1;\n');
	assert.ok(!existsSync(join(dir, 'node_modules', 'only-in-lane')));
});

test('a clone that fails leaves no partial tree and the plain install runs', (t) => {
	const dir = fixture();
	if (!reflinkWorks(dir)) return t.skip('this filesystem cannot reflink');
	// A cp that writes half a tree at its destination, then fails.
	const s = shim({ cp: '#!/bin/bash\ndest="${@: -1}"\nmkdir -p "$dest/partial"\nexit 1\n' });
	const r = laneNew(dir, 'broke', { env: s.env });
	assert.equal(r.status, 0, r.stderr);
	assert.match(r.stdout, /node_modules: plain install \(reflink clone failed, cp exit 1/);
	assert.doesNotMatch(r.stdout, /reflink clone of/);
	assert.match(logOf(s), /partial: absent/, 'the install did not build on a half tree');
	assert.match(logOf(s), /pkg: absent/);
	assert.ok(!existsSync(join(laneDirOf(dir, 'broke'), 'node_modules', 'partial')));
});

test('LANE_NO_CLONE=1 forces the plain install', () => {
	const dir = fixture();
	const s = shim();
	const r = laneNew(dir, 'noclone', { env: { ...s.env, LANE_NO_CLONE: '1' } });
	assert.equal(r.status, 0, r.stderr);
	assert.match(r.stdout, /node_modules: plain install \(LANE_NO_CLONE=1\)/);
	assert.match(logOf(s), /pkg: absent/);
	assert.ok(!existsSync(join(laneDirOf(dir, 'noclone'), 'node_modules', 'pkg')));
});

test('LANE_SKIP_INSTALL=1 skips the clone too: an unreconciled clone would look like a working tree', () => {
	const dir = fixture();
	const s = shim();
	const r = laneNew(dir, 'skip', { env: { ...s.env, LANE_SKIP_INSTALL: '1' } });
	assert.equal(r.status, 0, r.stderr);
	assert.doesNotMatch(r.stdout, /node_modules:/);
	assert.equal(logOf(s), '', 'the installer did not run');
	assert.ok(!existsSync(join(laneDirOf(dir, 'skip'), 'node_modules')), 'and nothing was cloned');
});

test('a main checkout with no node_modules gets the plain install', () => {
	const dir = fixture({ withModules: false });
	const s = shim();
	const r = laneNew(dir, 'bare', { env: s.env });
	assert.equal(r.status, 0, r.stderr);
	assert.match(r.stdout, /node_modules: plain install \(.* has no node_modules to clone\)/);
	assert.match(logOf(s), /pkg: absent/);
});

test('run from inside another lane, the clone source is still the main checkout', (t) => {
	const dir = fixture();
	if (!reflinkWorks(dir)) return t.skip('this filesystem cannot reflink');
	assert.equal(laneNew(dir, 'first', { env: { ...process.env, LANE_SKIP_INSTALL: '1' } }).status, 0);
	const first = laneDirOf(dir, 'first');
	// The first lane has no node_modules (install skipped); only main's is a source.
	const s = shim();
	const r = laneNew(first, 'second', { env: s.env });
	assert.equal(r.status, 0, r.stderr);
	assert.ok(r.stdout.includes(`node_modules: reflink clone of ${join(realpathSync(dir), 'node_modules')}, then npm install`), r.stdout);
	assert.match(logOf(s), /pkg: present/);
});

// --- fix round: "reflink only, never a full copy" is pinned, not assumed --------
//
// A test that a write in the lane is absent in main (test 1) also passes for a
// plain `cp -R`: a full copy is just as independent. So the tests below look at
// WHAT RAN. A recording shim on PATH logs each call to cp, nice, taskpolicy, df,
// stat and rm, then runs the real tool. Chosen over a `df` disk measurement
// because the measurement is noise on this machine (the same clone read -51, -1
// and +1044 MiB with other agents writing), while the recorded arguments are
// exact.
const REAL = (tool) => spawnSync('bash', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).stdout.trim();

/** Shims that log "<tool> <args>" to one file, then exec the real tool. `override` replaces a shim's body. */
function recorders(tools, override = {}) {
	const s = shim();
	const calls = join(s.bin, 'calls.log');
	for (const tool of tools) {
		const real = REAL(tool);
		if (!real) continue;
		const body = override[tool] ?? `exec ${JSON.stringify(real)} "$@"\n`;
		writeFileSync(join(s.bin, tool), `#!/bin/bash\necho "${tool} $*" >> ${JSON.stringify(calls)}\n${body}`);
		chmodSync(join(s.bin, tool), 0o755);
	}
	const seen = () => (existsSync(calls) ? readFileSync(calls, 'utf8') : '');
	return { ...s, seen };
}

const cloneFlag = process.platform === 'darwin' ? '-c' : '--reflink=always';

test('the clone is `cp` with the reflink flag, never a bare `cp -R`, and it is niced but not taskpolicy-throttled', (t) => {
	const dir = fixture();
	if (!reflinkWorks(dir)) return t.skip('this filesystem cannot reflink');
	const s = recorders(['cp', 'nice', 'taskpolicy']);
	const r = laneNew(dir, 'flag', { env: s.env });
	assert.equal(r.status, 0, r.stderr);
	const calls = s.seen().split('\n');
	const cp = calls.filter((l) => /^cp .*node_modules/.test(l));
	assert.equal(cp.length, 1, `exactly one cp of node_modules: ${cp}`);
	assert.ok(cp[0].split(' ').includes(cloneFlag), `cp carried ${cloneFlag}: ${cp[0]}`);
	assert.ok(!cp[0].split(' ').some((a) => a === '-L' || a === '-H' || /^-[a-zA-Z]*[LH]/.test(a)), `cp follows no links: ${cp[0]}`);
	assert.ok(calls.includes(`nice -n 19 cp ${cp[0].slice(3)}`), 'the clone is niced');
	assert.ok(!calls.some((l) => /^taskpolicy .*\bcp\b/.test(l)), 'the clone is not run under taskpolicy -b (that made it 6-20x slower)');
});

test('the install runs under the full throttle wrapper, after a clone and after a plain install alike', () => {
	const throttle = REAL('taskpolicy') ? 'taskpolicy -b nice -n 19 npm install' : 'nice -n 19 npm install';
	for (const noClone of [false, true]) {
		const dir = fixture();
		const s = recorders(['nice', 'taskpolicy']);
		const r = laneNew(dir, noClone ? 'thrp' : 'thrc', { env: { ...s.env, ...(noClone ? { LANE_NO_CLONE: '1' } : {}) } });
		assert.equal(r.status, 0, r.stderr);
		assert.ok(s.seen().split('\n').includes(throttle), `${noClone ? 'plain' : 'clone'} path: install ran as "${throttle}"; saw ${JSON.stringify(s.seen())}`);
	}
});

// The filesystem gate (macOS). `df -T apfs a b` lists a row per path that is on
// APFS; `stat -f %d` is the device. Both asked of the real tools, with a shim
// answering as if the source sat on another filesystem or another volume.
const onApfs = (dir) => process.platform === 'darwin' && reflinkWorks(dir);

test('a source that is not on APFS gets the plain install, not a cp that would copy in full', (t) => {
	const dir = fixture();
	if (!onApfs(dir)) return t.skip('needs macOS on APFS to tell a faked non-APFS source from the real one');
	// df -T apfs lists ONE of the two paths: the other is "not APFS".
	const s = recorders(['cp', 'df'], { df: `if [ "$1" = -T ]; then /bin/df -T apfs "$3" ; else exec /bin/df "$@"; fi\n` });
	const r = laneNew(dir, 'hfs', { env: s.env });
	assert.equal(r.status, 0, r.stderr);
	assert.match(r.stdout, /node_modules: plain install \(not on APFS, so no clonefile\)/);
	assert.doesNotMatch(s.seen(), /^cp .*node_modules/m, 'no cp of node_modules ran');
	assert.match(logOf(s), /pkg: absent/);
});

test('a source on another volume gets the plain install, because clonefile cannot cross volumes', (t) => {
	const dir = fixture();
	if (!onApfs(dir)) return t.skip('needs macOS on APFS to tell a faked second volume from the real one');
	const stat = `case "$*" in *node_modules) echo 111;; *) if [ "$1" = -f ] && [ "$2" = %d ]; then echo 222; else exec /usr/bin/stat "$@"; fi;; esac\n`;
	const s = recorders(['cp', 'stat'], { stat });
	const r = laneNew(dir, 'vol', { env: s.env });
	assert.equal(r.status, 0, r.stderr);
	assert.match(r.stdout, /node_modules: plain install \(the main checkout is on another volume/);
	assert.doesNotMatch(s.seen(), /^cp .*node_modules/m, 'no cp of node_modules ran');
});

test('a main node_modules that is itself a symlink is refused: cloning it would copy the link, not the tree', (t) => {
	const dir = fixture({ withModules: false });
	const real = mkdtempSync(join(tmpdir(), 'elsewhere-'));
	mkdirSync(join(real, 'pkg'));
	writeFileSync(join(real, 'pkg', 'index.js'), 'x');
	symlinkSync(real, join(dir, 'node_modules'));
	const s = shim();
	const r = laneNew(dir, 'lnk', { env: s.env });
	assert.equal(r.status, 0, r.stderr);
	assert.match(r.stdout, /node_modules: plain install \(.* has no node_modules to clone\)/);
	assert.ok(!existsSync(join(laneDirOf(dir, 'lnk'), 'node_modules')), 'the lane got no link to the shared tree');
});

test('a worktree that already has a node_modules (one committed to git) is not cloned into', (t) => {
	const dir = fixture();
	git(dir, 'add', '-f', 'node_modules/pkg/index.js');
	git(dir, 'commit', '-qm', 'track node_modules');
	const s = recorders(['cp']);
	const r = laneNew(dir, 'has', { env: s.env });
	assert.equal(r.status, 0, r.stderr);
	assert.match(r.stdout, /node_modules: plain install \(the new worktree already has a node_modules\)/);
	assert.doesNotMatch(s.seen(), /^cp .*node_modules/m, 'no cp ran into the existing directory');
	assert.ok(!existsSync(join(laneDirOf(dir, 'has'), 'node_modules', 'node_modules')), 'no nested node_modules/node_modules');
});

test('a partial tree that cannot be removed stops `new`: non-zero, says where it is, no install', (t) => {
	const dir = fixture();
	if (!reflinkWorks(dir)) return t.skip('this filesystem cannot reflink');
	// cp leaves half a tree and fails; rm of node_modules then fails too.
	const s = recorders(['cp', 'rm'], {
		cp: 'dest="${@: -1}"\nmkdir -p "$dest/partial"\nexit 1\n',
		rm: 'case "$*" in *node_modules*) exit 1;; esac\nexec /bin/rm "$@"\n',
	});
	const r = laneNew(dir, 'stuck', { env: s.env });
	const lane = laneDirOf(dir, 'stuck');
	assert.notEqual(r.status, 0, 'new exits non-zero');
	assert.ok(r.stderr.includes(`${lane}/node_modules`), `stderr names the partial tree: ${r.stderr}`);
	assert.match(r.stderr, /partial tree is still at/);
	assert.doesNotMatch(r.stdout, /partial tree removed/, 'and does not claim it removed it');
	assert.doesNotMatch(r.stdout, /plain install/, 'and does not announce an install');
	assert.equal(logOf(s), '', 'the install did not run');
	assert.ok(existsSync(join(lane, 'node_modules', 'partial')), 'the partial tree really is still there');
});
