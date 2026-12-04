// Hook receipts, end to end in scratch repos. The commit-msg hook is git's own
// (a two-line .git/hooks/commit-msg calling the installed script), not
// lefthook's: what is under test is the trailer and the gate that reads it, and
// lefthook's only part is to run that one script.
import './lib/home.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { bdEnv } from './lib/home.js';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'repo-gates.js');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
// The installer reads these two from its environment; a value leaking in from
// the shell running the suite would decide the test.
const cleanEnv = () => {
	const env = bdEnv();
	delete env.HOOK_RECEIPTS_CUTOFF;
	delete env.PUBLISHED_REF;
	return env;
};
const init = (cwd, { env = {}, args = [] } = {}) =>
	spawnSync(process.execPath, [CLI, 'init', ...args], { cwd, encoding: 'utf8', env: { ...cleanEnv(), ...env } });
const gate = (cwd) => {
	const r = spawnSync(process.execPath, ['scripts/check-hook-receipts.mjs'], { cwd, encoding: 'utf8', env: cleanEnv() });
	return { status: r.status, out: r.stdout + r.stderr };
};
const gates = (cwd) => {
	const r = spawnSync('bash', ['scripts/gates.sh'], { cwd, encoding: 'utf8', env: cleanEnv() });
	return { status: r.status, out: r.stdout + r.stderr };
};
const GATE = 'scripts/check-hook-receipts.mjs';
const EXCEPTIONS = 'scripts/hook-receipt-exceptions.json';
const cutoffIn = (dir) => /^const CUTOFF = '([^']*)';/m.exec(readFileSync(join(dir, GATE), 'utf8'))[1];

/** A repo with history that predates the install. `lefthook: true` makes it a
 *  dependency, with a stub binary so `lefthook install` touches no network. */
function fixture({ lefthook = true, commit = true } = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-receipts-'));
	writeFileSync(
		join(dir, 'package.json'),
		JSON.stringify({
			name: 'fx',
			version: '1.0.0',
			scripts: { test: 'echo ok' },
			...(lefthook ? { devDependencies: { lefthook: '^1.0.0' } } : {}),
		}),
	);
	writeFileSync(join(dir, '.gitignore'), 'node_modules\n');
	mkdirSync(join(dir, 'node_modules/.bin'), { recursive: true });
	writeFileSync(join(dir, 'node_modules/.bin/lefthook'), '#!/bin/sh\nexit 0\n');
	chmodSync(join(dir, 'node_modules/.bin/lefthook'), 0o755);
	git(dir, 'init', '-q', '-b', 'main');
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	if (commit) {
		git(dir, 'add', '-A');
		git(dir, 'commit', '-qm', 'before the install: no hook, no receipt');
	}
	return dir;
}

/** What `lefthook install` would do for the one stage under test. */
function wireHook(dir) {
	const hook = join(dir, '.git/hooks/commit-msg');
	mkdirSync(dirname(hook), { recursive: true });
	// Shaped like lefthook's wrapper (`call_lefthook run "<hook>"`), so a re-run
	// of init reads it as lefthook's hook, not another owner's; the function
	// runs the one job directly instead of resolving lefthook.
	writeFileSync(hook, '#!/bin/sh\ncall_lefthook()\n{\n  exec scripts/hook-receipt.sh "$3"\n}\n\ncall_lefthook run "commit-msg" "$@"\n');
	chmodSync(hook, 0o755);
}

function commitFile(dir, name, msg, ...flags) {
	writeFileSync(join(dir, name), `${name}\n`);
	git(dir, 'add', '-A');
	git(dir, 'commit', '-q', ...flags, '-m', msg);
	return git(dir, 'rev-parse', 'HEAD');
}

/** Installed, hook wired, install committed with hooks on. */
function installed() {
	const dir = fixture();
	const before = git(dir, 'rev-parse', 'HEAD');
	const r = init(dir);
	assert.equal(r.status, 0, r.stderr);
	wireHook(dir);
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'install repo-gates');
	return { dir, before, out: r.stdout };
}

const trailer = (dir, rev) => git(dir, 'log', '-1', '--format=%(trailers:key=Hook-Receipt,valueonly)', rev);

