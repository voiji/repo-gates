// red-arms reads the host's REAL spec set (Playwright testDir / testMatch), from the
// one derivation the installer shares (payload/scripts/lib/spec-set.mjs). One test per
// config form: a scratch git host gets the gate and its lib copied in, one spec is
// claimed by a registry entry, and the gate must name exactly the OTHER specs of that
// form as uncovered (never a decoy the config does not match, never nothing).
import './lib/home.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLI = join(ROOT, 'bin', 'repo-gates.js');
const PAYLOAD = join(ROOT, 'payload');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const write = (cwd, rel, body) => {
	mkdirSync(dirname(join(cwd, rel)), { recursive: true });
	writeFileSync(join(cwd, rel), body);
};
const made = [];
after(() => {
	for (const d of made) rmSync(d, { recursive: true, force: true });
});

const assertion = (n) => `expect(await page.title()).toBe('${n}');`;
const specBody = (n) => `test('${n}', async ({ page }) => {\n\t${assertion(n)}\n});\n`;
const entry = (id, spec) => ({
	id,
	spec,
	assertion: assertion(id),
	mutation: { broke: 'title made to return nothing', restore: 'byte copy restored with cp' },
	expected_failure_text: 'title was empty',
	red: { output: 'Error: title was empty', value: null },
	green: { output: '1 passed', value: null },
	threshold: null,
	threshold_note: 'pass/fail oracle',
	aiming_guards: ['the page is loaded before the title is read'],
	covers: { observed: ['title'], asserted_by_construction: [], not_falsified: [] },
	source: { kind: 'run', ref: 'NOTES.md' },
});

/**
 * A scratch host holding the gate and its lib, the given files, and (when `claim` is given)
 * one registry entry for that spec. Everything is committed: the gate reads the index.
 */
function host({ files, claim, config }) {
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-redspec-'));
	made.push(dir);
	write(dir, 'package.json', JSON.stringify({ name: 'fx', version: '1.0.0', devDependencies: { '@playwright/test': '^1.40.0' } }));
	write(dir, 'NOTES.md', 'where the arms are written up\n');
	mkdirSync(join(dir, 'scripts'), { recursive: true });
	cpSync(join(PAYLOAD, 'scripts', 'check-red-arms.mjs'), join(dir, 'scripts', 'check-red-arms.mjs'));
	cpSync(join(PAYLOAD, 'scripts', 'red-arm-allowlist.json'), join(dir, 'scripts', 'red-arm-allowlist.json'));
	cpSync(join(PAYLOAD, 'scripts', 'lib'), join(dir, 'scripts', 'lib'), { recursive: true });
	if (config !== undefined) write(dir, 'playwright.config.ts', config);
	for (const f of files) write(dir, f, specBody(f.replace(/\W+/g, '_')));
	if (claim) {
		const id = 'claimed';
		write(dir, `docs/oracles/${id}.json`, JSON.stringify(entry(id, claim), null, '\t'));
		write(dir, claim, specBody(id));
	}
	git(dir, 'init', '-q', '-b', 'main');
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'host');
	return dir;
}

const GATE = 'scripts/check-red-arms.mjs';
const run = (cwd, env = {}) => {
	const e = { ...process.env, ...env };
	if (!('RED_ARMS_SPECS' in env)) delete e.RED_ARMS_SPECS;
	const r = spawnSync(process.execPath, [GATE], { cwd, encoding: 'utf8', env: e });
	return { code: r.status, out: `${r.stdout}${r.stderr}` };
};
/** The spec paths the gate lists as having no record, in order. */
const listedUncovered = (out) => {
	const at = out.indexOf('have neither a registry entry nor an allowlist line:');
	if (at < 0) return [];
	return out
		.slice(at)
		.split('\n')
		.slice(1)
		.map((l) => /^ {4}(\S+)$/.exec(l)?.[1])
		.filter(Boolean);
};

/** One config form: the claimed spec, the specs the form must find, decoys it must not. */
function row(name, { config, claim, find, decoys, over = {} }) {
	test(name, () => {
		const dir = host({ config, claim, files: [...find, ...decoys] });
		const r = run(dir, over);
		assert.equal(r.code, 1, r.out);
		assert.deepEqual(listedUncovered(r.out), [...find].sort(), r.out);
		assert.doesNotMatch(r.out, /^SKIP:/m);
	});
}

row('no config: tests/e2e/*.spec.ts stays the spec set, a helper and a pwtest file elsewhere are not specs', {
	config: undefined,
	claim: 'tests/e2e/a.spec.ts',
	find: ['tests/e2e/b.spec.ts'],
	decoys: ['tests/e2e/helper.ts', 'playwright/tests/c.pwtest.ts'],
});

