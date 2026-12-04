// The e2e freshness set, by inversion in scratch installs and with NO browser:
// the stamp is fabricated in the shape scripts/check-e2e-freshness.mjs writes
// (sha/passed/failed/skipped/at in the worktree's git dir), and the writer is
// fed a fabricated Playwright JSON report. Each refusal is asserted WITH the
// gate's own message; a non-zero exit alone proves nothing.
import './lib/home.js';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'repo-gates.js');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const ENV = { ...process.env, GIT_DIR: undefined, GIT_WORK_TREE: undefined, E2E_FRESHNESS_BYPASS: '', E2E_PORT: '', E2E_LEASE_BYPASS: '', E2E_LEASE_LOCK: '', E2E_LEASE_HELD_BY: '' };
const init = (cwd, args = [], env = {}) =>
	execFileSync(process.execPath, [CLI, 'init', ...args], { cwd, encoding: 'utf8', env: { ...ENV, ...env } });
/** Run a command; never throws. `out` is stdout + stderr, `last` the last stdout line. */
const run = (cwd, cmd, args = [], env = {}) => {
	const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', env: { ...ENV, ...env } });
	return { code: r.status, out: `${r.stdout}${r.stderr}`, last: r.stdout.trim().split('\n').pop() };
};
const gate = (cwd, args = [], env = {}) => run(cwd, process.execPath, ['scripts/check-e2e-freshness.mjs', ...args], env);
const write = (cwd, rel, body) => {
	mkdirSync(dirname(join(cwd, rel)), { recursive: true });
	writeFileSync(join(cwd, rel), body);
};
const commit = (cwd, msg) => {
	git(cwd, 'add', '-A');
	git(cwd, 'commit', '-qm', msg);
};
const STALE = 'e2e freshness: STALE — the browser has not seen this tree.';

const made = [];
after(() => {
	for (const d of made) rmSync(d, { recursive: true, force: true });
});

/** A Playwright repo with history and the freshness set committed on top. */
function installed(env = {}) {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), 'repo-gates-fresh-')));
	made.push(dir);
	write(
		dir,
		'package.json',
		JSON.stringify({ name: 'fx', version: '1.0.0', scripts: { test: 'echo ok' }, devDependencies: { '@playwright/test': '^1.40.0' } }, null, 2),
	);
	write(dir, 'src/app.js', 'export const a = 1;\n');
	write(dir, 'docs/notes.md', 'notes\n');
	git(dir, 'init', '-q', '-b', 'main');
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	commit(dir, 'init');
	const out = init(dir, ['--with-lanes'], env);
	commit(dir, 'install');
	return { dir, out };
}

/** The stamp exactly as `--stamp-from` writes it, for HEAD unless told otherwise. */
function stamp(dir, { sha = git(dir, 'rev-parse', 'HEAD'), passed = 3, failed = 0, skipped = 0 } = {}) {
	writeFileSync(join(dir, '.git', 'e2e-ok'), `sha=${sha}\npassed=${passed}\nfailed=${failed}\nskipped=${skipped}\nat=2026-11-20T00:00:00.000Z\n`);
	return sha;
}

const freePort = () =>
	new Promise((resolve) => {
		const s = createServer();
		s.listen(0, '127.0.0.1', () => {
			const { port } = s.address();
			s.close(() => resolve(port));
		});
	});
const hasLsof = spawnSync('lsof', ['-v']).error === undefined;

// ---------------------------------------------------------------- install ---