test('init wires the receipt job and the gate, with the cutoff left to be derived', () => {
	const { dir, out } = installed();
	for (const f of [GATE, EXCEPTIONS, 'scripts/hook-receipt.sh', 'scripts/lib/hook-receipts-selfcheck.mjs', 'scripts/lib/git-reachable.mjs', 'scripts/lib/git-env.mjs']) {
		assert.ok(statSync(join(dir, f)).isFile(), f);
	}
	assert.ok(statSync(join(dir, 'scripts/hook-receipt.sh')).mode & 0o100, 'hook-receipt.sh is executable');
	assert.match(readFileSync(join(dir, 'lefthook.yml'), 'utf8'), /^commit-msg:\n(?:  .*\n)+?      run: scripts\/hook-receipt\.sh \{1\}/m);
	assert.match(readFileSync(join(dir, 'scripts/gates.sh'), 'utf8'), /NAMES=\(ci-skips hook-receipts test\)/);
	assert.equal(cutoffIn(dir), '', 'no sha is pinned: the install commit does not exist at install time');
	const src = readFileSync(join(dir, GATE), 'utf8');
	assert.doesNotMatch(src, /@@/, 'no installer token left behind');
	assert.match(src, /^const PUBLISHED_REF = 'origin\/main';/m);
	assert.deepEqual(JSON.parse(readFileSync(join(dir, EXCEPTIONS), 'utf8')).entries, [], 'the exception list ships empty');
	assert.match(out, /no cutoff is pinned, so the gate DERIVES it/);
});

test('a normal commit is receipted; --no-verify after the cutoff is red by name; removing it is green', () => {
	const { dir, before } = installed();
	const install = git(dir, 'rev-parse', 'HEAD');

	// The commit before the cutoff has no receipt and is not owed one.
	assert.equal(trailer(dir, before), '');
	commitFile(dir, 'a.txt', 'a normal commit');
	assert.equal(trailer(dir, 'HEAD'), 'lefthook');
	let r = gate(dir);
	assert.equal(r.status, 0, r.out);
	assert.match(r.out, new RegExp(`cutoff ${install.slice(0, 8)} is DERIVED \\(no sha pinned in CUTOFF\\)`), 'a derived cutoff is announced');
	assert.match(r.out, new RegExp(`ok  1 commit\\(s\\) after cutoff ${install.slice(0, 8)}, every one carries a Hook-Receipt trailer`));
	r = gates(dir);
	assert.match(r.out, /hook-receipts\s+ok/);
	assert.match(r.out, new RegExp(`\\(hook-receipts: cutoff ${install.slice(0, 8)} is DERIVED`), 'gates.sh shows the derived-cutoff notice');
	assert.match(r.out, /gates passed/);

	// PLANT: a commit whose hooks were switched off.
	const bare = commitFile(dir, 'b.txt', 'made with hooks off', '--no-verify');
	assert.equal(trailer(dir, 'HEAD'), '');
	r = gate(dir);
	assert.equal(r.status, 1, r.out);
	assert.match(r.out, new RegExp(`${bare.slice(0, 8)}  no Hook-Receipt trailer\\n  says:  made with hooks off`));
	assert.match(r.out, new RegExp(`check-hook-receipts FAILED — 1 of 2 commit\\(s\\) after ${install.slice(0, 8)}`));
	r = gates(dir);
	assert.equal(r.status, 1);
	assert.match(r.out, /hook-receipts\s+FAIL/);
	assert.match(r.out, /no Hook-Receipt trailer/);

	// A receipted commit on top does not launder it.
	commitFile(dir, 'c.txt', 'a later honest commit');
	assert.equal(gate(dir).status, 1, 'the bare commit is still on the branch');

	// REMOVE: the commit leaves the branch.
	git(dir, 'reset', '-q', '--hard', `${bare}^`);
	r = gate(dir);
	assert.equal(r.status, 0, r.out);
	assert.match(r.out, /every one carries a Hook-Receipt trailer/);
});

test('a declared exception is honoured only once the commit is on the published ref', () => {
	const { dir } = installed();
	const bare = commitFile(dir, 'b.txt', 'made with hooks off', '--no-verify');
	writeFileSync(
		join(dir, EXCEPTIONS),
		JSON.stringify({ maxEntries: 1, entries: [{ sha: bare, subject: 'made with hooks off', reason: 'published; rewriting it costs more than the gap' }] }),
	);
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'declare the exception');

	// Listed, but nothing says it was ever pushed: not honoured, and it says why.
	let r = gate(dir);
	assert.equal(r.status, 1, r.out);
	assert.match(r.out, /LISTED in scripts\/hook-receipt-exceptions\.json but NOT honoured: origin\/main does not resolve here/);

	const origin = mkdtempSync(join(tmpdir(), 'repo-gates-receipts-origin-'));
	git(origin, 'init', '-q', '--bare', '-b', 'main');
	git(dir, 'remote', 'add', 'origin', origin);
	git(dir, 'push', '-q', '--no-verify', 'origin', 'main');
	r = gate(dir);
	assert.equal(r.status, 0, r.out);
	assert.match(r.out, new RegExp(`EXCEPTION HONOURED \\(1 of 1\\)  ${bare.slice(0, 8)}  has NO Hook-Receipt trailer`));
	assert.match(r.out, /reason:     published; rewriting it costs more than the gap/);
	assert.match(r.out, /1 excused by a declared exception/);

	// The list cannot pre-approve the NEXT bypass: a fresh one is still refused.
	const fresh = commitFile(dir, 'd.txt', 'a fresh local bypass', '--no-verify');
	r = gate(dir);
	assert.equal(r.status, 1, r.out);
	assert.match(r.out, new RegExp(`${fresh.slice(0, 8)}  no Hook-Receipt trailer`));
});

