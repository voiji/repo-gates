// One runnable check, and it aims at the property that matters: the pre-push
// stamp must FAIL CLOSED. A gate that waves a push through is worse than no
// gate, and that is the exact bug the origin repo shipped (a stdin the hook
// runner never forwards -> "nothing to gate — ok" -> every ungated push
// approved). So this does not merely assert files landed; it moves HEAD and
// demands a refusal.
import './lib/home.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { OXC_PARSER } from '../lib/plan.js';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'repo-gates.js');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
const run = (cwd, ...args) => execFileSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8' });

function fixture(pkg = {}, { lint = true } = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-'));
	writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'fx', version: '1.0.0', scripts: { test: 'echo ok' }, ...pkg }, null, 2));
	// Most real repos have a linter; the no-linter path is asserted separately.
	if (lint) writeFileSync(join(dir, 'eslint.config.js'), 'export default [];\n');
	git(dir, 'init', '-q');
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'init');
	return dir;
}

test('init lands the tier-1 files and a derived gate set', () => {
	const dir = fixture();
	const out = run(dir, 'init', '--with-ai');
	assert.match(out, /manager\s+npm/);
	const gates = readFileSync(join(dir, 'scripts/gates.sh'), 'utf8');
	assert.match(gates, /NAMES=\(lint-check ci-skips test\)/, 'gate set is derived, cheapest first');
	assert.match(gates, /"npm run test"/);
	assert.doesNotMatch(gates, /@@GATES@@/, 'placeholder was substituted');
	assert.match(readFileSync(join(dir, 'scripts/check-gates.sh'), 'utf8'), /npm run gates/);
	assert.match(readFileSync(join(dir, 'lefthook.yml'), 'utf8'), /^pre-merge-commit:/m);
	assert.match(readFileSync(join(dir, 'lefthook.yml'), 'utf8'), /check-gates\.sh/);
	assert.match(readFileSync(join(dir, 'CLAUDE.md'), 'utf8'), /## How work runs here/);
	assert.equal(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).scripts.gates, 'bash scripts/gates.sh');
});

test('the stamp fails closed: no stamp, then stamped, then HEAD moves', () => {
	const dir = fixture();
	run(dir, 'init');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'gates');

	// 1. No stamp yet -> refuse.
	assert.throws(() => execFileSync('bash', ['scripts/check-gates.sh'], { cwd: dir, stdio: 'pipe' }), /no gate stamp/);

	// 2. Run the gates -> they pass and stamp this commit.
	const stamped = execFileSync('bash', ['scripts/gates.sh'], { cwd: dir, encoding: 'utf8' });
	assert.match(stamped, /gates passed/);
	assert.match(execFileSync('bash', ['scripts/check-gates.sh'], { cwd: dir, encoding: 'utf8' }), /ok\./);

	// 3. HEAD moves -> the stamp no longer names it -> refuse. This is the
	//    property; a version of this check that read the hook runner's stdin
	//    passed here by approving everything.
	writeFileSync(join(dir, 'newfile.txt'), 'x');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'later');
	assert.throws(() => execFileSync('bash', ['scripts/check-gates.sh'], { cwd: dir, stdio: 'pipe' }), /does not name HEAD/);
});

test('gates refuse to stamp a dirty tree', () => {
	const dir = fixture();
	run(dir, 'init');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'gates');
	writeFileSync(join(dir, 'dirty.txt'), 'x');
	// It must EXIT NON-ZERO as well as say so: a stamp naming a commit that is
	// not what a push would send is a lie, and the caller has to hear about it.
	assert.throws(
		() => execFileSync('bash', ['scripts/gates.sh'], { cwd: dir, stdio: 'pipe' }),
		(e) => /tree is DIRTY — no stamp written/.test(e.stdout.toString()),
	);
	assert.throws(() => execFileSync('bash', ['scripts/check-gates.sh'], { cwd: dir, stdio: 'pipe' }), /no gate stamp/);
});

