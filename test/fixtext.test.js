// Two cross-cutting checks.
//
//  (a) every manifest `prove` row is tied to a test: its `expectRed` text must
//      appear in an assertion in some test/*.test.js, so a new prove row with no
//      test fails here with the row named.
//  (b) one scratch host that triggers every layer, then the two whole-install
//      commands a CI runner runs: `check-ci-skips.mjs` and `gates.sh --ci`.
import './lib/home.js';
import { bdSkip } from './lib/bd.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { borrow } from './lib/borrow.js';
import { bdEnv } from './lib/home.js';
import { OXC_PARSER } from '../lib/plan.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLI = join(ROOT, 'bin', 'repo-gates.js');

// ---------------------------------------------------------------------- (a) ---

/**
 * A test file's text as an assertion would have to spell a message: regex
 * escapes removed (`call\(s\)` reads `call(s)`) and `X{2}` expanded to `XX`,
 * so a message written as a regex still matches the literal the manifest holds.
 */
const unescaped = (src) => src.replace(/\\(.)/g, '$1').replace(/(.)\{(\d+)\}/g, (_, c, n) => c.repeat(Number(n)));

/**
 * `want` occurs in `text` within an `assert`/`expect` statement (the 400
 * characters before it), or in a `const NAME = '...'` that an assertion uses.
 */
function assertedIn(text, want) {
	for (let i = text.indexOf(want); i !== -1; i = text.indexOf(want, i + 1)) {
		if (/\b(?:assert|expect)\b/.test(text.slice(Math.max(0, i - 400), i))) return true;
		const line = text.slice(text.lastIndexOf('\n', i) + 1, i);
		const name = /^\s*(?:const|let)\s+(\w+)\s*=/.exec(line)?.[1];
		if (name && new RegExp(`\\b(?:assert|expect)\\b[^\\n]*\\b${name}\\b`).test(text)) return true;
	}
	return false;
}

test('every manifest prove row has its expectRed text in an assertion in a test file', () => {
	const manifest = JSON.parse(readFileSync(join(ROOT, 'payload', 'MANIFEST.json'), 'utf8'));
	const dir = join(ROOT, 'test');
	const tests = readdirSync(dir)
		.filter((f) => f.endsWith('.test.js') && f !== 'fixtext.test.js')
		.map((f) => ({ f, raw: readFileSync(join(dir, f), 'utf8') }))
		.map((t) => ({ ...t, text: unescaped(t.raw) }));
	const rows = manifest.filter((r) => r.prove);
	assert.ok(rows.length >= 14, `only ${rows.length} prove rows: the manifest was read wrong`);

	const untied = [];
	for (const r of rows) {
		const want = r.prove.expectRed;
		assert.equal(typeof want, 'string', `${r.payload}: prove.expectRed must be a string`);
		assert.ok(want.length >= 12, `${r.payload}: expectRed ${JSON.stringify(want)} is too short to be a message`);
		if (!tests.some((t) => assertedIn(t.text, want))) untied.push(`${r.payload}: ${JSON.stringify(want)}`);
	}
	assert.deepEqual(
		untied,
		[],
		`prove row(s) whose expectRed appears in no test/*.test.js assertion. Add the test that plants the defect and asserts this message, or make expectRed the gate's actual message:\n${untied.join('\n')}`,
	);
});

// ---------------------------------------------------------------------- (b) ---

// typescript: the type-check gate runs its tsc; oxc-parser: mirrors, test-clones and type-laundering import it;
// vitest: the installed drift guard is a vitest file.
const { dir: MODULES, skip: NO_MODULES } = borrow(['typescript/package.json', 'oxc-parser/package.json', '.bin/vitest']);
const TS_PKG = join(MODULES ?? '', 'typescript');
const OXC_PKG = join(MODULES ?? '', 'oxc-parser');
const VITEST = join(MODULES ?? '', '.bin', 'vitest');

const cleanEnv = (extra = {}) => {
	const env = { ...bdEnv(), BD_NON_INTERACTIVE: '1' };
	for (const k of Object.keys(env)) {
		if (/^(BEADS_|BD_ACTOR$|BOARD_SYNC_|GIT_DIR$|GIT_WORK_TREE$|GIT_INDEX_FILE$)/.test(k)) delete env[k];
	}
	delete env.HOOK_RECEIPTS_CUTOFF;
	delete env.PUBLISHED_REF;
	return { ...env, ...extra };
};
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: cleanEnv() }).trim();

/**
 * A directory holding a fake `npx` that records its arguments and succeeds.
 * Every command the installer derives through `npx` runs against it: `tsc`
 * (type-check) and `lefthook install`. Nothing the shim answers is a measurement
 * of the host.
 */