test('a branch forked before the install commit and merged after it is not owed receipts', () => {
	const dir = fixture();
	// Forked from the very commit the install was made on top of — the ordinary
	// state of every branch alive on the day of the install.
	git(dir, 'branch', 'old');
	assert.equal(init(dir).status, 0);
	git(dir, 'add', '-A');
	// The install commit itself is made before any hook is wired, and is not owed.
	git(dir, 'commit', '-qm', 'install repo-gates');
	assert.equal(trailer(dir, 'HEAD'), '');
	wireHook(dir);
	// `old` has no scripts/hook-receipt.sh in its tree, so the hook cannot run
	// there: --no-verify stands in for that.
	git(dir, 'checkout', '-q', 'old');
	const onOld = commitFile(dir, 'old.txt', 'made where the hook did not exist', '--no-verify');
	git(dir, 'checkout', '-q', 'main');
	git(dir, 'merge', '-q', '--no-ff', '-m', 'merge old', 'old');
	assert.equal(trailer(dir, onOld), '');
	assert.equal(trailer(dir, 'HEAD'), 'lefthook', 'the merge commit itself is receipted');
	const r = gate(dir);
	assert.equal(r.status, 0, r.out);
	assert.match(r.out, /ok  1 commit\(s\) after cutoff/);
});

test('no cutoff at all: the gate neither fails history nor passes — it SKIPs and says so', () => {
	// Installed but not committed, in a repo with history and in one with none.
	for (const commit of [true, false]) {
		const dir = fixture({ commit });
		assert.equal(init(dir).status, 0);
		const g = gate(dir);
		assert.equal(g.status, 0, g.out);
		assert.match(g.out, /No cutoff is pinned and no commit in this history adds scripts\/hook-receipt\.sh/);
		assert.match(g.out.trimEnd().split('\n').at(-1), /^SKIP: no cutoff — NO commit was checked for a Hook-Receipt trailer$/);
		assert.doesNotMatch(g.out, /^ok /m);
	}
});

test('scripts/gates.sh renders the gate\'s SKIP as a skip row, never as ok', () => {
	// No cutoff at all: installed, not committed.
	const fresh = fixture();
	assert.equal(init(fresh).status, 0);
	let r = gates(fresh);
	assert.match(r.out, /hook-receipts\s+skip\s+\d+s  — no cutoff — NO commit was checked for a Hook-Receipt trailer/);
	assert.doesNotMatch(r.out, /hook-receipts\s+ok/);

	// A pinned cutoff this clone does not have (what a shallow clone sees), on a
	// clean tree, so the run reaches its summary.
	const { dir } = installed();
	const src = readFileSync(join(dir, GATE), 'utf8');
	writeFileSync(join(dir, GATE), src.replace("const CUTOFF = '';", `const CUTOFF = '${'f'.repeat(40)}';`));
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'pin a cutoff that is not here');
	r = gates(dir);
	assert.match(r.out, /hook-receipts\s+skip\s+\d+s  — cutoff ffffffff not in this clone/);
	assert.doesNotMatch(r.out, /hook-receipts\s+ok/);
	assert.match(r.out, /gates SKIPPED \(no input on this machine\): hook-receipts\. Those rows measured nothing\./);
});

test('a pull request: the branch head is green under --ci; a merge made with no hook is red by name', () => {
	const { dir } = installed();
	const ci = () => {
		const r = spawnSync('bash', ['scripts/gates.sh', '--ci'], { cwd: dir, encoding: 'utf8', env: cleanEnv() });
		return { status: r.status, out: r.stdout + r.stderr };
	};
	git(dir, 'checkout', '-q', '-b', 'pr');
	const head = commitFile(dir, 'pr.txt', 'a receipted commit on the branch');
	git(dir, 'checkout', '-q', 'main');
	commitFile(dir, 'main.txt', 'a receipted commit on main');
	assert.equal(trailer(dir, 'main'), 'lefthook');
	assert.equal(trailer(dir, 'pr'), 'lefthook');

	// What the installed workflow checks out: the branch's own head, detached.
	git(dir, 'checkout', '-q', '--detach', head);
	let r = ci();
	assert.equal(r.status, 0, r.out);
	assert.match(r.out, /hook-receipts\s+ok/);
	assert.match(r.out, /gates passed/);

	// What a default checkout gets on a pull_request run: a merge of the two,
	// built by no local git, so no hook ran and it carries no receipt.
	const merge = git(dir, 'commit-tree', '-p', 'main', '-p', 'pr', '-m', 'Merge pr into main', git(dir, 'merge-tree', '--write-tree', 'main', 'pr'));
	git(dir, 'checkout', '-q', '--detach', merge);
	r = ci();
	assert.equal(r.status, 1, r.out);
	assert.match(r.out, /hook-receipts\s+FAIL/);
	assert.match(r.out, new RegExp(`${merge.slice(0, 8)}  no Hook-Receipt trailer\\n  says:  Merge pr into main`));
});