test('re-running is idempotent and does not stack a second process section', () => {
	const dir = fixture();
	run(dir, 'init', '--with-ai');
	const first = readFileSync(join(dir, 'CLAUDE.md'), 'utf8');
	const out = run(dir, 'init');
	assert.match(out, /skipped:/);
	const second = readFileSync(join(dir, 'CLAUDE.md'), 'utf8');
	assert.equal(second, first, 'the marker-delimited section is replaced, not appended');
	assert.equal(second.match(/## How work runs here/g).length, 1);
});

test('an existing lefthook.yml keeps its own hooks and only gains missing ones', () => {
	const dir = fixture();
	writeFileSync(join(dir, 'lefthook.yml'), 'pre-commit:\n  commands:\n    mine:\n      run: echo mine\n');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'hooks');
	const out = run(dir, 'init');
	const yml = readFileSync(join(dir, 'lefthook.yml'), 'utf8');
	assert.match(yml, /run: echo mine/, 'the existing hook survives');
	assert.match(yml, /^pre-push:/m, 'the missing hook is appended');
	assert.match(out, /already defines pre-commit/);
});

test('--dry-run writes nothing', () => {
	const dir = fixture();
	const out = run(dir, 'init', '--all', '--dry-run');
	assert.match(out, /dry run/);
	assert.throws(() => readFileSync(join(dir, 'scripts/gates.sh'), 'utf8'));
	assert.equal(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).scripts.gates, undefined);
});

test('--all installs lanes, the drift guard and the verify-owed hook', () => {
	const dir = fixture({ devDependencies: { vitest: '^2.0.0' } });
	run(dir, 'init', '--all');
	assert.match(readFileSync(join(dir, 'scripts/lane.sh'), 'utf8'), /npm install/);
	assert.doesNotMatch(readFileSync(join(dir, 'scripts/lane.sh'), 'utf8'), /@@PM_/);
	readFileSync(join(dir, 'scripts/e2e-lease.sh'), 'utf8');
	readFileSync(join(dir, 'LANES.md'), 'utf8');
	readFileSync(join(dir, 'tests/drift-referents.test.ts'), 'utf8');
	readFileSync(join(dir, '.claude/hooks/block-owed-verification.sh'), 'utf8');
	const settings = JSON.parse(readFileSync(join(dir, '.claude/settings.json'), 'utf8'));
	assert.equal(settings.hooks.PreToolUse[0].hooks[0].command, '"$CLAUDE_PROJECT_DIR/.claude/hooks/block-owed-verification.sh"');
	// vitest present -> the drift guard is a gate row, and not a pre-commit job
	assert.match(readFileSync(join(dir, 'scripts/gates.sh'), 'utf8'), /^NAMES=\(.* drift-referents[ )]/m);
	assert.doesNotMatch(readFileSync(join(dir, 'lefthook.yml'), 'utf8'), /drift-referents/);
	// this fixture has vitest but NOT oxc-parser as a dependency: breakpoints
	// needs no parser and lands in the gate set; the three gates that import
	// `oxc-parser` must NOT, or they stop every push as BROKEN.
	const gates = readFileSync(join(dir, 'scripts/gates.sh'), 'utf8');
	assert.match(gates, /\bbreakpoints\b/, 'breakpoints needs no parser');
	assert.doesNotMatch(gates, /\bmirrors\b/, 'no oxc-parser dependency here');
	assert.doesNotMatch(gates, /\btest-clones\b/, 'no oxc-parser dependency here');
	assert.doesNotMatch(gates, /\btype-laundering\b/, 'no oxc-parser dependency here');
	readFileSync(join(dir, 'scripts/check-breakpoints.mjs'), 'utf8');
	readFileSync(join(dir, 'scripts/lib/repo-root.mjs'), 'utf8');
});

test('--with-drift with an oxc-parser dependency adds mirrors, test-clones and type-laundering too', () => {
	const dir = fixture({ devDependencies: { vitest: '^2.0.0', typescript: '^5.0.0', 'oxc-parser': OXC_PARSER } });
	run(dir, 'init', '--with-drift');
	const gates = readFileSync(join(dir, 'scripts/gates.sh'), 'utf8');
	for (const name of ['breakpoints', 'mirrors', 'test-clones', 'type-laundering']) {
		assert.match(gates, new RegExp(`\\b${name}\\b`), `${name} is in the gate set`);
	}
	readFileSync(join(dir, 'scripts/lib/ts-decls.mjs'), 'utf8');
	readFileSync(join(dir, 'scripts/lib/ratchet.mjs'), 'utf8');
	readFileSync(join(dir, 'scripts/lib/git-env.mjs'), 'utf8');
	readFileSync(join(dir, 'scripts/test-clone-allowlist.json'), 'utf8');
	readFileSync(join(dir, 'scripts/type-laundering-allowlist.json'), 'utf8');
	readFileSync(join(dir, 'scripts/breakpoint-baseline.json'), 'utf8');
});

