// Three small gate fixes, each with a test that is red without the fix:
// plant the defect, demand the gate's OWN message, remove it, demand green.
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
const init = (cwd, ...args) => execFileSync(process.execPath, [CLI, 'init', ...args], { cwd, encoding: 'utf8' });
const node = (cwd, script, ...args) => {
	const r = spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8' });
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

function fixture(devDependencies = {}, scripts = { test: 'echo ok' }) {
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-gatefix-'));
	made.push(dir);
	write(dir, 'package.json', JSON.stringify({ name: 'fx', version: '1.0.0', scripts, devDependencies }, null, 2));
	git(dir, 'init', '-q', '-b', 'main');
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	commit(dir, 'init');
	return dir;
}

// --- baseline-commits ---

test('baseline-commits: a null commit beside a non-zero number is red whatever the number is called', () => {
	const dir = fixture();
	init(dir, '--with-drift');
	commit(dir, 'install');
	const path = join(dir, 'scripts/breakpoint-baseline.json');
	const original = readFileSync(path, 'utf8');
	const set = (patch) => writeFileSync(path, `${JSON.stringify({ ...JSON.parse(original), ...patch }, null, '\t')}\n`);

	set({ total: 37 });
	let r = node(dir, 'scripts/check-baseline-commits.mjs');
	assert.equal(r.code, 1, r.out);
	assert.match(r.out, /baselineCommit = null — but numbers or entries ARE recorded beside it\./);
	// The metadata keys the rule sets aside stay green, and so does the shipped file.
	set({ schemaVersion: 2, version: 3, minBody: 300, note: 'free text' });
	r = node(dir, 'scripts/check-baseline-commits.mjs');
	assert.equal(r.code, 0, r.out);
	assert.match(r.out, /^SKIP: /m);
	writeFileSync(path, original);
	assert.equal(node(dir, 'scripts/check-baseline-commits.mjs').code, 0);
});

// --- the gates.sh helpers ---

const GATES = 'scripts/gates.sh';
const addGate = (name, cmd) => (s) =>
	s.replace(/^NAMES=\(/m, `NAMES=(${name} `).replace(/^CMDS=\(\n/m, `CMDS=(\n\t"${cmd}"\n`);
const ciSkips = (dir) => node(dir, 'scripts/check-ci-skips.mjs');

function withGate(scripts, cmd) {
	const dir = fixture({}, { test: 'echo ok', ...scripts });
	// Not named check-*: only the resolution under test decides whether it is seen.
	write(dir, 'scripts/browser-probe.mjs', "import { chromium } from '@playwright/test';\nvoid chromium;\n");
	init(dir);
	commit(dir, 'gates');
	write(dir, GATES, addGate('browser', cmd)(readFileSync(join(dir, GATES), 'utf8')));
	return dir;
}

test('ci-skips: `run` is required where the manager has a built-in, and flags before the script are skipped', () => {
	const probe = 'node scripts/browser-probe.mjs';
	// Resolves: the manager really runs the package.json script.
	for (const [name, cmd] of [
		['bun', 'bun run probe'],
		['bun', 'bun run --silent probe'],
		['npm', 'npm run -s probe'],
		['npm', 'npm run-script probe'],
		['pnpm', 'pnpm probe'],
		['yarn', 'yarn probe'],
	]) {
		const red = ciSkips(withGate({ probe }, cmd));
		assert.equal(red.code, 1, `${cmd}: ${red.out}`);
		assert.match(red.out, /a gate that launches a browser is NOT in CI_SKIP_NAMES/, name);
	}
	// Does not resolve: bun's own built-ins and bare npm words.
	for (const [scripts, cmd] of [
		[{ lint: probe }, 'bun lint'],
		[{ dedupe: probe }, 'bun dedupe'],
		[{ probe }, 'bun probe'],
		[{ probe }, 'npm probe'],
		[{ install: probe }, 'pnpm install'],
	]) {
		const green = ciSkips(withGate({ ...scripts }, cmd));
		assert.equal(green.code, 0, `${cmd}: ${green.out}`);
	}
});

// --- temp-dirs ---

test('temp-dirs: a non-spec helper under a top-level e2e/ is scanned; one elsewhere outside the test tree is not', () => {
	const dir = fixture({ '@playwright/test': '^1.40.0' });
	init(dir);
	const leak = "import { mkdtempSync } from 'node:fs';\nimport { tmpdir } from 'node:os';\nimport { join } from 'node:path';\nexport const d = mkdtempSync(join(tmpdir(), 'x-'));\n";
	write(dir, 'e2e/helpers/workspace.ts', leak);
	commit(dir, 'install + e2e helper');
	const red = node(dir, 'scripts/check-temp-dirs.mjs');
	assert.equal(red.code, 1, red.out);
	assert.match(red.out, /direct temp-directory call\(s\) in 1 file\(s\)\./);
	assert.match(red.out, /e2e\/helpers\/workspace\.ts/);
	write(dir, 'e2e/helpers/workspace.ts', "export const d = 'no temp dir here';\n");
	write(dir, 'src/e2e/cache.ts', leak); // not top-level e2e/, not a test file: out of scope
	commit(dir, 'fixed');
	const green = node(dir, 'scripts/check-temp-dirs.mjs');
	assert.equal(green.code, 0, green.out);
});