test('a pinned cutoff: set by env at init, kept by --force, a bad one refused, no runtime override', () => {
	const { dir, before } = installed();
	// Pinned EARLIER than the install commit: the install commit is now owed
	// too, and it has its receipt because the hook was wired before it.
	const pin = init(dir, { args: ['--force'], env: { HOOK_RECEIPTS_CUTOFF: before, PUBLISHED_REF: 'origin/trunk' } });
	assert.equal(pin.status, 0, pin.stderr);
	assert.match(pin.stdout, new RegExp(`every commit AFTER ${before.slice(0, 8)} is owed a Hook-Receipt trailer`));
	assert.equal(cutoffIn(dir), before);
	assert.match(readFileSync(join(dir, GATE), 'utf8'), /^const PUBLISHED_REF = 'origin\/trunk';/m);
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'pin the cutoff');
	let g = gate(dir);
	assert.equal(g.status, 0, g.out);
	assert.doesNotMatch(g.out, /DERIVED/, 'a pinned cutoff is not announced as derived');
	assert.match(g.out, new RegExp(`ok  2 commit\\(s\\) after cutoff ${before.slice(0, 8)}`));

	// A re-install with --force rewrites the gate file but keeps both constants:
	// dropping the pin would silently move which commits are owed.
	assert.equal(init(dir, { args: ['--force'] }).status, 0);
	assert.equal(cutoffIn(dir), before);
	assert.match(readFileSync(join(dir, GATE), 'utf8'), /^const PUBLISHED_REF = 'origin\/trunk';/m);

	const bad = init(dir, { args: ['--force'], env: { HOOK_RECEIPTS_CUTOFF: 'no-such-rev' } });
	assert.equal(bad.status, 1);
	assert.match(bad.stderr, /HOOK_RECEIPTS_CUTOFF='no-such-rev' names no commit/);
	assert.equal(cutoffIn(dir), before, 'a refused install wrote nothing');

	// A runtime variable is not a way to move the cutoff.
	git(dir, 'reset', '-q', '--hard');
	const bare = commitFile(dir, 'b.txt', 'made with hooks off', '--no-verify');
	const r = spawnSync(process.execPath, [GATE], { cwd: dir, encoding: 'utf8', env: { ...cleanEnv(), HOOK_RECEIPTS_CUTOFF: bare } });
	assert.equal(r.status, 1, r.stdout + r.stderr);
	assert.match(r.stderr, /no Hook-Receipt trailer/);
});

test('without the prerequisite nothing is installed, and the install says so', () => {
	const noDep = fixture({ lefthook: false });
	let r = init(noDep);
	assert.equal(r.status, 0, r.stderr);
	assert.match(r.stdout, /Hook receipts were NOT installed: lefthook is not a dependency/);
	assert.doesNotMatch(readFileSync(join(noDep, 'lefthook.yml'), 'utf8'), /commit-msg/);
	assert.doesNotMatch(readFileSync(join(noDep, 'scripts/gates.sh'), 'utf8'), /hook-receipts/);
	assert.throws(() => statSync(join(noDep, GATE)));

	const taken = fixture();
	writeFileSync(join(taken, 'lefthook.yml'), 'commit-msg:\n  commands:\n    mine:\n      run: echo mine\n');
	r = init(taken);
	assert.match(r.stdout, /already has a commit-msg block without scripts\/hook-receipt\.sh/);
	assert.doesNotMatch(readFileSync(join(taken, 'scripts/gates.sh'), 'utf8'), /hook-receipts/);
	assert.throws(() => statSync(join(taken, GATE)));

	const off = fixture();
	r = init(off, { args: ['--no-lefthook'] });
	assert.doesNotMatch(readFileSync(join(off, 'scripts/gates.sh'), 'utf8'), /hook-receipts/);
	assert.throws(() => statSync(join(off, GATE)));
});
