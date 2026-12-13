// The gate runner's own claims, each by inversion in a scratch install: plant
// the defect, demand red WITH the runner's own message, remove it, demand green.
// A non-zero exit alone proves nothing; it could be red for any reason.
import './lib/home.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { OXC_PARSER } from '../lib/plan.js';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLI = join(ROOT, 'bin', 'repo-gates.js');
// macOS ships bash 3.2 at /bin/bash, where an empty array under `set -u` is an
// unbound variable. That is the shell the empty CI skip list has to survive.
const BASH = existsSync('/bin/bash') ? '/bin/bash' : 'bash';
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
const init = (cwd, ...args) => execFileSync(process.execPath, [CLI, 'init', ...args], { cwd, encoding: 'utf8' });
const commit = (dir, msg) => {
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', msg);
};
/** Run an installed script; never throws. `out` is stdout + stderr. */
const sh = (dir, script, args = [], env = {}) => {
	const r = spawnSync(BASH, [script, ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, ...env } });
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
};
const ciSkips = (dir) => {
	const r = spawnSync(process.execPath, ['scripts/check-ci-skips.mjs'], { cwd: dir, encoding: 'utf8' });
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
};
const stamp = (dir) => join(dir, '.git', 'gates-ok');

/** A scratch repo; no linter, so the gate set is `ci-skips test` and needs no network. */
function scratch(pkg = {}, files = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-gates-'));
	writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'fx', version: '1.0.0', scripts: { test: 'echo ok' }, ...pkg }, null, 2));
	for (const [p, body] of Object.entries(files)) {
		mkdirSync(dirname(join(dir, p)), { recursive: true });
		writeFileSync(join(dir, p), body);
	}
	git(dir, 'init', '-q');
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	commit(dir, 'init');
	return dir;
}
function installed(pkg, files, ...flags) {
	const dir = scratch(pkg, files);
	init(dir, ...flags);
	commit(dir, 'gates');
	return dir;
}
const GATES = 'scripts/gates.sh';
const rewrite = (dir, rel, fn) => {
	const before = readFileSync(join(dir, rel), 'utf8');
	const after = fn(before);
	assert.notEqual(after, before, `the plant must change ${rel}`);
	writeFileSync(join(dir, rel), after);
	return () => writeFileSync(join(dir, rel), before);
};
const skipList = (names, whys) => (s) => s.replace(/^CI_SKIP_NAMES=\(\)$/m, `CI_SKIP_NAMES=(${names})`).replace(/^CI_SKIP_WHY=\(\)$/m, `CI_SKIP_WHY=(${whys})`);
const addGate = (name, cmd) => (s) => s.replace(/^NAMES=\(/m, `NAMES=(${name} `).replace(/^CMDS=\(\n/m, `CMDS=(\n\t"${cmd}"\n`);

// ------------------------------------------------------------- the flags ---

test('--ci runs every gate and writes no stamp, even on a clean tree', () => {
	const dir = installed();
	const r = sh(dir, GATES, ['--ci']);
	assert.equal(r.status, 0, r.out);
	assert.match(r.out, /ci-skips\s+ok/);
	assert.match(r.out, /test\s+ok/);
	assert.match(r.out, /--no-stamp: nothing written/);
	assert.equal(existsSync(stamp(dir)), false, '--ci must not stamp');
	// Control: the same tree without the flag does stamp, so the absence above is the flag's.
	const plain = sh(dir, GATES);
	assert.equal(plain.status, 0, plain.out);
	assert.equal(readFileSync(stamp(dir), 'utf8').trim(), git(dir, 'rev-parse', 'HEAD').trim());
});

test('--ci and --no-stamp do not refuse a dirty tree; the plain run does', () => {
	const dir = installed();
	writeFileSync(join(dir, 'dirty.txt'), 'x');
	for (const flag of ['--ci', '--no-stamp']) {
		const r = sh(dir, GATES, [flag]);
		assert.equal(r.status, 0, r.out);
		assert.doesNotMatch(r.out, /DIRTY/);
	}
	const plain = sh(dir, GATES);
	assert.equal(plain.status, 1);
	assert.match(plain.out, /tree is DIRTY — no stamp written/);
	assert.equal(existsSync(stamp(dir)), false);
});

test('an unknown argument is refused with the usage line, before any gate runs', () => {
	const dir = installed();
	const r = sh(dir, GATES, ['--cii']);
	assert.equal(r.status, 2);
	assert.match(r.out, /gates: unknown argument '--cii'\. Usage: gates\.sh \[--ci \| --no-stamp\]/);
	assert.doesNotMatch(r.out, /ci-skips/);
});

// ----------------------------------------------------- the CI skip list ---

test('a CI skip naming a non-gate is BROKEN; fixed, the run is green', () => {
	const dir = installed();
	const restore = rewrite(dir, GATES, skipList('no-such-gate', '"a reason"'));
	for (const args of [[], ['--ci']]) {
		const r = sh(dir, GATES, args);
		assert.equal(r.status, 1, r.out);
		assert.match(r.out, /gates is BROKEN — CI_SKIP_NAMES lists 'no-such-gate', which is not a gate\./);
		assert.doesNotMatch(r.out, /\bok\b/, 'no gate may run on a broken set');
	}
	restore();
	assert.equal(sh(dir, GATES, ['--ci']).status, 0);
});

test('a CI skip with no reason (count mismatch) is BROKEN; fixed, the run is green', () => {
	const dir = installed();
	const restore = rewrite(dir, GATES, skipList('test', ''));
	const r = sh(dir, GATES, ['--ci']);
	assert.equal(r.status, 1, r.out);
	assert.match(r.out, /gates is BROKEN — 1 CI skips but 0 reasons\./);
	restore();
	assert.equal(sh(dir, GATES, ['--ci']).status, 0);
});

test('NAMES and CMDS out of step is BROKEN', () => {
	const dir = installed();
	const restore = rewrite(dir, GATES, (s) => s.replace(/^NAMES=\(/m, 'NAMES=(extra '));
	const r = sh(dir, GATES);
	assert.equal(r.status, 1, r.out);
	assert.match(r.out, /gates is BROKEN — 3 names but 2 commands\./);
	restore();
	assert.equal(sh(dir, GATES, ['--no-stamp']).status, 0);
});

test('an EMPTY gate set is BROKEN, not a clean run', () => {
	const dir = installed();
	rewrite(dir, GATES, (s) => s.replace(/^NAMES=\(.*\)$/m, 'NAMES=()').replace(/^CMDS=\(\n[\s\S]*?^\)/m, 'CMDS=()'));
	const r = sh(dir, GATES);
	assert.equal(r.status, 1, r.out);
	assert.match(r.out, /gates is BROKEN — the gate set is EMPTY/);
});

test('a declared CI skip is a visible row under --ci and runs everywhere else', () => {
	// The `test` gate fails, so a run that executes it is red and one that skips it is green.
	const dir = installed({ scripts: { test: 'echo the-test-ran && exit 1' } });
	rewrite(dir, GATES, skipList('test', '"needs a thing a fresh clone does not have"'));
	const ci = sh(dir, GATES, ['--ci']);
	assert.equal(ci.status, 0, ci.out);
	assert.match(ci.out, /test\s+skip \(ci\) — needs a thing a fresh clone does not have/);
	const local = sh(dir, GATES, ['--no-stamp']);
	assert.equal(local.status, 1, 'outside --ci the skip list skips nothing');
	assert.match(local.out, /gates FAILED at 'test'/);
});

// ------------------------------------------- BYPASS: / SKIP: / the stamp ---

test('a gate whose last line is BYPASS: is not `ok`, is recorded in the stamp, and is surfaced at push', () => {
	const dir = installed({ scripts: { test: 'echo "BYPASS: waived by HATCH=1"' } });
	const r = sh(dir, GATES);
	assert.equal(r.status, 0, r.out);
	assert.match(r.out, /test\s+BYPASS\s+\d+s\s+— waived by HATCH=1/);
	assert.match(r.out, /BYPASSING: test\./);
	const lines = readFileSync(stamp(dir), 'utf8').trim().split('\n');
	assert.equal(lines[0], git(dir, 'rev-parse', 'HEAD').trim(), 'line 1 stays the commit');
	assert.equal(lines[1], 'bypassed=test');
	const push = sh(dir, 'scripts/check-gates.sh');
	assert.equal(push.status, 0, push.out);
	assert.match(push.out, /but BYPASSING: test/);
});

test('a gate whose last line is SKIP: is a skip row, recorded and surfaced; a plain gate is `ok`', () => {
	const dir = installed({ scripts: { test: 'echo "SKIP: no input on this machine"' } });
	const r = sh(dir, GATES);
	assert.equal(r.status, 0, r.out);
	assert.match(r.out, /test\s+skip\s+\d+s\s+— no input on this machine/);
	assert.match(r.out, /ci-skips\s+ok/);
	assert.match(readFileSync(stamp(dir), 'utf8'), /^skipped=test$/m);
	const push = sh(dir, 'scripts/check-gates.sh');
	assert.equal(push.status, 0, push.out);
	assert.match(push.out, /SKIPPED \(no input here\): test/);
	assert.match(push.out, /— ok\./);
});

test("a passing gate's NOTICE: lines are printed under its row", () => {
	const dir = installed({ scripts: { test: 'echo "NOTICE: ran without the usual server" && echo done' } });
	const r = sh(dir, GATES, ['--no-stamp']);
	assert.equal(r.status, 0, r.out);
	assert.match(r.out, /test\s+ok\s+\d+s\n  \(test: ran without the usual server\)/);
});

// ------------------------------------------------------- leaked GIT_DIR ---

test('a leaked GIT_DIR does not move the stamp into another repository', () => {
	const dir = installed();
	const other = scratch();
	const leak = { GIT_DIR: join(other, '.git') };
	const r = sh(dir, GATES, [], leak);
	assert.equal(r.status, 0, r.out);
	assert.equal(existsSync(stamp(other)), false, 'the other repository must not be stamped');
	assert.equal(readFileSync(stamp(dir), 'utf8').trim(), git(dir, 'rev-parse', 'HEAD').trim());
	const push = sh(dir, 'scripts/check-gates.sh', [], leak);
	assert.equal(push.status, 0, push.out);
	// And the refusal still reads THIS repository: move HEAD here, leak again.
	writeFileSync(join(dir, 'later.txt'), 'x');
	commit(dir, 'later');
	const stale = sh(dir, 'scripts/check-gates.sh', [], leak);
	assert.equal(stale.status, 1);
	assert.match(stale.out, /does not name HEAD/);
});

test('the shell scrub list is the node scrub list', async () => {
	const line = readFileSync(join(ROOT, 'payload/scripts/lib/git-env.sh'), 'utf8')
		.split('\n')
		.filter((l) => l.startsWith('unset '));
	assert.equal(line.length, 1, 'git-env.sh carries exactly one `unset` line');
	const { REDIRECTING } = await import(join(ROOT, 'payload/scripts/lib/git-env.mjs'));
	assert.deepEqual(
		line[0]
			.replace(/^unset\s+/, '')
			.trim()
			.split(/\s+/)
			.sort(),
		[...REDIRECTING].sort(),
	);
});

// ------------------------------------------------------------- ci-skips ---

test('ci-skips parses the INSTALLED gates.sh and is green on a fresh install', () => {
	const dir = installed();
	const r = ciSkips(dir);
	assert.equal(r.status, 0, r.out);
	assert.match(r.out, /ci-skips: 2 gates checked, 0 CI skips declared/);
});

test('ci-skips: a gate that imports @playwright and is not a CI skip is red; skipped with a reason, green', () => {
	const dir = installed({}, { 'scripts/check-browser.mjs': "import { chromium } from '@playwright/test';\nvoid chromium;\n" });
	rewrite(dir, GATES, addGate('browser', 'node scripts/check-browser.mjs'));
	const red = ciSkips(dir);
	assert.equal(red.status, 1, red.out);
	assert.match(red.out, /ci-skips: a gate that launches a browser is NOT in CI_SKIP_NAMES\./);
	assert.match(red.out, /browser\s+\(scripts\/check-browser\.mjs imports @playwright\)/);
	rewrite(dir, GATES, skipList('browser', '"no browser in CI"'));
	const green = ciSkips(dir);
	assert.equal(green.status, 0, green.out);
	assert.match(green.out, /3 gates checked, 1 CI skips declared/);
});

test('ci-skips reaches a browser gate through a package.json script, for every package manager spelling', () => {
	for (const cmd of ['npm run check:browser', 'bun run check:browser', 'pnpm run check:browser', 'yarn check:browser']) {
		const dir = installed(
			{ scripts: { test: 'echo ok', 'check:browser': 'node scripts/check-browser.mjs' } },
			{ 'scripts/check-browser.mjs': "import { chromium } from '@playwright/test';\nvoid chromium;\n" },
		);
		rewrite(dir, GATES, addGate('browser', cmd));
		const red = ciSkips(dir);
		assert.equal(red.status, 1, `${cmd}: ${red.out}`);
		assert.match(red.out, /a gate that launches a browser is NOT in CI_SKIP_NAMES/, cmd);
	}
});

test('ci-skips: a check:/lint: script no gate runs is red; gated, green', () => {
	const dir = installed({ scripts: { test: 'echo ok', 'check:thing': 'echo checked' } });
	const red = ciSkips(dir);
	assert.equal(red.status, 1, red.out);
	assert.match(red.out, /ci-skips: a verifier exists that no gate runs\./);
	assert.match(red.out, /package\.json script: check:thing/);
	rewrite(dir, GATES, addGate('thing', 'npm run check:thing'));
	assert.equal(ciSkips(dir).status, 0);
});

test('ci-skips: a scripts/check-* file no gate row runs is red; gated, green', () => {
	const dir = installed({}, { 'scripts/check-orphan.mjs': 'process.exit(0);\n' });
	const red = ciSkips(dir);
	assert.equal(red.status, 1, red.out);
	assert.match(red.out, /ci-skips: a check script exists that no gate row runs\./);
	assert.match(red.out, /scripts\/check-orphan\.mjs/);
	rewrite(dir, GATES, addGate('orphan', 'node scripts/check-orphan.mjs'));
	assert.equal(ciSkips(dir).status, 0);
});

test('the installer says so when ci-skips is red on the host as installed', () => {
	const dir = scratch({ scripts: { test: 'echo ok', 'lint:css': 'echo checked' } });
	const out = init(dir);
	assert.match(out, /The ci-skips gate is RED on this repo as installed/);
	assert.match(out, /package\.json script: lint:css/);
	assert.doesNotMatch(init(scratch()), /ci-skips gate is RED/);
});

test('the installer note carries the offender line of the second rule, under the gate message', () => {
	const out = init(scratch({ scripts: { test: 'echo ok', 'lint:css': 'echo css' } }));
	assert.match(out, /ci-skips: a verifier exists that no gate runs\.\n\s*\n {8}package\.json script: lint:css\n/);
});

test('the installer note carries the offender line of the third rule, under the gate message', () => {
	const out = init(scratch({}, { 'scripts/check-orphan.mjs': 'process.exit(0);\n' }));
	assert.match(out, /ci-skips: a check script exists that no gate row runs\.\n\s*\n {8}scripts\/check-orphan\.mjs\n/);
});

test('ci-skips: a fixer script (:fix, :write) is not a verifier, and the green line says it was not counted', () => {
	const dir = installed({ scripts: { test: 'echo ok', 'lint:fix': 'oxlint --fix', 'check:write': 'biome check --write' } });
	const r = ciSkips(dir);
	assert.equal(r.status, 0, r.out);
	assert.match(r.out, /not counted as verifiers \(they rewrite files\): lint:fix, check:write\./);
	assert.doesNotMatch(init(scratch({ scripts: { test: 'echo ok', 'lint:fix': 'oxlint --fix' } })), /ci-skips gate is RED/);
});

test('ci-skips: look-alike names (check:fix-me, lint:fixtures) and a real lint:css still count as ungated verifiers', () => {
	for (const name of ['check:fix-me', 'lint:fixtures', 'lint:css']) {
		const r = ciSkips(installed({ scripts: { test: 'echo ok', [name]: 'echo checked' } }));
		assert.equal(r.status, 1, `${name}: ${r.out}`);
		assert.match(r.out, new RegExp(`package\\.json script: ${name}\n`));
	}
});

test('ci-skips is green on a fresh --all install, with and without the oxc-parser package', () => {
	for (const devDependencies of [
		{ vitest: '^2.0.0', typescript: '^5.0.0' },
		{ vitest: '^2.0.0', typescript: '^5.0.0', 'oxc-parser': OXC_PARSER },
	]) {
		const dir = scratch({ devDependencies });
		const out = init(dir, '--all');
		assert.doesNotMatch(out, /ci-skips gate is RED/);
		const r = ciSkips(dir);
		assert.equal(r.status, 0, r.out);
		// A check script is copied exactly when its gate row exists.
		assert.equal(existsSync(join(dir, 'scripts/check-mirrors.mjs')), Boolean(devDependencies['oxc-parser']));
	}
});

// --------------------------------------------------------- the workflow ---

const workflow = (dir) => readFileSync(join(dir, '.github/workflows/gates.yml'), 'utf8');

test('the CI workflow lands, runs gates.sh --ci, and installs with the detected package manager', () => {
	const cases = [
		{ lock: null, install: 'npm install', setup: /actions\/setup-node@v4/ },
		{ lock: 'package-lock.json', install: 'npm ci', setup: /actions\/setup-node@v4/ },
		{ lock: 'bun.lock', install: 'bun install --frozen-lockfile', setup: /oven-sh\/setup-bun@v2/ },
		{ lock: 'pnpm-lock.yaml', install: 'pnpm install --frozen-lockfile', setup: /corepack enable/ },
		{ lock: 'yarn.lock', install: 'yarn install --frozen-lockfile', setup: /corepack enable/ },
	];
	for (const c of cases) {
		const dir = scratch({}, c.lock ? { [c.lock]: '' } : {});
		init(dir);
		const yml = workflow(dir);
		assert.ok(yml.includes(`      - run: ${c.install}\n`), `${c.lock}: ${yml}`);
		assert.match(yml, c.setup, String(c.lock));
		assert.match(yml, /run: bash scripts\/gates\.sh --ci/);
		assert.doesNotMatch(yml, /@@/, 'every token was substituted');
		if (c.lock !== 'bun.lock') assert.doesNotMatch(yml, /\bbun\b/, `${c.lock}: no bun in a non-bun workflow`);
	}
});

test('the CI workflow triggers on the branch this repository actually has', () => {
	const dir = scratch();
	git(dir, 'branch', '-m', 'master');
	init(dir);
	assert.match(workflow(dir), /push:\n\s+branches: \[master\]/);
	assert.match(workflow(dir), /pull_request:\n\s+branches: \[master\]/);
});

test('the CI workflow checks out the pull request head commit, with full history', () => {
	const dir = scratch();
	init(dir);
	// The host's merge commit for a pull_request run was made by no local git,
	// so it has no hook receipt and the hook-receipts gate cannot pass on it.
	assert.match(workflow(dir), /uses: actions\/checkout@v4\n\s+with:\n(?:\s+.*\n)*?\s+ref: \$\{\{ github\.event\.pull_request\.head\.sha \|\| github\.sha \}\}\n/);
	assert.match(workflow(dir), /^\s+fetch-depth: 0$/m);
});

test('an existing workflow of the same name is kept without --force and replaced with it', () => {
	const mine = 'name: mine\non: push\njobs: {}\n';
	const dir = scratch({}, { '.github/workflows/gates.yml': mine });
	const out = init(dir);
	assert.equal(workflow(dir), mine);
	assert.match(out, /- \.github\/workflows\/gates\.yml \(exists/);
	init(dir, '--force');
	assert.match(workflow(dir), /run: bash scripts\/gates\.sh --ci/);
});

test('--dry-run writes no workflow and none of the new core files', () => {
	const dir = scratch();
	init(dir, '--dry-run');
	for (const f of ['.github/workflows/gates.yml', 'scripts/check-ci-skips.mjs', 'scripts/lib/gate-names.mjs', 'scripts/lib/git-env.sh']) {
		assert.equal(existsSync(join(dir, f)), false, f);
	}
});

// -------------------------------------------------------- the load wait ---
// gates.sh waits for a low 1-minute load average before its first row. The tests
// read the load from a file (GATES_TEST_LOAD_FILE), so the plant is a number in it.

/** Run gates.sh with the load read from a file holding `load`; `then`, when given, is written to it after `after` seconds. */
const loaded = (dir, load, env = {}, { then, after = 2, args = [], timeout = 30000 } = {}) => {
	const file = join(dir, '.git', 'load');
	writeFileSync(file, `${load}\n`);
	const swap = then === undefined ? '' : `(sleep ${after}; echo ${then} > "$GATES_TEST_LOAD_FILE") & `;
	const r = spawnSync(BASH, ['-c', `${swap}exec "${BASH}" ${GATES} "$@"`, 'gates', ...args], {
		cwd: dir,
		encoding: 'utf8',
		timeout,
		env: { ...process.env, GATES_TEST_LOAD_FILE: file, GATES_LOAD_POLL_SECONDS: '1', ...env },
	});
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
};

test('load wait: above the threshold it says it waits, before any row runs, and starts once the load drops', () => {
	const dir = installed();
	const r = loaded(dir, '9.5', { GATES_MAX_LOAD: '5' }, { then: '0.5' });
	assert.equal(r.status, 0, r.out);
	assert.match(r.out, /WAITING: the 1-minute load average 9\.5 is not below 5; next reading in 1s/);
	assert.ok(r.out.indexOf('WAITING') < r.out.indexOf('ci-skips'), `the wait comes before the first row:\n${r.out}`);
	assert.match(r.out, /test\s+ok/);
	// Control: the same tree below the threshold does not wait, so the line above is the load's.
	const calm = loaded(dir, '0.5', { GATES_MAX_LOAD: '5' });
	assert.equal(calm.status, 0, calm.out);
	assert.doesNotMatch(calm.out, /WAITING/);
});

test('load wait: a load printed with a decimal comma (a de_DE or pl_PL locale) is read, not skipped', () => {
	const dir = installed();
	const r = loaded(dir, '9,5', { GATES_MAX_LOAD: '5', LC_ALL: 'de_DE.UTF-8' }, { then: '0,5' });
	assert.equal(r.status, 0, r.out);
	assert.match(r.out, /WAITING: the 1-minute load average 9\.5 is not below 5/);
	assert.doesNotMatch(r.out, /could not read/);
});

test('load wait: the default threshold is 4 x the logical CPU count', () => {
	const dir = installed();
	const env = { ...process.env };
	delete env.GATES_MAX_LOAD;
	const file = join(dir, '.git', 'load');
	writeFileSync(file, '100000\n');
	const r = spawnSync(BASH, [GATES], { cwd: dir, encoding: 'utf8', timeout: 4000, env: { ...env, GATES_TEST_LOAD_FILE: file, GATES_LOAD_POLL_SECONDS: '1' } });
	const cpus = Number(execFileSync('getconf', ['_NPROCESSORS_ONLN'], { encoding: 'utf8' }).trim());
	assert.match(`${r.stdout}`, new RegExp(`load average 100000 is not below ${cpus * 4};`));
	assert.doesNotMatch(`${r.stdout}`, /ci-skips/, 'no row runs while it waits');
});

test('load wait: --ci never waits, GATES_MAX_LOAD=off does not wait, an unreadable load is not waited for', () => {
	const dir = installed();
	const ci = loaded(dir, '99', { GATES_MAX_LOAD: '1' }, { args: ['--ci'], timeout: 20000 });
	assert.equal(ci.status, 0, ci.out);
	assert.doesNotMatch(ci.out, /WAITING|load average/);
	const off = loaded(dir, '99', { GATES_MAX_LOAD: 'off' }, { timeout: 20000 });
	assert.equal(off.status, 0, off.out);
	assert.doesNotMatch(off.out, /WAITING|load average/);
	const unread = loaded(dir, 'n/a', { GATES_MAX_LOAD: '1' }, { timeout: 20000 });
	assert.equal(unread.status, 0, unread.out);
	assert.match(unread.out, /could not read the load average \('n\/a'\), so not waiting for it/);
});

test('load wait: a GATES_MAX_LOAD or poll that is not a number stops the run before any row', () => {
	const dir = installed();
	const bad = loaded(dir, '0.5', { GATES_MAX_LOAD: 'high' });
	assert.equal(bad.status, 2, bad.out);
	assert.match(bad.out, /GATES_MAX_LOAD must be a number above 0 or 'off', not 'high'/);
	assert.doesNotMatch(bad.out, /ci-skips/);
	// 0 is a number, and no load is below it: refused, not a run that never starts.
	const zero = loaded(dir, '0.5', { GATES_MAX_LOAD: '0.0' }, { timeout: 10000 });
	assert.equal(zero.status, 2, zero.out);
	assert.match(zero.out, /GATES_MAX_LOAD must be a number above 0 or 'off', not '0\.0'/);
	const poll = loaded(dir, '0.5', { GATES_MAX_LOAD: '5', GATES_LOAD_POLL_SECONDS: '0' });
	assert.equal(poll.status, 2, poll.out);
	assert.match(poll.out, /GATES_LOAD_POLL_SECONDS must be a whole number of seconds from 1, not '0'/);
});