row('a config naming neither testDir nor testMatch: still tests/e2e', {
	config: "import { defineConfig } from '@playwright/test';\nexport default defineConfig({ use: { baseURL: 'http://localhost' } });\n",
	claim: 'tests/e2e/a.spec.ts',
	find: ['tests/e2e/b.spec.ts'],
	decoys: ['playwright/tests/c.pwtest.ts'],
});

row('testDir ./playwright/tests with testMatch **/*.pwtest.ts: the pwtest files are the specs, tests/e2e is not', {
	config: "export default { testDir: './playwright/tests', testMatch: '**/*.pwtest.ts' };\n",
	claim: 'playwright/tests/a.pwtest.ts',
	find: ['playwright/tests/b.pwtest.ts', 'playwright/tests/sub/c.pwtest.ts'],
	decoys: ['playwright/tests/helper.ts', 'playwright/tests/d.spec.ts', 'tests/e2e/e.spec.ts'],
});

row('testMatch as a regex literal', {
	config: 'export default { testDir: "e2e", testMatch: /.*\\.pwtest\\.ts$/ };\n',
	claim: 'e2e/a.pwtest.ts',
	find: ['e2e/b.pwtest.ts'],
	decoys: ['e2e/b.spec.ts', 'e2e/helper.ts'],
});

row('testMatch as an array of a glob and a regex', {
	config: "export default { testDir: './pw', testMatch: ['**/*.pwtest.ts', /\\.flow\\.ts$/] };\n",
	claim: 'pw/a.pwtest.ts',
	find: ['pw/b.flow.ts', 'pw/sub/c.pwtest.ts'],
	decoys: ['pw/helper.ts', 'pw/d.spec.ts'],
});

row('testDir per project in `projects`: every project dir is scanned', {
	config:
		"export default {\n\tprojects: [\n\t\t{ name: 'desktop', testDir: './desktop', testMatch: '*.pw.ts' },\n\t\t{ name: 'mobile', testDir: './mobile', testMatch: '*.pw.ts' },\n\t],\n};\n",
	claim: 'desktop/a.pw.ts',
	find: ['mobile/b.pw.ts'],
	decoys: ['mobile/helper.ts', 'tests/e2e/c.spec.ts'],
});

row('testDir without testMatch: Playwright default pattern, .spec and .test files in that dir', {
	config: "export default { testDir: './suite' };\n",
	claim: 'suite/a.spec.ts',
	find: ['suite/b.test.ts', 'suite/c.spec.ts'],
	decoys: ['suite/helper.ts', 'tests/e2e/d.spec.ts'],
});

row('testMatch inside a comment or a string elsewhere is not a key', {
	config:
		"// testDir: './old'\n/* testMatch: 'old.ts' */\nexport default { testDir: './new', note: 'testDir: ./nope', testMatch: '**/*.new.ts' };\n",
	claim: 'new/a.new.ts',
	find: ['new/b.new.ts'],
	decoys: ['old/c.old.ts', 'nope/d.new.ts'],
});

row('RED_ARMS_SPECS names the spec set and the config is not read at all', {
	config: "export default { testDir: './playwright/tests', testMatch: '**/*.pwtest.ts' };\n",
	claim: 'ui/a.flow.ts',
	find: ['ui/b.flow.ts'],
	decoys: ['playwright/tests/c.pwtest.ts', 'ui/helper.ts'],
	over: { RED_ARMS_SPECS: 'ui/**/*.flow.ts' },
});

for (const [form, config] of [
	['a variable', "const DIR = './playwright/tests';\nexport default { testDir: DIR, testMatch: '**/*.pwtest.ts' };\n"],
	['a function call', "import { join } from 'node:path';\nexport default { testDir: join(__dirname, 'playwright'), testMatch: '**/*.pwtest.ts' };\n"],
	['shorthand for a variable', "const testMatch = '**/*.pwtest.ts';\nexport default { testDir: './playwright/tests', testMatch };\n"],
	['new RegExp', "export default { testDir: './playwright/tests', testMatch: new RegExp('pwtest') };\n"],
	['a template with ${}', 'export default { testDir: `./${process.env.D}`, testMatch: "**/*.pwtest.ts" };\n'],
]) {
	test(`a testDir/testMatch written as ${form} fails closed, names the override, and does not fall back to tests/e2e`, () => {
		for (const claim of ['tests/e2e/a.spec.ts', undefined]) {
			// With a claim the gate would otherwise run; without one it would otherwise SKIP.
			const dir = host({ config, claim, files: ['tests/e2e/b.spec.ts', 'playwright/tests/c.pwtest.ts'] });
			const r = run(dir);
			assert.equal(r.code, 1, r.out);
			assert.match(r.out, /refusing to guess/);
			assert.match(r.out, /playwright\.config\.ts: /);
			assert.match(r.out, /RED_ARMS_SPECS=/);
			assert.match(r.out, /check-red-arms FAILED\./);
			assert.doesNotMatch(r.out, /^SKIP:/m);
		}
		// The way out works: the override replaces the unreadable config.
		const dir = host({ config, claim: 'playwright/tests/a.pwtest.ts', files: ['playwright/tests/b.pwtest.ts'] });
		const r = run(dir, { RED_ARMS_SPECS: 'playwright/tests/**/*.pwtest.ts' });
		assert.equal(r.code, 1, r.out);
		assert.deepEqual(listedUncovered(r.out), ['playwright/tests/b.pwtest.ts']);
	});
}

