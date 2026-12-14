// Lane tests that need their own file: the git guard inside a lane shell, the
// dev-server hint per package manager, `lane.sh prune --yes`, another tool's lane at the same path, and the e2e-lease
// watchdog. The older lane tests (new, rm, port release) live in install.test.js.
import './lib/home.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'repo-gates.js');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
const run = (cwd, ...args) => execFileSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8' });

function laneFixture(lock) {
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-'));
	writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'fx', version: '1.0.0', scripts: { test: 'echo ok' } }, null, 2));
	writeFileSync(join(dir, 'eslint.config.js'), 'export default [];\n');
	if (lock) writeFileSync(join(dir, lock), '');
	git(dir, 'init', '-q', '-b', 'main');
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	run(dir, 'init', '--with-lanes');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'lanes');
	return dir;
}

// A port range no real lane uses (`rm` kills whatever listens on a lane's port).
const ENV = { ...process.env, LANE_SKIP_INSTALL: '1', LANE_PORT_BASE: String(30000 + (process.pid % 25) * 100) };
const lane = (cwd, ...args) => execFileSync('bash', ['scripts/lane.sh', ...args], { cwd, encoding: 'utf8', env: ENV });
const laneDirOf = (dir, name) => join(dirname(dir), `${basename(dir)}-${name}`);

/** Run a command in a lane shell: `.lane-env` sourced first, as a user does. */
const inLane = (laneDir, cmd) => spawnSync('bash', ['-c', `. ./.lane-env; ${cmd}`], { cwd: laneDir, encoding: 'utf8' });

// --- git-guard.sh -----------------------------------------------------------

test('a lane shell refuses a git discard form with the guard message, and allows other git', () => {
	const dir = laneFixture();
	lane(dir, 'new', 'g');
	const laneDir = laneDirOf(dir, 'g');
	assert.match(readFileSync(join(laneDir, '.lane-env'), 'utf8'), /^\. .*\/scripts\/git-guard\.sh$/m);
	writeFileSync(join(laneDir, 'package.json'), 'precious\n');

	const refused = inLane(laneDir, 'git checkout -- package.json');
	assert.notEqual(refused.status, 0);
	assert.match(refused.stderr, /git-guard: REFUSED — git checkout -- <paths> inside lane 'g'/);
	assert.equal(readFileSync(join(laneDir, 'package.json'), 'utf8'), 'precious\n', 'the dirty line survived');

	// From a subdirectory too: the source line inside .lane-env is absolute.
	const sub = spawnSync('bash', ['-c', `. ${JSON.stringify(join(laneDir, '.lane-env'))}; cd scripts; git reset --hard`], {
		cwd: laneDir,
		encoding: 'utf8',
	});
	assert.match(sub.stderr, /git-guard: REFUSED — git reset --hard/);

	const allowed = inLane(laneDir, 'git status --short && git log -1 --format=%s');
	assert.equal(allowed.status, 0, allowed.stderr);
	assert.doesNotMatch(allowed.stderr, /git-guard/);

	// Outside a lane shell (no $LANE) the shim is inert.
	const bare = spawnSync('bash', ['-c', `. ${JSON.stringify(join(laneDir, 'scripts/git-guard.sh'))}; git status --short`], {
		cwd: laneDir,
		encoding: 'utf8',
		env: { ...process.env, LANE: '' },
	});
	assert.equal(bare.status, 0);
	execFileSync('bash', ['-c', `rm -f package.json; git checkout -q -- package.json`], { cwd: laneDir });
	lane(dir, 'rm', 'g');
});

// --- dev-server hint -----------------------------------------------

test('the printed dev-server hint carries `-- --port` on npm only', () => {
	const cases = [
		[undefined, /npm run dev -- --port \d+ --strictPort/],
		['pnpm-lock.yaml', /pnpm run dev --port \d+ --strictPort/],
		['yarn.lock', /yarn dev --port \d+ --strictPort/],
	];
	for (const [lock, want] of cases) {
		const dir = laneFixture(lock);
		const out = lane(dir, 'new', 'h');
		assert.match(out, want, `${lock ?? 'npm'} host`);
		if (lock) assert.doesNotMatch(out, / -- --port/, `${lock} passes flags through without \`--\``);
		lane(dir, 'rm', 'h');
	}
});

// --- prune --yes ---------------------------------------------------

const commitIn = (d, name) => {
	writeFileSync(join(d, name), `${name}\n`);
	git(d, 'add', name);
	git(d, 'commit', '-qm', name);
};

