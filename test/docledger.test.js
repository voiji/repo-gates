// The docledger row (`--with-docledger`): planned only by its flag or its script on disk, a CI skip
// with a reason the ci-skips gate accepts, and a script that passes docledger-check's exit status through
// gates.sh. docledger-check is faked by a stub on PATH that records its arguments and its working directory.
// The real one, where this machine has it, is taken off PATH, so no test depends on the machine.
import './lib/home.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { DOCLEDGER_CI_SKIP } from '../lib/plan.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLI = join(ROOT, 'bin', 'repo-gates.js');
const BASH = existsSync('/bin/bash') ? '/bin/bash' : 'bash';
const GATES = 'scripts/gates.sh';
const SCRIPT = 'scripts/check-docledger.mjs';
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
const commit = (dir, msg) => {
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', msg);
};
/** Run the installer; never throws. */
const init = (dir, ...flags) => {
	const r = spawnSync(process.execPath, [CLI, 'init', ...flags], { cwd: dir, encoding: 'utf8' });
	return { status: r.status, out: `${r.stdout}${r.stderr}`, stdout: r.stdout };
};

// PATH with every directory that holds a docledger-check removed: the SKIP case, and the base the stub goes in front of.
const BARE_PATH = (process.env.PATH ?? '')
	.split(delimiter)
	.filter((p) => p && !existsSync(join(p, 'docledger-check')))
	.join(delimiter);

/**
 * A scratch host with no linter: the gate set is ci-skips, the flagged rows, and `test`. Removed after the test.
 * With `origin` (the default) it has refs/remotes/origin/main and refs/remotes/origin/HEAD pointing at it, as a clone
 * has, with no remote to fetch from: that ref is the base the gate resolves.
 */
function host(t, { origin = true } = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-docledger-'));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'fx', version: '1.0.0', scripts: { test: 'echo ok' } }, null, 2));
	git(dir, 'init', '-q');
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	commit(dir, 'init');
	if (origin) {
		git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
		git(dir, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
	}
	return dir;
}
function installed(t, ...flags) {
	const opts = typeof flags[0] === 'object' ? flags.shift() : {};
	const dir = host(t, opts);
	const r = init(dir, ...flags);
	assert.equal(r.status, 0, r.out);
	commit(dir, 'gates');
	return dir;
}

/**
 * A stub docledger-check in its own directory. It writes its arguments and its working directory to a log, then
 * runs `body`, by default a line naming the code and then `exit <code>`. With `exec: false` it is not executable:
 * present on PATH, but it cannot start.
 */
function stub(t, code, { exec = true, body = `echo "stub docledger-check says exit ${code}"\nexit ${code}` } = {}) {
	const bin = mkdtempSync(join(tmpdir(), 'repo-gates-docledger-bin-'));
	t.after(() => rmSync(bin, { recursive: true, force: true }));
	const log = join(bin, 'calls.log');
	const file = join(bin, 'docledger-check');
	writeFileSync(file, `#!/bin/sh\necho "args=$*" >> '${log}'\necho "cwd=$(pwd -P)" >> '${log}'\n${body}\n`);
	chmodSync(file, exec ? 0o755 : 0o644);
	return { path: `${bin}${delimiter}${BARE_PATH}`, calls: () => (existsSync(log) ? readFileSync(log, 'utf8') : '') };
}
/** Run gates.sh with a PATH (and DOCLEDGER_BASE only where `base` gives it); never throws. `out` is stdout + stderr. */
const gates = (dir, path, args = [], base = undefined) => {
	const env = { ...process.env, PATH: path };
	delete env.DOCLEDGER_BASE;
	if (base !== undefined) env.DOCLEDGER_BASE = base;
	const r = spawnSync(BASH, [GATES, ...args], { cwd: dir, encoding: 'utf8', env });
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
};
const stampOf = (dir) => readFileSync(join(dir, '.git', 'gates-ok'), 'utf8');
const namesOf = (dir) => /^NAMES=\(([^)]*)\)/m.exec(readFileSync(join(dir, GATES), 'utf8'))[1].split(' ');

// ---------------------------------------------------------------- the plan ---

test('a host without --with-docledger gets no row, no script, and a line naming the flag', (t) => {
	const dir = installed(t);
	assert.ok(!namesOf(dir).includes('docledger'));
	assert.equal(existsSync(join(dir, SCRIPT)), false);
	const dry = init(dir, '--dry-run');
	assert.match(dry.out, /docledger: not installed; add --with-docledger to install it/);
	const json = JSON.parse(init(dir, '--plan-json').stdout);
	assert.equal(json.layers.docledger.on, false);
	assert.equal(json.layers.docledger.flag, '--with-docledger');
	assert.equal(json.inferred.docledger.on, false, 'opt-in: never inferred');
	assert.ok(!json.inferred.flags.includes('--with-docledger'));
	assert.ok(!json.gates.some((g) => g.name === 'docledger'));
});