test('a repo with no linter is TOLD that nothing checks a merged tree', () => {
	const dir = fixture({}, { lint: false });
	const out = run(dir, 'init');
	const yml = readFileSync(join(dir, 'lefthook.yml'), 'utf8');
	assert.doesNotMatch(yml, /^pre-merge-commit:/m, 'no fake hook is installed');
	assert.match(yml, /^pre-push:/m, 'the stamp check still lands');
	assert.match(out, /NO pre-merge-commit hook was written/);
});

// --- lanes ------------------------------------------------------------------
// Both properties here are ported from bugs found in the origin repo AFTER this
// package copied the script: a lane based on the wrong commit, and a lane whose
// dev server outlives it. Neither is visible from the outside — the worktree
// looks right and its tests pass, because they are the OLD tests.

/** `process.kill(pid, 0)` is NOT a liveness check for a child of this process: a
 *  killed-but-unreaped child is a ZOMBIE, and signalling it still succeeds. The
 *  first version of these two tests used it and got one false red (the server
 *  WAS killed) plus one false green (the refusal test would have passed even if
 *  the kill never worked at all). Ask `ps` for the process state instead, and
 *  treat Z as dead. */
const alive = (pid) => {
	try {
		const stat = execFileSync('ps', ['-o', 'stat=', '-p', String(pid)], {
			encoding: 'utf8',
			stdio: ['ignore', 'pipe', 'ignore'],
		}).trim();
		return stat.length > 0 && !stat.startsWith('Z');
	} catch {
		return false;
	}
};

/** A stand-in for a lane's dev server: a real process LISTENING on the lane's
 *  port, which is what `rm` asks lsof for. Its command line deliberately does
 *  NOT carry the port number (it reads it from E2E_PORT, as a bare `<pm> run
 *  dev` in a lane shell does), so an argv-matching reaper cannot find it: only
 *  the by-port path makes these tests pass. An earlier stand-in was a `sleep`
 *  with a renamed argv that bound nothing, and against a by-port reaper it made
 *  the two negative tests below pass vacuously. Launched so that its parent
 *  exits immediately — it is reparented away from this test runner, so it can
 *  never become a zombie child and fake liveness. Returns once it is listening. */
/** Whether lsof is on PATH: the tests that start a stand-in server need it to see the listener. */
const hasLsof = spawnSync('lsof', ['-v']).error === undefined;
const NO_LSOF = hasLsof ? false : 'no lsof: the lane port tests read the listener with it';

function fakeServer(port) {
	const js = "require('net').createServer().listen(Number(process.env.E2E_PORT), '127.0.0.1'); setTimeout(() => {}, 60000)";
	const pid = Number(execFileSync('bash', ['-c', `E2E_PORT=${port} exec -a "fake-dev-server" node -e ${JSON.stringify(js)} >/dev/null 2>&1 & echo $!`], { encoding: 'utf8' }).trim());
	for (let i = 0; i < 50; i++) {
		try {
			const held = execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], {
				encoding: 'utf8',
				stdio: ['ignore', 'pipe', 'ignore'],
			});
			if (held.split('\n').includes(String(pid))) return pid;
		} catch (e) {
			// lsof exits 1 while nothing listens yet; a MISSING lsof is not that.
			if (e.code === 'ENOENT') {
				process.kill(pid, 'SIGKILL');
				throw new Error('lsof not found: the lane port tests (and lane.sh rm) need lsof to see listeners');
			}
		}
		execFileSync('sleep', ['0.1']);
	}
	throw new Error(`fake server pid ${pid} never listened on ${port}`);
}

function laneFixture() {
	const dir = fixture();
	run(dir, 'init', '--with-lanes');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'lanes');
	return dir;
}

// Per PROCESS, not a constant: two suites running at once (two worktrees, as
// builders do) with one fixed base put their fake servers on the same port, and
// the second `listen` dies with EADDRINUSE. A window of 100 ports per
// pid slot, kept under the ephemeral range; lane.sh uses base + hash % 60 and steps up from there.
const LANE_PORT_BASE = String(20000 + (process.pid % 100) * 100);

const lane = (cwd, ...args) =>
	execFileSync('bash', ['scripts/lane.sh', ...args], {
		cwd,
		encoding: 'utf8',
		// A port range no real lane uses: `rm` now kills whatever LISTENS on the
		// lane's port, so tests must never share the 3200+ range with live lanes.
		env: { ...process.env, LANE_SKIP_INSTALL: '1', LANE_PORT_BASE },
	});

