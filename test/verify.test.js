// The ci-skips gate counts `verify:*` / `verify-*` package.json scripts and
// `scripts/verify-*` files as verifiers, the way it counts `check:*` / `lint:*` and
// `scripts/check-*`. Found on an install where `verify-benchmarks` (an offline sha256
// check inside the host's own `ci` script) was run by no gate row and ci-skips printed ok.
// One test per row of the lane's case table; each plants the defect, demands the gate's
// OWN message, then removes it and demands green.
import './lib/home.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'repo-gates.js');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const init = (cwd) => execFileSync(process.execPath, [CLI, 'init'], { cwd, encoding: 'utf8' });
const ciSkips = (cwd) => {
	const r = spawnSync(process.execPath, ['scripts/check-ci-skips.mjs'], { cwd, encoding: 'utf8' });
	return { code: r.status, out: `${r.stdout}${r.stderr}` };
};
const write = (cwd, rel, body) => {
	mkdirSync(dirname(join(cwd, rel)), { recursive: true });
	writeFileSync(join(cwd, rel), body);
};
const commit = (cwd, msg) => {
	git(cwd, 'add', '-A');
	git(cwd, 'commit', '-qm', msg);
};
const made = [];
after(() => {
	for (const d of made) rmSync(d, { recursive: true, force: true });
});

const GATES = 'scripts/gates.sh';
const CI_SKIPS = 'scripts/check-ci-skips.mjs';
const addGate = (name, cmd) => (s) =>
	s.replace(/^NAMES=\(/m, `NAMES=(${name} `).replace(/^CMDS=\(\n/m, `CMDS=(\n\t"${cmd}"\n`);
const edit = (dir, rel, fn) => write(dir, rel, fn(readFileSync(join(dir, rel), 'utf8')));

/** A repo with the gate set installed and committed, then `scripts` merged into package.json. */
function installed(scripts = {}, files = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-verify-'));
	made.push(dir);
	write(dir, 'package.json', JSON.stringify({ name: 'fx', version: '1.0.0', scripts: { test: 'echo ok' } }, null, 2));
	git(dir, 'init', '-q', '-b', 'main');
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	commit(dir, 'init');
	init(dir);
	commit(dir, 'gates');
	const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
	write(dir, 'package.json', JSON.stringify({ ...pkg, scripts: { ...pkg.scripts, ...scripts } }, null, 2));
	for (const [rel, body] of Object.entries(files)) write(dir, rel, body);
	return dir;
}

const RED_SCRIPT = /ci-skips: a verifier exists that no gate runs\.\n\s*\n {2}package\.json script: ([\w:-]+)\n/;
const RED_FILE = /ci-skips: a check script exists that no gate row runs\.\n\s*\n {2}scripts\/([\w.-]+)\n/;
const VERIFY = 'bun run scripts/verify-benchmarks.ts';

test('verify-benchmarks in package.json, run by no gate: red, and the message names it', () => {
	const dir = installed({ 'verify-benchmarks': VERIFY }, { 'scripts/verify-benchmarks.ts': 'export {};\n' });
	const red = ciSkips(dir);
	assert.equal(red.code, 1, red.out);
	assert.match(red.out, RED_SCRIPT);
	assert.equal(red.out.match(RED_SCRIPT)[1], 'verify-benchmarks');
	// The file is unrun too (the third rule), but the second rule stops first: one fix at a time.
});

test('verify-benchmarks in package.json, run by a gate row: green', () => {
	const dir = installed({ 'verify-benchmarks': VERIFY }, { 'scripts/verify-benchmarks.ts': 'export {};\n' });
	edit(dir, GATES, addGate('verify-benchmarks', 'bun run verify-benchmarks'));
	const green = ciSkips(dir);
	assert.equal(green.code, 0, green.out);
	assert.match(green.out, /every scripts\/check-\* and scripts\/verify-\* reached by a gate row/);
});

test('verify-benchmarks listed in NOT_A_VERIFIER: green', () => {
	const dir = installed({ 'verify-benchmarks': VERIFY });
	assert.equal(ciSkips(dir).code, 1);
	edit(dir, CI_SKIPS, (s) => {
		assert.match(s, /const NOT_A_VERIFIER = \{\};/);
		return s.replace(
			'const NOT_A_VERIFIER = {};',
			"const NOT_A_VERIFIER = { 'verify-benchmarks': 'a one-off a human runs before a release' };",
		);
	});
	const green = ciSkips(dir);
	assert.equal(green.code, 0, green.out);
});

test('verify:types, run by no gate: red; run by a gate row: green', () => {
	const dir = installed({ 'verify:types': 'tsc --noEmit' });
	const red = ciSkips(dir);
	assert.equal(red.code, 1, red.out);
	assert.equal(red.out.match(RED_SCRIPT)?.[1], 'verify:types', red.out);
	edit(dir, GATES, addGate('verify-types', 'bun run verify:types'));
	const green = ciSkips(dir);
	assert.equal(green.code, 0, green.out);
});

test('scripts/verify-lock.ts, called by no script: red; gated, green; listed in NOT_A_GATE_SCRIPT, green', () => {
	const dir = installed({}, { 'scripts/verify-lock.ts': 'export {};\n' });
	const red = ciSkips(dir);
	assert.equal(red.code, 1, red.out);
	assert.equal(red.out.match(RED_FILE)?.[1], 'verify-lock.ts', red.out);

	const listed = installed({}, { 'scripts/verify-lock.ts': 'export {};\n' });
	edit(listed, CI_SKIPS, (s) =>
		s.replace("const NOT_A_GATE_SCRIPT = {\n", "const NOT_A_GATE_SCRIPT = {\n\t'verify-lock.ts': 'run by hand',\n"),
	);
	assert.equal(ciSkips(listed).code, 0);

	edit(dir, GATES, addGate('verify-lock', 'bun run scripts/verify-lock.ts'));
	const green = ciSkips(dir);
	assert.equal(green.code, 0, green.out);
});

test('a bare `verify` script is not counted: it has no namespace, like a bare `lint` or `check`', () => {
	const dir = installed({ verify: 'echo ok', lint: 'echo ok', check: 'echo ok' });
	const green = ciSkips(dir);
	assert.equal(green.code, 0, green.out);
});

test('verifyAll (no separator) is not a verifier, as a script or as a file', () => {
	const dir = installed({ verifyAll: 'echo ok', verifier: 'echo ok' }, { 'scripts/verifyAll.ts': 'export {};\n' });
	const green = ciSkips(dir);
	assert.equal(green.code, 0, green.out);
});

test('a verify:*:fix script rewrites files and is not counted, like check:*:fix', () => {
	const dir = installed({ 'verify:fix': 'echo ok' });
	const green = ciSkips(dir);
	assert.equal(green.code, 0, green.out);
	assert.match(green.out, /not counted as verifiers \(they rewrite files\): verify:fix\./);
});