test('a .repo-gates.json answer of on is the one inferred way in, and its flag gives the row', (t) => {
	const dir = host(t);
	writeFileSync(join(dir, '.repo-gates.json'), JSON.stringify({ layers: { docledger: 'on' } }));
	const json = JSON.parse(init(dir, '--plan-json').stdout);
	assert.deepEqual(json.inferred.docledger, { on: true, evidence: '.repo-gates.json' });
	assert.deepEqual(json.inferred.flags, ['--with-docledger']);
	const dry = init(dir, '--dry-run', ...json.inferred.flags);
	assert.match(dry.out, /^\s+docledger\s+node scripts\/check-docledger\.mjs$/m);
});

test('--all does not add docledger: its row fails until a paid model run writes a receipt', (t) => {
	const dir = host(t);
	const r = init(dir, '--all', '--dry-run');
	assert.equal(r.status, 0, r.out);
	assert.ok(!/^\s+docledger\s+node /m.test(r.out), r.out);
	assert.match(r.out, /docledger: not installed/);
});

test('--with-docledger: the row, the script, and a CI skip whose reason the ci-skips gate accepts', (t) => {
	const dir = installed(t, '--with-docledger');
	assert.ok(namesOf(dir).includes('docledger'));
	assert.ok(existsSync(join(dir, SCRIPT)));
	const sh = readFileSync(join(dir, GATES), 'utf8');
	assert.match(sh, /^\t"node scripts\/check-docledger\.mjs"$/m);
	assert.match(sh, /^CI_SKIP_NAMES=\(docledger\)$/m);
	assert.ok(sh.includes(`\t"${DOCLEDGER_CI_SKIP}"`), 'CI_SKIP_WHY carries the reason');
	const ci = spawnSync(process.execPath, ['scripts/check-ci-skips.mjs'], { cwd: dir, encoding: 'utf8' });
	assert.equal(ci.status, 0, `${ci.stdout}${ci.stderr}`);
	const json = JSON.parse(init(dir, '--with-docledger', '--plan-json').stdout);
	assert.equal(json.layers.docledger.on, true);
	assert.deepEqual(
		json.gates.find((g) => g.name === 'docledger'),
		{ name: 'docledger', cmd: 'node scripts/check-docledger.mjs' },
	);
});

test('a re-run without the flag keeps the row: its script on disk is the marker, also under --force', (t) => {
	const dir = installed(t, '--with-docledger');
	const again = init(dir);
	assert.equal(again.status, 0, again.out);
	assert.match(again.out, /docledger: kept, found scripts\/check-docledger\.mjs/);
	assert.match(again.out, /^\s+docledger\s+node scripts\/check-docledger\.mjs$/m);
	const json = JSON.parse(init(dir, '--plan-json').stdout);
	assert.equal(json.layers.docledger.removable, false, 'the installer never removes it');
	assert.equal(json.inferred.docledger.on, true);
	assert.equal(json.inferred.docledger.evidence, SCRIPT);
	const forced = init(dir, '--force');
	assert.equal(forced.status, 0, forced.out);
	assert.ok(namesOf(dir).includes('docledger'), 'a rewritten gates.sh still has the row');
	assert.match(readFileSync(join(dir, GATES), 'utf8'), /^CI_SKIP_NAMES=\(docledger\)$/m);
});

test('the flag on a host with gates.sh already: the row is held, and the note gives the exact lines', (t) => {
	const dir = installed(t);
	const r = init(dir, '--with-docledger');
	assert.equal(r.status, 0, r.out);
	assert.ok(!namesOf(dir).includes('docledger'), 'a CI-skip row is not merged into an existing gates.sh');
	assert.match(r.out, /scripts\/gates\.sh lacks docledger, and this run did NOT add it/);
	assert.match(r.out, /Each name in NAMES and its command in CMDS sit at the same index:/);
	assert.match(r.out, /docledger: NAMES gets docledger, CMDS gets "node scripts\/check-docledger\.mjs"/);
	assert.match(r.out, /CI_SKIP_NAMES gets docledger, and CI_SKIP_WHY gets, at the same position:/);
	assert.ok(r.out.includes(`"${DOCLEDGER_CI_SKIP}"`), 'the reason, word for word');
	// The script is on disk with no row, and the ci-skips gate says so, as the installer reports.
	assert.match(r.out, /The ci-skips gate is RED on this repo as installed/);
});