test('Playwright installs the freshness set: the gate row, its CI skip, the lease, every token filled', () => {
	const { dir, out } = installed({ E2E_DEFAULT_PORT: '47321' });
	const gates = readFileSync(join(dir, 'scripts/gates.sh'), 'utf8');
	assert.match(gates, /^NAMES=\(.*\be2e-freshness\b.*\)$/m);
	assert.match(gates, /^NAMES=\(.*\bbaseline-commits\b.*\)$/m, 'e2e-baseline.json is a ratchet baseline, so its guard comes with it');
	assert.match(gates, /^CI_SKIP_NAMES=\(e2e-freshness\)$/m);
	assert.match(gates, /^CI_SKIP_WHY=\(\n\t"reads a stamp in the WORKTREE's git dir/m);
	for (const f of [
		'scripts/check-e2e-freshness.mjs',
		'scripts/e2e-full.sh',
		'scripts/e2e-environment.mjs',
		'scripts/app-identity.mjs',
		'scripts/e2e-baseline.json',
		'scripts/lib/browser-reach.mjs',
		'scripts/lib/ratchet.mjs',
		'scripts/lib/git-env.mjs',
		'scripts/e2e-lease.sh',
		'tests/e2e/lease-check.ts',
	]) {
		assert.ok(existsSync(join(dir, f)), f);
		assert.doesNotMatch(readFileSync(join(dir, f), 'utf8'), /@@/, `${f}: every installer token was filled`);
	}
	assert.ok(statSync(join(dir, 'scripts/e2e-full.sh')).mode & 0o100, 'e2e-full.sh is executable');
	const identity = readFileSync(join(dir, 'scripts/app-identity.mjs'), 'utf8');
	assert.match(identity, /^export const APP_NAME = "fx";$/m);
	assert.match(identity, /^export const DEFAULT_PORT = '47321';$/m);
	const reach = readFileSync(join(dir, 'scripts/lib/browser-reach.mjs'), 'utf8');
	assert.match(reach, /\["src\/",/);
	assert.match(reach, /\["tests\/e2e\/",/);
	assert.match(reach, /\["package\.json",/);
	assert.doesNotMatch(reach, /\["docs\/"/, 'docs reach no browser');
	assert.doesNotMatch(out, /\(exists — --force to overwrite\)/, 'each shared file is copied once');
	assert.match(out, /assertLeaseHeldByThisRun\(\);/, 'the globalSetup line to add is printed');
	// The ci-skips gate holds over the install: the new check script has its row.
	const skips = run(dir, process.execPath, ['scripts/check-ci-skips.mjs']);
	assert.equal(skips.code, 0, skips.out);
	assert.match(skips.out, /1 CI skips declared/);
	const ci = run(dir, 'bash', ['scripts/gates.sh', '--ci']);
	assert.equal(ci.code, 0, ci.out);
	assert.match(ci.out, /e2e-freshness\s+skip \(ci\) — reads a stamp/);
});

test('without Playwright nothing of the set is installed and the CI skip list stays empty', () => {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), 'repo-gates-fresh-')));
	made.push(dir);
	write(dir, 'package.json', JSON.stringify({ name: 'fx', version: '1.0.0', scripts: { test: 'echo ok' } }));
	git(dir, 'init', '-q');
	init(dir, ['--with-lanes']);
	const gates = readFileSync(join(dir, 'scripts/gates.sh'), 'utf8');
	assert.doesNotMatch(gates.match(/^NAMES=\(.*\)$/m)[0], /e2e-freshness/);
	assert.match(gates, /^CI_SKIP_NAMES=\(\)$/m);
	assert.match(gates, /^CI_SKIP_WHY=\(\)$/m);
	for (const f of ['scripts/check-e2e-freshness.mjs', 'scripts/e2e-full.sh', 'scripts/app-identity.mjs', 'tests/e2e/lease-check.ts']) {
		assert.ok(!existsSync(join(dir, f)), f);
	}
});

test('a stated port survives a --force re-install; a non-number is refused', () => {
	const { dir } = installed({ E2E_DEFAULT_PORT: '47322' });
	init(dir, ['--force']);
	assert.match(readFileSync(join(dir, 'scripts/app-identity.mjs'), 'utf8'), /^export const DEFAULT_PORT = '47322';$/m);
	const bad = run(dir, process.execPath, [CLI, 'init', '--force'], { E2E_DEFAULT_PORT: 'http' });
	assert.equal(bad.code, 1);
	assert.match(bad.out, /E2E_DEFAULT_PORT='http' is not a port number/);
});

// ------------------------------------------------------------ the gate ---

test('fresh install, no stamp, unseeded baseline: SKIP naming the seed command, never ok', () => {
	const { dir } = installed();
	const r = gate(dir);
	assert.equal(r.code, 0, r.out);
	assert.equal(
		r.last,
		'SKIP: no e2e sweep recorded yet — seed with bash scripts/e2e-full.sh, then node scripts/check-e2e-freshness.mjs --write --raise-baseline',
	);
	// A browser-reachable change does not make it red: nothing is recorded to be stale against.
	write(dir, 'src/app.js', 'export const a = 2;\n');
	commit(dir, 'src');
	assert.equal(gate(dir).code, 0);
	const g = run(dir, 'bash', ['scripts/gates.sh', '--no-stamp']);
	assert.equal(g.code, 0, g.out);
	assert.match(g.out, /e2e-freshness\s+skip .*— no e2e sweep recorded yet/);
});

test('e2e-freshness inversion: a browser-reachable change after the stamp is STALE; gone, green', () => {
	const { dir } = installed();
	const stamped = stamp(dir);
	const green = gate(dir);
	assert.equal(green.code, 0, green.out);
	assert.match(green.out, /e2e freshness OK: 3 passed, 0 failed, 0 skipped at .*, 0 commits back/);

	write(dir, 'src/app.js', 'export const a = 2;\n');
	commit(dir, 'a change the browser can reach');
	const red = gate(dir);
	assert.equal(red.code, 1);
	assert.match(red.out, new RegExp(STALE));
	assert.match(red.out, /changed since the stamp, and the browser can reach it \(1 of 1 changed files\):\n\s+src\/app\.js/);

	git(dir, 'reset', '-q', '--hard', stamped);
	const back = gate(dir);
	assert.equal(back.code, 0, back.out);
	assert.match(back.out, /e2e freshness OK/);
});

test('a change the browser cannot reach keeps the stamp fresh, including a .md under src/', () => {
	const { dir } = installed();
	stamp(dir);
	write(dir, 'docs/notes.md', 'more notes\n');
	write(dir, 'src/DESIGN.md', 'a spec, not the application\n');
	commit(dir, 'docs only');
	const r = gate(dir);
	assert.equal(r.code, 0, r.out);
	assert.match(r.out, /e2e freshness OK: .*1 commit back, nothing the browser can reach changed since/);
	assert.match(r.out, /NOTICE: scripts\/e2e-baseline\.json is unseeded/);
});

test('an uncommitted browser-reachable edit is stale too, named as uncommitted', () => {
	const { dir } = installed();
	stamp(dir);
	write(dir, 'src/app.js', 'export const a = 3;\n');
	const r = gate(dir);
	assert.equal(r.code, 1);
	assert.match(r.out, new RegExp(STALE));
	assert.match(r.out, /uncommitted in the working tree, and the browser can reach it:\n\s+src\/app\.js/);
});

test('a BROKEN stamp says broken, not stale; a stamp off this history says so', () => {
	const { dir } = installed();
	writeFileSync(join(dir, '.git', 'e2e-ok'), 'sha=abc\n');
	const broken = gate(dir);
	assert.equal(broken.code, 1);
	assert.match(broken.out, /e2e freshness: the stamp is BROKEN, not stale\.\n\s+missing key 'passed'/);
	stamp(dir, { passed: 0 });
	assert.match(gate(dir).out, /'passed' is 0 — a run that verified nothing is not a run/);
	stamp(dir, { sha: 'f'.repeat(40) });
	assert.match(gate(dir).out, /the stamped commit is not in this repository/);
});

test('the bypass is loud and its LAST line is BYPASS:', () => {
	const { dir } = installed();
	const r = gate(dir, [], { E2E_FRESHNESS_BYPASS: '1' });
	assert.equal(r.code, 0);
	assert.equal(r.last, 'BYPASS: E2E_FRESHNESS_BYPASS set — no e2e sweep claim on this tree');
});

// ----------------------------------------------------- seeding, ratchet ---

test('seeding needs --raise-baseline, writes a commit baseline-commits accepts, then a regression is red', () => {
	const { dir } = installed();
	stamp(dir, { failed: 1 });
	const plain = gate(dir, ['--write']);
	assert.equal(plain.code, 1);
	assert.match(plain.out, /ADDED {3}failed {2}\(failing e2e tests: 1\)/);
	const seeded = gate(dir, ['--write', '--raise-baseline']);
	assert.equal(seeded.code, 0, seeded.out);
	assert.match(seeded.out, /wrote scripts\/e2e-baseline\.json: maxFailed null -> 1/);
	const base = JSON.parse(readFileSync(join(dir, 'scripts/e2e-baseline.json'), 'utf8'));
	assert.equal(base.maxFailed, 1);
	assert.equal(base.baselineCommit, git(dir, 'rev-parse', '--short', 'HEAD'));
	commit(dir, 'seed');
	const bc = run(dir, process.execPath, ['scripts/check-baseline-commits.mjs']);
	assert.equal(bc.code, 0, bc.out);
	assert.doesNotMatch(bc.last, /^SKIP: /);

	stamp(dir, { failed: 2 });
	const reg = gate(dir);
	assert.equal(reg.code, 1);
	assert.match(reg.out, /e2e freshness: REGRESSION — the recorded run has more failures than the baseline\./);
	stamp(dir, { failed: 1 });
	assert.equal(gate(dir).code, 0);
});

test('seeded baseline, no stamp: owed and red only after a browser-reachable change since the baseline', () => {
	const { dir } = installed();
	stamp(dir);
	assert.equal(gate(dir, ['--write', '--raise-baseline']).code, 0);
	commit(dir, 'seed');
	rmSync(join(dir, '.git', 'e2e-ok'));

	const covered = gate(dir);
	assert.equal(covered.code, 0, covered.out);
	assert.match(covered.out, /no stamp in this worktree, but nothing the browser can reach changed since/);
	assert.match(covered.last, /^NOTICE: no e2e stamp in this worktree; covered by the baseline's sweep at [0-9a-f]+$/);

	write(dir, 'src/app.js', 'export const a = 4;\n');
	commit(dir, 'reachable');
	const owed = gate(dir);
	assert.equal(owed.code, 1);
	assert.match(owed.out, /e2e freshness: NO STAMP for this worktree, and the browser can reach what changed/);
	assert.match(owed.out, /src\/app\.js/);
});

// ------------------------------------------------- the writer (--stamp-from) ---

function report(dir, { startTime = new Date(Date.now() + 1000).toISOString(), expected = 4, unexpected = 0, suites = [] } = {}) {
	const p = join(dir, '.git', 'e2e-full.json');
	writeFileSync(p, JSON.stringify({ stats: { startTime, expected, unexpected, flaky: 0, skipped: 1 }, suites, errors: [] }));
	return p;
}
const stampFrom = (dir, p, runExit = 0, epoch = Math.floor(Date.now() / 1000)) =>
	gate(dir, ['--stamp-from', p, '--run-exit', String(runExit), '--started-at', git(dir, 'rev-parse', 'HEAD'), '--started-epoch', String(epoch)]);

test('--stamp-from writes the stamp the gate reads, and refuses a previous run, a dead server, a disagreeing exit', () => {
	const { dir } = installed();
	const ok = stampFrom(dir, report(dir));
	assert.equal(ok.code, 0, ok.out);
	assert.match(ok.out, /e2e stamped [0-9a-f]{12} — 4 passed, 0 failed, 1 skipped\./);
	assert.match(gate(dir).out, /e2e freshness OK: 4 passed, 0 failed, 1 skipped/);

	const old = stampFrom(dir, report(dir, { startTime: '2020-01-01T00:00:00.000Z' }));
	assert.equal(old.code, 1);
	assert.match(old.out, /NO STAMP WRITTEN — the JSON report is from a PREVIOUS run/);

	const dead = report(dir, {
		unexpected: 1,
		suites: [{ specs: [{ file: 'a.spec.ts', line: 3, ok: false, tests: [{ results: [{ error: { message: 'page.goto: net::ERR_CONNECTION_REFUSED' } }] }] }] }],
	});
	const env = stampFrom(dir, dead, 1);
	assert.equal(env.code, 1);
	assert.match(env.out, /ENVIRONMENT FAILURE, NO VERDICT — the dev server stopped answering during this run/);

	const liar = stampFrom(dir, report(dir), 1);
	assert.match(liar.out, /playwright exited 1 but the report says 0 failed/);
});

// ------------------------------------------------------------ e2e-full.sh ---

test('e2e-full takes no arguments, and refuses to guess a port nobody stated', () => {
	const { dir } = installed();
	const args = run(dir, 'bash', ['scripts/e2e-full.sh', 'foo.spec.ts']);
	assert.equal(args.code, 2);
	assert.match(args.out, /e2e-full takes NO arguments — it is the FULL sweep, by construction\./);
	const port = run(dir, 'bash', ['scripts/e2e-full.sh']);
	assert.equal(port.code, 1);
	assert.match(port.out, /e2e-full: no port\. E2E_PORT is unset, there is no \.lane-env, and DEFAULT_PORT/);
	assert.ok(!existsSync(join(dir, '.git', 'e2e-ok')), 'nothing stamped');
});

test('e2e-environment --serves: a free port is 3, a listener from another directory is refused', { skip: hasLsof ? false : 'no lsof' }, async () => {
	const { dir } = installed();
	const port = await freePort();
	const free = run(dir, process.execPath, ['scripts/e2e-environment.mjs', '--serves', String(port)]);
	assert.equal(free.code, 3, free.out);
	const elsewhere = realpathSync(mkdtempSync(join(tmpdir(), 'repo-gates-foreign-')));
	made.push(elsewhere);
	const srv = spawn(process.execPath, ['-e', `require('http').createServer((q,s)=>s.end('<html>other</html>')).listen(${port})`], { cwd: elsewhere, stdio: 'ignore' });
	try {
		let r;
		for (let i = 0; i < 50; i++) {
			r = run(dir, process.execPath, ['scripts/e2e-environment.mjs', '--serves', String(port)]);
			if (r.code !== 3) break;
			execFileSync('sleep', ['0.1']);
		}
		assert.equal(r.code, 1, r.out);
		assert.match(r.out, new RegExp(`pid \\d+ on :${port} is not running from THIS worktree\\.`));
	} finally {
		srv.kill('SIGKILL');
	}
});

// ------------------------------------------------- the lease and its check ---

const PROBE = [
	"import { assertLeaseHeldByThisRun } from './tests/e2e/lease-check.ts';",
	'try { assertLeaseHeldByThisRun(); console.log("LEASE OK"); } catch (e) { console.log(e.message); process.exit(1); }',
].join('\n');
const stripsTypes = spawnSync(process.execPath, ['--experimental-strip-types', '-e', '0'], { encoding: 'utf8' }).status === 0;

test('the lease check refuses without a lease, refuses another holder, passes inside `with`', { skip: stripsTypes ? false : 'this node cannot run .ts' }, () => {
	const { dir } = installed();
	write(dir, 'probe.mjs', PROBE);
	const node = [process.execPath, '--experimental-strip-types', '--no-warnings', 'probe.mjs'];

	const none = run(dir, node[0], node.slice(1));
	assert.equal(none.code, 1);
	assert.match(none.out, /\[lease-check\] no e2e lease is held by this run\./);

	const lock = mkdtempSync(join(tmpdir(), 'repo-gates-otherlock-'));
	made.push(lock);
	writeFileSync(join(lock, 'holder'), 'other-lane 999999 0 1970-01-01T00:00:00Z live\n');
	const other = run(dir, node[0], node.slice(1), { E2E_LEASE_LOCK: lock });
	assert.equal(other.code, 1);
	assert.match(other.out, /the e2e lease is held by 'other-lane' \(pid 999999\), not by this run/);

	const held = run(dir, 'bash', ['scripts/e2e-lease.sh', 'with', 'probe', '--', ...node]);
	assert.equal(held.code, 0, held.out);
	assert.match(held.out, /LEASE OK/);
	assert.match(held.out, /e2e lease released by probe/);
});

test('the lease lock is one per repository: a linked worktree names the same lock as the main checkout', () => {
	const { dir } = installed();
	const wt = `${dir}-wt`;
	made.push(wt);
	git(dir, 'worktree', 'add', '-q', '-b', 'lane-x', wt);
	const lockOf = (cwd) => run(cwd, 'bash', ['scripts/e2e-lease.sh', 'with', 'probe', '--', 'sh', '-c', 'echo "LOCK=$E2E_LEASE_LOCK"']).out.match(/^LOCK=(.*)$/m)[1];
	const main = lockOf(dir);
	assert.match(main, /repo-gates-fresh-[^/]+-e2e\.lock$/);
	assert.equal(lockOf(wt), main);
});

test('two worktrees of one repo contend for the same lease: held in main, a lane cannot take it until it is released', async () => {
	const { dir } = installed();
	const wt = `${dir}-lane`;
	made.push(wt);
	git(dir, 'worktree', 'add', '-q', '-b', 'lane-y', wt);
	const holder = spawn('bash', ['scripts/e2e-lease.sh', 'with', 'main-holder', '--', 'sleep', '30'], { cwd: dir, env: ENV, stdio: 'ignore' });
	const exited = new Promise((r) => holder.on('exit', r));
	try {
		for (let i = 0; i < 50 && !/^HELD: main-holder /.test(run(dir, 'bash', ['scripts/e2e-lease.sh', 'status']).out); i++) {
			execFileSync('sleep', ['0.1']);
		}
		const status = run(wt, 'bash', ['scripts/e2e-lease.sh', 'status']);
		assert.match(status.out, /^HELD: main-holder /, 'the lane sees the main checkout\'s lease');
		const blocked = run(wt, 'bash', ['scripts/e2e-lease.sh', 'acquire', 'lane-y', '0']);
		assert.equal(blocked.code, 1, blocked.out);
		assert.match(blocked.out, /timed out after 0s waiting for: main-holder /);
	} finally {
		holder.kill('SIGTERM');
		await exited;
	}
	const taken = run(wt, 'bash', ['scripts/e2e-lease.sh', 'acquire', 'lane-y', '0']);
	assert.equal(taken.code, 0, taken.out);
	assert.match(taken.out, /e2e lease acquired by lane-y/);
	assert.match(run(dir, 'bash', ['scripts/e2e-lease.sh', 'status']).out, /^HELD: lane-y /, 'and main sees the lane\'s');
	assert.equal(run(wt, 'bash', ['scripts/e2e-lease.sh', 'release', 'lane-y']).code, 0);
});

test('the lease resolves the port from app-identity: a stated port is reaped on, an unstated one is not guessed', { skip: hasLsof ? false : 'no lsof' }, async () => {
	const port = await freePort();
	const { dir } = installed({ E2E_DEFAULT_PORT: String(port) });
	// A listener the run starts and leaves behind: the reap's whole job.
	const orphan = `${process.execPath} -e "require('http').createServer(()=>{}).listen(${port})" & sleep 1`;
	const r = run(dir, 'bash', ['scripts/e2e-lease.sh', 'with', 'probe', '--', 'sh', '-c', orphan]);
	assert.equal(r.code, 0, r.out);
	assert.match(r.out, new RegExp(`e2e-lease: reaping stray listener on port ${port} \\(pid \\d+\\) this run left behind`));

	const { dir: unstated } = installed();
	const u = run(unstated, 'bash', ['scripts/e2e-lease.sh', 'with', 'probe', '--', 'true']);
	assert.equal(u.code, 0, u.out);
	assert.match(u.out, /could not read the dev-server port from scripts\/app-identity\.mjs .* the stray-listener reap is OFF/);
});