test('a new lane bases on the INVOKING HEAD, not the default branch', () => {
	const dir = laneFixture();
	const mainTip = git(dir, 'rev-parse', 'HEAD').trim();
	git(dir, 'checkout', '-q', '-b', 'feat');
	writeFileSync(join(dir, 'feature.txt'), 'work in progress');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'feature work');
	const featTip = git(dir, 'rev-parse', 'HEAD').trim();
	assert.notEqual(featTip, mainTip);

	const out = lane(dir, 'new', 'x');
	const laneDir = join(dirname(dir), `${basename(dir)}-x`);
	const laneTip = git(laneDir, 'rev-parse', 'HEAD').trim();

	assert.equal(laneTip, featTip, 'the lane came up at the branch it was dispatched from');
	assert.notEqual(laneTip, mainTip, 'NOT at the default branch, which is the silent bug');
	assert.match(out, /base   HEAD \(/, 'the chosen base is printed with its sha');
	lane(dir, 'rm', 'x');
});

test('an explicit third argument overrides the base', () => {
	const dir = laneFixture();
	const mainTip = git(dir, 'rev-parse', 'HEAD').trim();
	git(dir, 'checkout', '-q', '-b', 'feat');
	writeFileSync(join(dir, 'feature.txt'), 'x');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'feature work');

	lane(dir, 'new', 'y', 'lane/y', 'main');
	const laneDir = join(dirname(dir), `${basename(dir)}-y`);
	assert.equal(git(laneDir, 'rev-parse', 'HEAD').trim(), mainTip);
	lane(dir, 'rm', 'y');
});

test('rm releases the PORT, not just the reservation', { skip: NO_LSOF }, () => {
	const dir = laneFixture();
	lane(dir, 'new', 'z');
	const laneDir = join(dirname(dir), `${basename(dir)}-z`);
	const port = readFileSync(join(laneDir, '.lane-env'), 'utf8').match(/E2E_PORT=(\d+)/)[1];

	const pid = fakeServer(port);
	execFileSync('sleep', ['0.5']);
	assert.ok(alive(pid), 'the stand-in server is running');

	const out = lane(dir, 'rm', 'z');
	assert.match(out, /stopping lane dev server/);
	assert.equal(alive(pid), false, 'the server died with its lane');
});

test('a REFUSED rm does not kill the server — no side effects on a refusal path', { skip: NO_LSOF }, () => {
	const dir = laneFixture();
	lane(dir, 'new', 'w');
	const laneDir = join(dirname(dir), `${basename(dir)}-w`);
	const port = readFileSync(join(laneDir, '.lane-env'), 'utf8').match(/E2E_PORT=(\d+)/)[1];
	// Uncommitted work in the lane: `rm` must refuse.
	writeFileSync(join(laneDir, 'unsaved.txt'), 'precious');

	const pid = fakeServer(port);
	execFileSync('sleep', ['0.5']);
	assert.throws(() => execFileSync('bash', ['scripts/lane.sh', 'rm', 'w'], { cwd: dir, stdio: 'pipe' }), /uncommitted changes/);
	assert.ok(alive(pid), 'the refusal left the running server alone');
	process.kill(pid, 'SIGKILL');
	execFileSync('bash', ['-c', `rm -rf ${JSON.stringify(laneDir)}`]);
	execFileSync('git', ['worktree', 'prune'], { cwd: dir });
});

test('rm never kills by a GUESSED port', { skip: NO_LSOF }, () => {
	// Without .lane-env the port is only derivable from the name hash — and that
	// hash collides, so after a stepped-off collision it names a port a DIFFERENT
	// lane now holds. Killing on that guess kills someone else's server.
	const dir = laneFixture();
	lane(dir, 'new', 'v');
	const laneDir = join(dirname(dir), `${basename(dir)}-v`);
	const port = readFileSync(join(laneDir, '.lane-env'), 'utf8').match(/E2E_PORT=(\d+)/)[1];
	execFileSync('bash', ['-c', `rm -f ${JSON.stringify(join(laneDir, '.lane-env'))}`]);

	const pid = fakeServer(port);
	execFileSync('sleep', ['0.5']);
	const out = lane(dir, 'rm', 'v');
	assert.match(out, /port unknown, not killing anything by guess/);
	assert.ok(alive(pid), 'declined to guess');
	process.kill(pid, 'SIGKILL');
});