// -------------------------------------------------------- through gates.sh ---

test('no docledger-check on PATH: the row is a skip, recorded in the stamp, and says how to get it', (t) => {
	const dir = installed(t, '--with-docledger');
	const r = gates(dir, BARE_PATH);
	assert.equal(r.status, 0, r.out);
	assert.match(r.out, /docledger\s+skip\s+\d+s\s+— docledger-check is not on PATH on this machine \(run bun link in the docledger repo\)/);
	assert.match(stampOf(dir), /^skipped=docledger$/m);
});

test('docledger-check exits 0: the row is ok, and it ran --verify-receipt with the resolved origin HEAD as --base, in the repository root', (t) => {
	const dir = installed(t, '--with-docledger');
	const s = stub(t, 0);
	const r = gates(dir, s.path);
	assert.equal(r.status, 0, r.out);
	assert.match(r.out, /docledger\s+ok/);
	assert.doesNotMatch(stampOf(dir), /skipped=/);
	assert.equal(s.calls(), `args=--verify-receipt --base refs/remotes/origin/main\ncwd=${realpathSync(dir)}\n`);
});

test('DOCLEDGER_BASE overrides the origin HEAD the gate resolves', (t) => {
	const dir = installed(t, '--with-docledger');
	const s = stub(t, 0);
	const r = gates(dir, s.path, ['--no-stamp'], 'refs/remotes/origin/release');
	assert.equal(r.status, 0, r.out);
	assert.match(s.calls(), /^args=--verify-receipt --base refs\/remotes\/origin\/release$/m);
});

test('no origin HEAD and no DOCLEDGER_BASE: the row FAILS, never skips, and says how to set one; docledger-check is not run', (t) => {
	const dir = installed(t, { origin: false }, '--with-docledger');
	const s = stub(t, 0);
	const r = gates(dir, s.path, ['--no-stamp']);
	assert.equal(r.status, 1, r.out);
	assert.match(r.out, /docledger\s+FAIL\s+\d+s\s+\(exit 1\)/);
	assert.match(r.out, /docledger: FAIL, no base to verify against: refs\/remotes\/origin\/HEAD is not set, and DOCLEDGER_BASE is not set\./);
	assert.match(r.out, /Run `git remote set-head origin --auto`, or set DOCLEDGER_BASE/);
	assert.equal(s.calls(), '', 'the receipt is never verified against a base the receipt chose');
});

test('a DOCLEDGER_BASE that is not a full ref, or is the branch checked out, FAILS the row before docledger-check runs', (t) => {
	const dir = installed(t, '--with-docledger');
	const s = stub(t, 0);
	const branch = git(dir, 'symbolic-ref', 'HEAD').trim();
	for (const bad of ['HEAD', '@', 'main', 'main~1', 'refs/remotes/origin/main~1', 'refs/heads/a..refs/heads/b', branch]) {
		const r = gates(dir, s.path, ['--no-stamp'], bad);
		assert.equal(r.status, 1, `${bad}: ${r.out}`);
		assert.match(r.out, /docledger: FAIL, DOCLEDGER_BASE is /, bad);
		assert.match(r.out, /Fix DOCLEDGER_BASE: set it to the full ref of the base branch/, bad);
		assert.doesNotMatch(r.out, /set-head/, `${bad}: the fix is the variable, not the remote`);
	}
	assert.equal(s.calls(), '');
});

test('an empty DOCLEDGER_BASE is the same as one that is not set: the origin HEAD is the base', (t) => {
	const dir = installed(t, '--with-docledger');
	const s = stub(t, 0);
	const r = gates(dir, s.path, ['--no-stamp'], '');
	assert.equal(r.status, 0, r.out);
	assert.match(s.calls(), /^args=--verify-receipt --base refs\/remotes\/origin\/main$/m);
});

test('a docledger-check killed by a signal FAILS the row, and the message names the signal', (t) => {
	const dir = installed(t, '--with-docledger');
	const r = gates(dir, stub(t, 0, { body: 'kill -9 $$' }).path, ['--no-stamp']);
	assert.equal(r.status, 1, r.out);
	assert.match(r.out, /docledger\s+FAIL\s+\d+s\s+\(exit 1\)/);
	assert.match(r.out, /docledger: FAIL, docledger-check --verify-receipt was killed by SIGKILL\./);
});