test('prune --yes removes a lane merged with --no-ff and deletes its branch, and keeps the rest', () => {
	const dir = laneFixture();
	for (const n of ['done', 'open', 'fresh']) lane(dir, 'new', n);
	const done = laneDirOf(dir, 'done');
	const open = laneDirOf(dir, 'open');
	const fresh = laneDirOf(dir, 'fresh');
	commitIn(done, 'a.txt');
	commitIn(open, 'b.txt');
	git(dir, 'merge', '--no-ff', '-q', '-m', 'merge done', 'lane/done');

	const dry = lane(dir, 'prune');
	assert.match(dry, /prune\s+done\s+lane\/done\s+merged into main/);
	assert.match(dry, /keep\s+open\s+lane\/open\s+1 commit\(s\) not on main/);
	assert.match(dry, /keep\s+fresh\s+lane\/fresh\s+no commits since the lane was created/);
	assert.match(dry, /dry run/);
	assert.ok(existsSync(done), 'a dry run removes nothing');

	const out = lane(dir, 'prune', '--yes');
	assert.match(out, /removed lane 'done'/);
	assert.match(out, /deleted branch lane\/done/);
	assert.match(out, /removed 1 lane\(s\)/);
	assert.equal(existsSync(done), false, 'the merged lane directory is gone');
	assert.equal(existsSync(open), true);
	assert.equal(existsSync(fresh), true);
	const branches = git(dir, 'branch', '--list', 'lane/*');
	assert.doesNotMatch(branches, /lane\/done/);
	assert.match(branches, /lane\/open/);
	assert.match(branches, /lane\/fresh/);

	lane(dir, 'rm', 'fresh');
});

test('prune --yes refuses to remove a merged lane with uncommitted changes', () => {
	const dir = laneFixture();
	lane(dir, 'new', 'dirty');
	const d = laneDirOf(dir, 'dirty');
	commitIn(d, 'a.txt');
	git(dir, 'merge', '--no-ff', '-q', '-m', 'merge dirty', 'lane/dirty');
	writeFileSync(join(d, 'unsaved.txt'), 'precious');
	assert.match(lane(dir, 'prune', '--yes'), /keep\s+dirty\s+lane\/dirty\s+uncommitted changes/);
	assert.ok(existsSync(join(d, 'unsaved.txt')));
	assert.match(git(dir, 'branch', '--list', 'lane/dirty'), /lane\/dirty/);
	execFileSync('bash', ['-c', `rm -rf ${JSON.stringify(d)}`]);
	git(dir, 'worktree', 'prune');
});

// Another tool can make a worktree at the same <parent>/<repo>-<lane> path, with a .lane-env of its own that names an
// account and no port. The content below is the shape such a tool writes.
const foreignEnv = (name) => `# Source before working in this lane:  . ./.lane-env\nexport LANE=${name}\nexport LANE_ACCOUNT=personal\n`;
const FOREIGN_ENV = foreignEnv('foreign');
function foreignLane(dir, name = 'foreign') {
	const d = laneDirOf(dir, name);
	git(dir, 'worktree', 'add', '-q', '-b', `other/${name}`, d);
	writeFileSync(join(d, '.lane-env'), foreignEnv(name));
	// That tool keeps its .lane-env out of `git status` the same way lane.sh does.
	const exclude = resolve(d, git(d, 'rev-parse', '--git-path', 'info/exclude').trim());
	mkdirSync(dirname(exclude), { recursive: true });
	appendFileSync(exclude, '.lane-env\n');
	return d;
}
const laneRun = (cwd, ...args) => spawnSync('bash', ['scripts/lane.sh', ...args], { cwd, encoding: 'utf8', env: ENV });

test("another tool's lane at the same path: list marks it, prune --yes and rm leave it, each saying why", () => {
	const dir = laneFixture();
	const d = foreignLane(dir);
	commitIn(d, 'theirs.txt');
	git(dir, 'merge', '--no-ff', '-q', '-m', 'merge theirs', 'other/foreign');

	assert.match(lane(dir, 'list'), /^foreign\s+-\s+other\/foreign\s+.*\(not managed here: not made by scripts\/lane\.sh\)$/m);
	const out = lane(dir, 'prune', '--yes');
	assert.match(out, /keep\s+foreign\s+other\/foreign\s+not made by scripts\/lane\.sh \(no E2E_PORT line in its \.lane-env\): left to the tool that made it/);
	assert.match(out, /removed 0 lane\(s\)/);
	const rm = laneRun(dir, 'rm', 'foreign');
	assert.equal(rm.status, 1, rm.stdout + rm.stderr);
	assert.match(rm.stderr, /lane 'foreign' was not made by scripts\/lane\.sh .*\n {2}left alone\. Remove it with the tool that made it\./);
	assert.ok(existsSync(join(d, '.lane-env')), 'the worktree is still there');
	assert.equal(readFileSync(join(d, '.lane-env'), 'utf8'), FOREIGN_ENV);
	assert.match(git(dir, 'branch', '--list', 'other/foreign'), /other\/foreign/);
});