test('a config that spreads another config and names neither key fails closed', () => {
	const dir = host({
		config: "import base from './base.config';\nexport default { ...base, use: { baseURL: 'http://x' } };\n",
		claim: 'tests/e2e/a.spec.ts',
		files: ['tests/e2e/b.spec.ts'],
	});
	const r = run(dir);
	assert.equal(r.code, 1, r.out);
	assert.match(r.out, /spreads or merges another config/);
});

test('a real-host shape: no oracle claims a red arm is SKIP only when the config really has no specs; with pwtest specs and an entry it is a verdict', () => {
	const config = "export default { testDir: './playwright/tests', testMatch: '**/*.pwtest.ts' };\n";
	// Specs exist and nothing claims them, no allowlist, no entry: SKIP, but it COUNTS the real specs.
	const bare = host({ config, files: ['playwright/tests/a.pwtest.ts', 'playwright/tests/b.pwtest.ts'] });
	const skip = run(bare);
	assert.equal(skip.code, 0, skip.out);
	assert.match(skip.out, /red-arms: 2 tracked e2e spec\(s\)/);
	assert.match(skip.out, /^SKIP: no oracle claims a red arm/m);
	// One entry, every spec covered: green, over the right denominator.
	const full = host({ config, claim: 'playwright/tests/a.pwtest.ts', files: [] });
	const green = run(full);
	assert.equal(green.code, 0, green.out);
	assert.match(green.out, /ok {2}1 red-arm entr\(y\/ies\) over 1 of 1 tracked e2e spec\(s\)/);
});

test('the installer reads the same spec directory from the same config: its browser-reach row names the directory the gate scans', async () => {
	const forms = [
		["export default { testDir: './playwright/tests', testMatch: '**/*.pwtest.ts' };\n", 'playwright/tests'],
		['export default { testDir: "e2e", testMatch: /\\.pwtest\\.ts$/ };\n', 'e2e'],
		["export default { projects: [{ name: 'a', testDir: './desktop' }, { name: 'b', testDir: './mobile' }] };\n", 'desktop'],
	];
	for (const [config, firstDir] of forms) {
		const dir = mkdtempSync(join(tmpdir(), 'repo-gates-redspec-reach-'));
		made.push(dir);
		write(dir, 'package.json', JSON.stringify({ name: 'fx', version: '1.0.0', scripts: { test: 'echo ok' }, devDependencies: { '@playwright/test': '^1.40.0' } }));
		write(dir, 'playwright.config.ts', config);
		write(dir, 'NOTES.md', 'x\n');
		git(dir, 'init', '-q', '-b', 'main');
		git(dir, 'config', 'user.email', 'test');
		git(dir, 'config', 'user.name', 't');
		git(dir, 'add', '-A');
		git(dir, 'commit', '-qm', 'init');
		execFileSync(process.execPath, [CLI, 'init', '--with-lanes'], { cwd: dir, encoding: 'utf8' });
		// The dirs the installed freshness gate watches, from the file the installer wrote.
		const { WATCHED } = await import(`${join(dir, 'scripts/lib/browser-reach.mjs')}?${firstDir}`);
		const watchedDirs = WATCHED.map(([p]) => p).filter((p) => p.endsWith('/'));
		// The dirs the red-arms gate scans, from the same host: plant one spec per dir the config names.
		const { specSet } = await import(`${join(dir, 'scripts/lib/spec-set.mjs')}?${firstDir}`);
		const set = specSet(dir, {});
		assert.equal(set.source, 'config');
		for (const d of set.dirs) assert.ok(watchedDirs.includes(`${d}/`), `${d}/ is scanned by red-arms but not watched by the installer's reach rows: ${watchedDirs}`);
		assert.ok(set.dirs.includes(firstDir));
		// And that derivation really counts a spec in each dir it names.
		for (const d of set.dirs) assert.ok(set.isSpec(`${d}/x.pwtest.ts`) || set.isSpec(`${d}/x.spec.ts`), `${d}/ holds no spec by the gate's own derivation`);
	}
});