function installShim(bin, log) {
	const f = join(bin, 'npx');
	writeFileSync(f, `#!/bin/sh\necho "$*" >> '${log}'\nexit 0\n`);
	chmodSync(f, 0o755);
}

/** Gate names, in order, of an install of every layer on an npm host with bd, Playwright, vitest, typescript, oxc-parser and lefthook. */
const ALL_LAYER_GATES = [
	'ci-skips',
	'e2e-discovery',
	'e2e-freshness',
	'red-arms',
	'hook-receipts',
	'board-sync',
	'parked-items',
	'review-undone',
	'lane-pending',
	'breakpoints',
	'mirrors',
	'test-clones',
	'type-laundering',
	// `npx vitest run --config tests/drift-referents.vitest.config.ts`: the shim's exit 0, not the guard.
	'drift-referents',
	'baseline-commits',
	'temp-dirs',
	'type-check',
	'test',
];

test('all layers on one host: every gate row is ok or skip, the two CI skips are the ones the installer named', { skip: bdSkip(NO_MODULES) }, () => {
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-alllayers-'));
	writeFileSync(
		join(dir, 'package.json'),
		JSON.stringify({
			name: 'fx',
			version: '1.0.0',
			scripts: { test: 'echo the-test-script-ran' },
			devDependencies: { vitest: '^2.0.0', typescript: '^5.0.0', 'oxc-parser': OXC_PARSER, '@playwright/test': '^1.40.0', lefthook: '^1.0.0' },
		}),
	);
	writeFileSync(join(dir, 'tsconfig.json'), '{"compilerOptions":{"strict":true}}\n');
	writeFileSync(join(dir, '.gitignore'), 'node_modules\ntest-results\n');
	git(dir, 'init', '-q', '-b', 'main');
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-q', '-m', 'before the install');
	execFileSync('bd', ['init', '--prefix', 'tst', '--skip-hooks', '--non-interactive', '--quiet'], { cwd: dir, env: cleanEnv(), stdio: 'ignore' });
	if (git(dir, 'status', '--porcelain')) {
		git(dir, 'add', '-A');
		git(dir, 'commit', '-q', '-m', 'bd init');
	}

	// The two real packages, by symlink: typescript, so type-check runs for real, and
	// oxc-parser, so the three gates that import it do. Nothing else is borrowed.
	mkdirSync(join(dir, 'node_modules'));
	symlinkSync(TS_PKG, join(dir, 'node_modules', 'typescript'));
	symlinkSync(OXC_PKG, join(dir, 'node_modules', 'oxc-parser'));

	const shim = mkdtempSync(join(tmpdir(), 'repo-gates-allshim-'));
	const log = join(shim, 'calls.log');
	installShim(shim, log);
	const env = cleanEnv({ PATH: `${shim}${delimiter}${process.env.PATH}` });
	const inst = spawnSync(process.execPath, [CLI, 'init', '--all'], { cwd: dir, encoding: 'utf8', env });
	assert.equal(inst.status, 0, `${inst.stdout}${inst.stderr}`);
	// Commit WITHOUT any git hook: the install commit is the hook-receipts
	// cutoff, and this host runs no lefthook (the shim stands in for its install).
	git(dir, '-c', 'core.hooksPath=/dev/null', 'add', '-A');
	git(dir, '-c', 'core.hooksPath=/dev/null', 'commit', '-q', '-m', 'install repo-gates');

	const gatesSh = readFileSync(join(dir, 'scripts/gates.sh'), 'utf8');
	const names = /^NAMES=\((.*)\)$/m.exec(gatesSh)?.[1].split(' ');
	assert.deepEqual(names, ALL_LAYER_GATES, 'the gate set of an all-layers install changed: update ALL_LAYER_GATES here, and say what the new gate runs against');
	assert.match(gatesSh, /^CI_SKIP_NAMES=\(e2e-freshness board-sync\)$/m, 'the two CI skips the installer named');

	const skips = spawnSync(process.execPath, ['scripts/check-ci-skips.mjs'], { cwd: dir, encoding: 'utf8', env });
	assert.equal(skips.status, 0, `${skips.stdout}${skips.stderr}`);
	assert.match(skips.stdout, /ci-skips: 18 gates checked, 2 CI skips declared, no browser gate unskipped/);

	const ci = spawnSync('bash', ['scripts/gates.sh', '--ci'], { cwd: dir, encoding: 'utf8', env });
	const out = `${ci.stdout}${ci.stderr}`;
	assert.equal(ci.status, 0, out);
	assert.doesNotMatch(out, /\bFAIL\b/);
	assert.match(out, /^gates passed in /m);

	// Every row, by name and status, in order: a gate added without updating this
	// test changes this list and turns it red.
	const rows = [...out.matchAll(/^ {2}([a-z][a-z0-9-]*) +(ok|skip \(ci\)|skip|FAIL)(?= |$)/gm)].map((m) => [m[1], m[2]]);
	assert.deepEqual(
		rows.map(([n]) => n),
		ALL_LAYER_GATES,
	);
	for (const [n, s] of rows) assert.ok(s === 'ok' || s === 'skip' || s === 'skip (ci)', `${n} is ${s}`);
	assert.deepEqual(
		rows.filter(([, s]) => s === 'skip (ci)').map(([n]) => n),
		['e2e-freshness', 'board-sync'],
		'the CI skips are the two the installer named, no others',
	);
	// parked-items is `ok` here, not skip: the installer listed suppression files.
	assert.deepEqual(
		rows.filter(([, s]) => s === 'ok').map(([n]) => n),
		['ci-skips', 'e2e-discovery', 'hook-receipts', 'parked-items', 'drift-referents', 'temp-dirs', 'type-check', 'test'],
	);

	// Which rows ran for real and which against the shim:
	//  - NOT RUN under --ci: e2e-freshness and board-sync (the two CI skips).
	//  - SHIM (`npx`, recorded below): type-check and drift-referents are the
	//    shim's exit 0, so no tsc and no vitest ran in the gate row. The drift
	//    guard runs for real at the end of this test, by vitest directly.
	//  - REAL: e2e-discovery (scripts/e2e-integrity.sh finds no Playwright config
	//    in this host, so it passes without calling npx at all), ci-skips,
	//    red-arms, hook-receipts, parked-items, review-undone, lane-pending, breakpoints, mirrors, test-clones, type-laundering (the
	//    three that import oxc-parser use the real package), baseline-commits,
	//    temp-dirs, and `test` (`npm run test`, a script that echoes). Most read
	//    `skip`: a fresh install gives them nothing to measure, and say so.
	//  - NOT COVERED: slop-check (no oxlint here), a Playwright browser, lefthook
	//    itself (`npx lefthook install` hit the shim), and the hooks.
	const calls = readFileSync(log, 'utf8').trim().split('\n').sort();
	assert.deepEqual(
		calls.filter((c) => !/^lefthook /.test(c)),
		['tsc --noEmit', 'vitest run --config tests/drift-referents.vitest.config.ts'],
	);

	// The ai layer: its hooks merged into the .claude/settings.json `bd init`
	// wrote (bd's SessionStart hook kept), the six skills, and a process
	// section carrying the board, lanes and e2e parts this host has.
	const settings = JSON.parse(readFileSync(join(dir, '.claude/settings.json'), 'utf8'));
	const commands = (event) => settings.hooks[event].flatMap((g) => g.hooks.map((h) => h.command));
	assert.deepEqual(commands('SessionStart'), ['bd prime --hook-json']);
	assert.deepEqual(commands('PreToolUse'), ['"$CLAUDE_PROJECT_DIR/.claude/hooks/block-owed-verification.sh"', 'node "$CLAUDE_PROJECT_DIR/scripts/hooks/lane-first-guard.mjs"']);
	for (const s of ['delivery-loop', 'earn-the-green', 'park-with-a-condition', 'one-fact-one-place', 'latent-affordances', 'ask-with-consequences']) {
		assert.ok(existsSync(join(dir, '.claude/skills', s, 'SKILL.md')), s);
	}
	const doc = readFileSync(join(dir, 'CLAUDE.md'), 'utf8');
	for (const h of ['## Open work', '## Parallel lanes', '`e2e-freshness`', 'block-owed-verification.sh` refuses']) assert.ok(doc.includes(h), h);
	assert.doesNotMatch(doc, /<!-- \/?repo-gates:(?!process)[^>]*-->/);

	// The installed drift guard over the whole install. It is a vitest file, so
	// repo-gates' own node_modules replaces the typescript-only one, read-only.
	rmSync(join(dir, 'node_modules'), { recursive: true });
	symlinkSync(MODULES, join(dir, 'node_modules'));
	const report = join(shim, 'vitest.json');
	const drift = spawnSync(VITEST, ['run', 'tests/drift-referents.test.ts', '--reporter=default', '--reporter=json', `--outputFile=${report}`], { cwd: dir, encoding: 'utf8', env: cleanEnv() });
	const j = JSON.parse(readFileSync(report, 'utf8'));
	assert.equal(j.numFailedTests, 0, `${drift.stdout}${drift.stderr}`.slice(0, 6000));
	assert.ok(j.numPassedTests > 30 && j.numPassedTests === j.numTotalTests, `${j.numPassedTests} of ${j.numTotalTests}`);
});