test("a SKIP: line docledger-check prints before exit 0 is not the row's last line: the row records ok, not a skip", (t) => {
	const dir = installed(t, '--with-docledger');
	const r = gates(dir, stub(t, 0, { body: 'echo "SKIP: x"\nexit 0' }).path);
	assert.equal(r.status, 0, r.out);
	assert.match(r.out, /docledger\s+ok/);
	assert.doesNotMatch(stampOf(dir), /skipped=/);
});

test('a dangling docledger-check symlink on PATH is not a skip: the spawn fails and so does the row', (t) => {
	const dir = installed(t, '--with-docledger');
	const bin = mkdtempSync(join(tmpdir(), 'repo-gates-docledger-bin-'));
	t.after(() => rmSync(bin, { recursive: true, force: true }));
	symlinkSync(join(bin, 'no-such-target'), join(bin, 'docledger-check'));
	const r = gates(dir, `${bin}${delimiter}${BARE_PATH}`, ['--no-stamp']);
	assert.equal(r.status, 1, r.out);
	assert.match(r.out, /docledger\s+FAIL\s+\d+s\s+\(exit 2\)/);
	assert.match(r.out, /docledger: FAIL, could not run docledger-check/);
});

/** Run the installed script with node directly, from `cwd`, with an extra environment; never throws. */
const direct = (dir, cwd, path, env = {}) => {
	const full = { ...process.env, PATH: path, ...env };
	delete full.DOCLEDGER_BASE;
	const r = spawnSync(process.execPath, [join(dir, SCRIPT)], { cwd, encoding: 'utf8', env: full });
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
};

test('run from a subdirectory, docledger-check still runs in the repository root', (t) => {
	const dir = installed(t, '--with-docledger');
	mkdirSync(join(dir, 'sub'));
	const s = stub(t, 0);
	const r = direct(dir, join(dir, 'sub'), s.path);
	assert.equal(r.status, 0, r.out);
	assert.match(s.calls(), new RegExp(`^cwd=${realpathSync(dir).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm'));
});

test('a GIT_DIR leaked from a hook does not reach docledger-check', (t) => {
	const dir = installed(t, '--with-docledger');
	const other = host(t);
	const s = stub(t, 0, { body: `echo "gitdir=\${GIT_DIR-unset}" >> "$(dirname "$0")/calls.log"\nexit 0` });
	const r = direct(dir, dir, s.path, { GIT_DIR: join(other, '.git') });
	assert.equal(r.status, 0, r.out);
	assert.match(s.calls(), /^args=--verify-receipt --base refs\/remotes\/origin\/main$/m, 'the base came from this repository');
	assert.match(s.calls(), /^gitdir=unset$/m);
});

test('docledger-check exits 1 (a blocking finding, no receipt, or a stale one): the row fails with its message', (t) => {
	const dir = installed(t, '--with-docledger');
	const r = gates(dir, stub(t, 1).path, ['--no-stamp']);
	assert.equal(r.status, 1, r.out);
	assert.match(r.out, /docledger\s+FAIL\s+\d+s\s+\(exit 1\)/);
	assert.match(r.out, /gates FAILED at 'docledger'/);
	assert.match(r.out, /stub docledger-check says exit 1/, "docledger's own message is in the log tail");
	assert.ok(r.out.includes('docledger: FAIL, docledger-check --verify-receipt exited 1.'));
});

test('docledger-check exits 2 (cannot run): the row FAILS, never green', (t) => {
	const dir = installed(t, '--with-docledger');
	const r = gates(dir, stub(t, 2).path, ['--no-stamp']);
	assert.equal(r.status, 1, r.out);
	assert.match(r.out, /docledger\s+FAIL\s+\d+s\s+\(exit 2\)/);
	assert.ok(r.out.includes('docledger: FAIL, docledger-check --verify-receipt exited 2.'));
});

test('a docledger-check on PATH that cannot start is a failure, not a skip', (t) => {
	const dir = installed(t, '--with-docledger');
	const s = stub(t, 0, { exec: false });
	const r = gates(dir, s.path, ['--no-stamp']);
	assert.equal(r.status, 1, r.out);
	assert.match(r.out, /docledger\s+FAIL/);
	assert.match(r.out, /docledger: FAIL, could not run docledger-check/);
	assert.equal(s.calls(), '');
});

test('under --ci the row is a declared skip with its reason, and docledger-check is never called', (t) => {
	const dir = installed(t, '--with-docledger');
	const s = stub(t, 1);
	const r = gates(dir, s.path, ['--ci']);
	assert.equal(r.status, 0, r.out);
	assert.match(r.out, /docledger\s+skip \(ci\) — verifies the receipt/);
	assert.equal(s.calls(), '', 'the stub was not run');
});