const portOf = (laneDir) => /^export E2E_PORT=(\d+)$/m.exec(readFileSync(join(laneDir, '.lane-env'), 'utf8'))[1];

test('a lane from the first lane.sh (no LANE_BASE, no git-guard line) is still ours and pruned as before', () => {
	const dir = laneFixture();
	lane(dir, 'new', 'old');
	const d = laneDirOf(dir, 'old');
	writeFileSync(join(d, '.lane-env'), `export LANE=old\nexport E2E_PORT=${portOf(d)}\nexport PS1="[old] \\$PS1"\n`);
	commitIn(d, 'a.txt');
	git(dir, 'merge', '--no-ff', '-q', '-m', 'merge old', 'lane/old');
	assert.doesNotMatch(lane(dir, 'list'), /not managed here/);
	const out = lane(dir, 'prune', '--yes');
	assert.match(out, /removed lane 'old'/);
	assert.match(out, /deleted branch lane\/old/);
	assert.equal(existsSync(d), false);
});

test("the port search treats another tool's lane as holding no port", () => {
	const dir = laneFixture();
	lane(dir, 'new', 'probe');
	const first = portOf(laneDirOf(dir, 'probe'));
	lane(dir, 'rm', 'probe');
	// 'other82' hashes to the same proposed port as 'probe'. A port search that guessed a port for a lane with no
	// recorded one would see that port as taken and step 'probe' off it.
	const proposed = (name) => Number(execFileSync('bash', ['-c', `printf '%s' ${name} | cksum | cut -d' ' -f1`], { encoding: 'utf8' })) % 60;
	assert.equal(proposed('other82'), proposed('probe'), 'the two names collide, or the test proves nothing');
	foreignLane(dir, 'other82');
	lane(dir, 'new', 'probe');
	assert.equal(portOf(laneDirOf(dir, 'probe')), first, 'the same port as without the foreign lane');
	lane(dir, 'rm', 'probe');
});

test('prune exits 1 naming LANE_MAIN when that branch does not exist', () => {
	const dir = laneFixture();
	const r = spawnSync('bash', ['scripts/lane.sh', 'prune', '--yes'], {
		cwd: dir,
		encoding: 'utf8',
		env: { ...ENV, LANE_MAIN: 'no-such-branch' },
	});
	assert.equal(r.status, 1);
	assert.match(r.stderr, /no branch 'no-such-branch'.*set LANE_MAIN/);
});

// --- e2e-lease watchdog --------------------------------------------

function lease(dir, watchdogS, ...args) {
	const tmp = mkdtempSync(join(tmpdir(), 'lease-tmp-'));
	const t0 = Date.now();
	const r = spawnSync('bash', ['scripts/e2e-lease.sh', ...args], {
		cwd: dir,
		encoding: 'utf8',
		timeout: 12000,
		env: { ...process.env, TMPDIR: tmp, E2E_LEASE_WATCHDOG_S: String(watchdogS), E2E_PORT: '' },
	});
	return { ...r, ms: Date.now() - t0, tmp };
}

test('e2e-lease watchdog kills a run still alive at the bound, says so, and releases the lease', () => {
	const dir = laneFixture();
	const r = lease(dir, 1, 'with', 'probe', '--', 'sleep', '30');
	assert.notEqual(r.error?.code, 'ETIMEDOUT', 'the wrapper returned instead of waiting out the sleep');
	assert.equal(r.status, 137, 'the killed run exits 128+9');
	assert.match(r.stderr, /e2e-lease: WATCHDOG fired after 1s — 'sleep 30'/);
	assert.match(r.stderr, /E2E_LEASE_WATCHDOG_S=<seconds>/);
	const status = spawnSync('bash', ['scripts/e2e-lease.sh', 'status'], {
		cwd: dir,
		encoding: 'utf8',
		env: { ...process.env, TMPDIR: r.tmp },
	});
	assert.equal(status.stdout.trim(), 'free', 'the lease was released on the way out');
});

test('e2e-lease: a run that finishes before the bound neither fires the watchdog nor hangs a pipe reader', () => {
	const dir = laneFixture();
	// Bound far above the timeout: an orphaned watchdog `sleep` holding the
	// caller's pipe would make this spawnSync time out.
	const r = lease(dir, 25, 'with', 'probe', '--', 'true');
	assert.notEqual(r.error?.code, 'ETIMEDOUT', `hung for ${r.ms}ms on a run that took milliseconds`);
	assert.equal(r.status, 0, r.stderr);
	assert.ok(r.ms < 10000, `took ${r.ms}ms`);
	assert.doesNotMatch(r.stderr, /WATCHDOG/);
});
