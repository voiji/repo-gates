// e2e-integrity.sh, by inversion in a scratch repo, against REAL Playwright.
//
// The gate takes the spec set from `playwright test --list --reporter=json`, so a
// canned listing would test a report no Playwright wrote. Each scratch host links
// this checkout's Playwright 1.63.0 into its node_modules, and `npx` is a launcher
// on PATH that runs that Playwright's own cli.js (never the network). No browser
// starts: --list loads the specs and stops.
//
// The silent shapes each have two arms: every spec listed is OK with the right
// count, and a planted spec with no test() left in it is BROKEN naming its path.
// The planted arm passed silently on main (its glob was tests/e2e/*.spec.ts), and
// the text reader of rounds 1 to 3, which read the configuration as text, failed
// closed or read these shapes wrong.
import './lib/home.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASH = existsSync('/bin/bash') ? '/bin/bash' : 'bash';
const SCRIPT = join(ROOT, 'payload/scripts/e2e-integrity.sh');
const PW_HOME = join(ROOT, 'node_modules');
const HAS_PW = existsSync(join(PW_HOME, 'playwright-core/package.json')) && existsSync(join(PW_HOME, '@playwright/test/package.json'));
const NO_PW = !HAS_PW && "needs this checkout's @playwright/test (npm ci)";

/** A spec Playwright lists: one test. */
const SPEC = "import { test } from '@playwright/test';\ntest('t', () => {});\n";
/** A spec Playwright loads and does not list: no test() left in it. */
const EMPTY = 'export {};\n';

const made = [];
after(() => {
	for (const d of made) rmSync(d, { recursive: true, force: true });
});

/**
 * A scratch host: `files` maps repo-relative paths to contents, with the script
 * and its lib where the installer puts them, and Playwright linked into the
 * node_modules of `link` (true: the repo root; a string: that subdirectory;
 * false: nowhere). `npx` is a stub on PATH that does what npx does for an
 * installed package, and nothing more: it runs the nearest
 * node_modules/.bin/playwright from its working directory upward, and fails where
 * a real npx would fetch some other Playwright from the registry. Nothing is
 * committed: the gate reads the working tree.
 */
function scratch(files, { link = true } = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-e2efix-'));
	made.push(dir);
	execFileSync('git', ['init', '-q'], { cwd: dir });
	for (const [f, body] of Object.entries(files)) {
		mkdirSync(dirname(join(dir, f)), { recursive: true });
		writeFileSync(join(dir, f), body);
	}
	mkdirSync(join(dir, 'scripts'), { recursive: true });
	copyFileSync(SCRIPT, join(dir, 'scripts/e2e-integrity.sh'));
	cpSync(join(ROOT, 'payload/scripts/lib'), join(dir, 'scripts/lib'), { recursive: true });
	mkdirSync(join(dir, '.bin'));
	if (link) {
		const modules = join(dir, link === true ? '' : link, 'node_modules');
		mkdirSync(join(modules, '@playwright'), { recursive: true });
		mkdirSync(join(modules, '.bin'));
		for (const p of ['playwright', 'playwright-core', '@playwright/test']) symlinkSync(join(PW_HOME, p), join(modules, p));
		symlinkSync('../@playwright/test/cli.js', join(modules, '.bin/playwright'));
	}
	writeFileSync(
		join(dir, '.bin/npx'),
		[
			'#!/bin/sh',
			'[ "$1" = playwright ] || exit 127',
			'shift',
			'd="$PWD"',
			'while :; do',
			'\tif [ -x "$d/node_modules/.bin/playwright" ]; then exec "$d/node_modules/.bin/playwright" "$@"; fi',
			'\t[ "$d" = / ] && break',
			'\td="$(dirname "$d")"',
			'done',
			'echo "npx: no playwright installed from $PWD upward; a real npx would fetch another version" >&2',
			'exit 1',
			'',
		].join('\n'),
	);
	chmodSync(join(dir, '.bin/npx'), 0o755);
	return dir;
}
const run = (dir, env = {}) => {
	const e = { ...process.env, PATH: `${join(dir, '.bin')}:${process.env.PATH}`, ...env };
	for (const k of Object.keys(e)) if (/^(E2E_|PLAYWRIGHT_|PW_|CI$)/.test(k) && !(k in env)) delete e[k];
	const r = spawnSync(BASH, ['scripts/e2e-integrity.sh'], { cwd: dir, encoding: 'utf8', env: e });
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
};
const config = (body) => `import { defineConfig } from '@playwright/test';\n${body}\n`;
const ok = (r, n) => {
	assert.equal(r.status, 0, r.out);
	assert.match(r.out, new RegExp(`e2e discovery OK: ${n} spec files, all listed`));
};
const missing = (r, ...paths) => {
	assert.equal(r.status, 1, r.out);
	assert.match(r.out, new RegExp(`these spec files exist but Playwright does not list them:\\n${paths.map((p) => ` {2}${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\n`).join('')}\\n`));
};

// THE AUDITOR'S SILENT SHAPES: a JavaScript config can build its projects in ways
// no text reader keeps up with. Playwright resolves them, so the gate does not care.
const SHAPES = {
	'a config wrapped in withBase({...})': {
		'playwright.config.ts': config("const withBase = (c) => ({ retries: 0, ...c });\nexport default defineConfig(withBase({ testDir: './e2e', testMatch: '**/*.e2e.ts' }));"),
		dir: 'e2e',
		ext: '.e2e.ts',
	},
	'export default of an identifier': {
		'playwright.config.ts': config("const shared = defineConfig({ testDir: './e2e', testMatch: '**/*.e2e.ts' });\nexport default shared;"),
		dir: 'e2e',
		ext: '.e2e.ts',
	},
	'defineConfig(shared)': {
		'playwright.config.ts': config("const shared = { testDir: './e2e', testMatch: /.*\\.e2e\\.ts$/ };\nexport default defineConfig(shared);"),
		dir: 'e2e',
		ext: '.e2e.ts',
	},
	'a regex testMatch with a flag': {
		'playwright.config.ts': config("export default defineConfig({ testDir: './e2e', testMatch: /\\.E2E\\.ts$/i });"),
		dir: 'e2e',
		ext: '.e2e.ts',
	},
	'a glob matched case-insensitively, as Playwright passes nocase': {
		'playwright.config.ts': config("export default defineConfig({ testDir: './tests/e2e', testMatch: '**/*.spec.ts' });"),
		dir: 'tests/e2e',
		ext: '.SPEC.ts',
	},
};
for (const [name, shape] of Object.entries(SHAPES)) {
	test(`silent shape, ${name}: all listed is OK; a spec with no test is named`, { skip: NO_PW }, () => {
		const dir = scratch({
			'playwright.config.ts': shape['playwright.config.ts'],
			[`${shape.dir}/a${shape.ext}`]: SPEC,
			[`${shape.dir}/sub/b${shape.ext}`]: SPEC,
		});
		ok(run(dir), 2);
		writeFileSync(join(dir, `${shape.dir}/sub/c${shape.ext}`), EMPTY);
		missing(run(dir), `${shape.dir}/sub/c${shape.ext}`);
	});
}

test('silent shape, a symlinked testDir: it is walked; a symlink inside it is not, as Playwright skips it', { skip: NO_PW }, () => {
	const dir = scratch({
		'playwright.config.ts': config("export default defineConfig({ testDir: './tests/e2e' });"),
		'real/a.spec.ts': SPEC,
		'elsewhere/b.spec.ts': SPEC,
		'outside.spec.ts': SPEC,
	});
	mkdirSync(join(dir, 'tests'));
	symlinkSync('../real', join(dir, 'tests/e2e'));
	symlinkSync('../elsewhere', join(dir, 'real/linked'));
	symlinkSync('../outside.spec.ts', join(dir, 'real/linked.spec.ts'));
	ok(run(dir), 1);
	writeFileSync(join(dir, 'real/c.spec.ts'), EMPTY);
	missing(run(dir), 'tests/e2e/c.spec.ts');
});

test('a host whose specs are pwtest files: the pwtest files are the set, tests/e2e is not, a nested drop is named by path', { skip: NO_PW }, () => {
	const dir = scratch({
		'playwright.config.ts': config("export default defineConfig({ testDir: 'playwright/tests', testMatch: '**/*.pwtest.ts' });"),
		'playwright/tests/a.pwtest.ts': SPEC,
		'playwright/tests/sub/a.pwtest.ts': SPEC,
		'tests/e2e/decoy.spec.ts': EMPTY,
	});
	ok(run(dir), 2);
	// Same name, two directories: the top one still lists, the nested one is named.
	writeFileSync(join(dir, 'playwright/tests/sub/a.pwtest.ts'), EMPTY);
	missing(run(dir), 'playwright/tests/sub/a.pwtest.ts');
});

test('projects: a setup project and a project with its own testDir each add their files; the union is the set', { skip: NO_PW }, () => {
	const cfg = config(
		[
			'export default defineConfig({',
			"\ttestDir: './tests/e2e',",
			'\tprojects: [',
			"\t\t{ name: 'setup', testMatch: /.*\\.setup\\.ts/ },",
			"\t\t{ name: 'ui', dependencies: ['setup'] },",
			"\t\t{ name: 'api', testDir: './tests/api', testMatch: '**/*.api.ts' },",
			'\t],',
			'});',
		].join('\n'),
	);
	const dir = scratch({ 'playwright.config.ts': cfg, 'tests/e2e/auth.setup.ts': SPEC, 'tests/e2e/a.spec.ts': SPEC, 'tests/api/x.api.ts': SPEC });
	ok(run(dir), 3);
	writeFileSync(join(dir, 'tests/api/y.api.ts'), EMPTY);
	missing(run(dir), 'tests/api/y.api.ts');
});

test('a module-level throw is BROKEN with the file and line Playwright reports', { skip: NO_PW }, () => {
	const dir = scratch({
		'playwright.config.ts': config("export default defineConfig({ testDir: './tests/e2e' });"),
		'tests/e2e/a.spec.ts': SPEC,
		'tests/e2e/b.test.ts': "describe('vitest', () => {});\n",
	});
	const r = run(dir);
	assert.equal(r.status, 1, r.out);
	assert.match(r.out, /Playwright reported errors while it loaded the specs/);
	assert.match(r.out, / {2}tests\/e2e\/b\.test\.ts:1: ReferenceError: describe is not defined\n/);
});

test('testIgnore: a path-carrying pattern, a ** directory and a project-level one skip exactly what Playwright skips', { skip: NO_PW }, () => {
	const cfg = config(
		[
			'export default defineConfig({',
			"\ttestDir: './tests/e2e',",
			"\ttestIgnore: ['flows/x.spec.ts', '**/legacy/**'],",
			// A project's own testIgnore replaces the top-level one, so b repeats it.
			"\tprojects: [{ name: 'a' }, { name: 'b', testIgnore: ['flows/x.spec.ts', '**/legacy/**', '**/b-only.spec.ts'] }],",
			'});',
		].join('\n'),
	);
	const dir = scratch({
		'playwright.config.ts': cfg,
		'tests/e2e/a.spec.ts': SPEC,
		'tests/e2e/x.spec.ts': SPEC,
		'tests/e2e/flows/x.spec.ts': EMPTY,
		'tests/e2e/legacy/old.spec.ts': EMPTY,
		// Ignored by project b only: project a still runs it, so it is expected.
		'tests/e2e/b-only.spec.ts': SPEC,
	});
	ok(run(dir), 3);
	writeFileSync(join(dir, 'tests/e2e/b-only.spec.ts'), EMPTY);
	missing(run(dir), 'tests/e2e/b-only.spec.ts');
});

test('a non-code file that a broad testMatch names is not a spec', { skip: NO_PW }, () => {
	const dir = scratch({
		'playwright.config.ts': config("export default defineConfig({ testDir: './tests/e2e', testMatch: '**/*' });"),
		'tests/e2e/a.spec.ts': SPEC,
		'tests/e2e/README.md': '# notes\n',
		'tests/e2e/shot.png': 'png',
	});
	ok(run(dir), 1);
});

test('no spec files is nothing to check, Playwright\'s "No tests found" included', { skip: NO_PW }, () => {
	const dir = scratch({ 'playwright.config.ts': config("export default defineConfig({ testDir: './tests/e2e' });") });
	const r = run(dir);
	assert.equal(r.status, 0, r.out);
	assert.match(r.out, /no spec files in the spec set \[the projects of playwright\.config\.ts, Playwright 1\.63\.0\] — nothing to check/);
});

// NO CONFIG, NOTHING TO CHECK (owner ruling). Playwright with no config takes the
// repo root and loads every *.test.ts, so in a host the installer set up it loads
// the vitest drift guard and crashes: an e2e suite the host does not have, read as
// broken. The gate passes instead, and never starts Playwright.
test('a host the installer set up with no Playwright config passes without running Playwright; a named missing config is still BROKEN', { skip: NO_PW }, () => {
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-e2efix-'));
	made.push(dir);
	const devDependencies = { '@playwright/test': '1.63.0', vitest: '5.0.0', typescript: '5.9.3' };
	writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'fx', version: '1.0.0', scripts: { test: 'echo ok' }, devDependencies }));
	writeFileSync(join(dir, '.gitignore'), 'node_modules\n');
	const env = { ...process.env, GIT_DIR: undefined, GIT_WORK_TREE: undefined };
	const git = (...args) => execFileSync('git', args, { cwd: dir, env });
	git('init', '-q', '-b', 'main');
	git('config', 'user.email', 'test');
	git('config', 'user.name', 't');
	git('add', '-A');
	git('commit', '-qm', 'init');
	execFileSync(process.execPath, [join(ROOT, 'bin/repo-gates.js'), 'init', '--with-lanes', '--with-drift'], { cwd: dir, env, stdio: 'ignore' });
	assert.ok(existsSync(join(dir, 'tests/drift-referents.test.ts')), 'the installer put its vitest file in the host');
	mkdirSync(join(dir, 'node_modules/@playwright'), { recursive: true });
	for (const p of ['playwright', 'playwright-core', '@playwright/test', 'vitest', 'typescript']) symlinkSync(join(PW_HOME, p), join(dir, 'node_modules', p));
	mkdirSync(join(dir, '.bin'));
	const called = join(dir, '.bin/called');
	writeFileSync(join(dir, '.bin/npx'), `#!/bin/sh\necho "$*" >> '${called}'\nshift\nexec node '${join(dir, 'node_modules/@playwright/test/cli.js')}' "$@"\n`);
	chmodSync(join(dir, '.bin/npx'), 0o755);
	const r = run(dir);
	assert.equal(r.status, 0, r.out);
	assert.match(r.out, /e2e-integrity: no Playwright config found \(playwright\.config\.\{ts,js,mts,mjs,cts,cjs\}\) — nothing to check\./);
	assert.ok(!existsSync(called), 'Playwright was not started');
	const named = run(dir, { E2E_CONFIG: 'playwright.config.ts' });
	assert.equal(named.status, 1, named.out);
	assert.match(named.out, /E2E_CONFIG=playwright\.config\.ts does not exist, and the gate refuses/);
});

test('E2E_SPEC_GLOB wins over the config, compares whole paths, and skips what the config ignores', { skip: NO_PW }, () => {
	const dir = scratch({
		'playwright.config.ts': config("export default defineConfig({ testDir: './tests', testIgnore: '**/slow.spec.ts' });"),
		'tests/e2e/a.spec.ts': SPEC,
		'tests/e2e/slow.spec.ts': SPEC,
		'tests/e2e/notes.md': '',
		'tests/other/b.spec.ts': EMPTY,
	});
	const env = { E2E_SPEC_GLOB: 'tests/e2e/*' };
	const r = run(dir, env);
	assert.equal(r.status, 0, r.out);
	assert.match(r.out, /e2e discovery OK: 1 spec files, all listed \[E2E_SPEC_GLOB=tests\/e2e\/\*, Playwright 1\.63\.0\]/);
	// The glob names a file no project's testDir reaches: it is expected, so it reds.
	writeFileSync(join(dir, 'stray.spec.ts'), SPEC);
	missing(run(dir, { E2E_SPEC_GLOB: 'tests/e2e/*.spec.ts stray.spec.ts' }), 'stray.spec.ts');
});

test('E2E_CONFIG: absolute is read; one that does not exist or is a directory is BROKEN by name', { skip: NO_PW }, () => {
	const dir = scratch({
		'pw/playwright.config.ts': config("export default defineConfig({ testDir: './specs' });"),
		'pw/specs/a.spec.ts': SPEC,
	});
	ok(run(dir, { E2E_CONFIG: join(dir, 'pw/playwright.config.ts') }), 1);
	const gone = run(dir, { E2E_CONFIG: 'nope.config.ts' });
	assert.equal(gone.status, 1, gone.out);
	assert.match(gone.out, /E2E_CONFIG=nope\.config\.ts does not exist, and the gate refuses\nto fall back to another config/);
	const folder = run(dir, { E2E_CONFIG: 'pw' });
	assert.equal(folder.status, 1, folder.out);
	assert.match(folder.out, /E2E_CONFIG=pw is a directory, not a Playwright config/);
});

// THE SIBLING LOOP holds the sibling configs to the specs the main config ignores.
const MAIN_IGNORES_B = config("export default defineConfig({ testDir: './tests/e2e', testIgnore: ['**/b.spec.ts'] });");
test('a sibling owning the ignored spec (and a setup file) is OK; one reaching a main spec, or none listing it, is BROKEN', { skip: NO_PW }, () => {
	const files = { 'playwright.config.ts': MAIN_IGNORES_B, 'tests/e2e/a.spec.ts': SPEC, 'tests/e2e/b.spec.ts': SPEC, 'tests/e2e/auth.setup.ts': SPEC };
	const dir = scratch(files);
	const sibling = (match) => writeFileSync(join(dir, 'playwright.slow.config.ts'), config(`export default defineConfig({ testDir: './tests/e2e', testMatch: ${match} });`));
	sibling("['**/b.spec.ts', '**/*.setup.ts']");
	ok(run(dir), 1);
	sibling("['**/a.spec.ts', '**/b.spec.ts']");
	const both = run(dir);
	assert.equal(both.status, 1, both.out);
	assert.match(
		both.out,
		/playwright\.slow\.config\.ts lists specs that playwright\.config\.ts does NOT\ntestIgnore, so they would run in BOTH the main sweep and this config:\n {2}tests\/e2e\/a\.spec\.ts\n/,
	);
	sibling("'**/*.setup.ts'");
	const none = run(dir);
	assert.equal(none.status, 1, none.out);
	assert.match(none.out, /discovered by no config at all:\n {2}tests\/e2e\/b\.spec\.ts\n/);
});

test('a sibling with a load error is BROKEN by name; a spread sibling and an absolute E2E_CONFIG sibling are read as Playwright reads them', { skip: NO_PW }, () => {
	const dir = scratch({
		'playwright.config.ts': MAIN_IGNORES_B,
		'tests/e2e/a.spec.ts': SPEC,
		'tests/e2e/b.spec.ts': SPEC,
		// A real host's shape: the sibling spreads the main config and clears its testIgnore.
		'playwright.engines.config.ts': config("import base from './playwright.config';\nexport default defineConfig({ ...base, testMatch: ['**/b.spec.ts'], testIgnore: [] });"),
	});
	ok(run(dir), 1);
	// Named as E2E_CONFIG by absolute path, the engines config is the main one, not its own sibling.
	const engines = run(dir, { E2E_CONFIG: join(dir, 'playwright.engines.config.ts') });
	ok(engines, 1);
	writeFileSync(join(dir, 'tests/e2e/b.spec.ts'), "throw new Error('engines boom');\n");
	const r = run(dir);
	assert.equal(r.status, 1, r.out);
	assert.match(r.out, /Playwright reported errors while it loaded playwright\.engines\.config\.ts/);
	assert.match(r.out, /tests\/e2e\/b\.spec\.ts:1: Error: engines boom/);
});

test('a sibling with its own testDir does not join the set the main listing is held to', { skip: NO_PW }, () => {
	const dir = scratch({
		'playwright.config.ts': config("export default defineConfig({ testDir: './tests/e2e' });"),
		'playwright.nightly.config.ts': config("export default defineConfig({ testDir: './tests/nightly', testMatch: '*.nightly.ts' });"),
		'tests/e2e/a.spec.ts': SPEC,
		'tests/nightly/n.nightly.ts': EMPTY,
	});
	ok(run(dir), 1);
});

// GITIGNORE: Playwright honours .gitignore only when the config sets no testDir
// (its respectGitIgnore default), and reads each rule with minimatch's
// matchBase, which a rule holding a slash (`gen/`) does not get: Playwright 1.63.0
// still lists the spec in a nested gen directory of the scratch host then. The JSON
// report cannot tell `testDir: '.'` from no testDir, so for a testDir that is the
// config's own directory a spec dropped only by .gitignore is ambiguous unless
// Playwright lists one: the gate fails closed and names E2E_SPEC_GLOB.
const AMBIGUOUS = /e2e discovery is BROKEN — these spec files are dropped only by \.gitignore[\s\S]*E2E_SPEC_GLOB/;
test(".gitignore with testDir '.': an emptied ignored spec is BROKEN as ambiguous; a listed one, or none, is OK", { skip: NO_PW }, () => {
	const dot = config("export default defineConfig({ testDir: '.' });");
	const files = { 'playwright.config.ts': dot, 'e2e/a.spec.ts': SPEC, '.gitignore': 'node_modules\nignored.spec.ts\n' };
	// Another real host's shape: testDir '.', nothing gitignored that looks like a spec.
	ok(run(scratch(files)), 1);
	// Playwright lists the gitignored spec, so this config does not honour .gitignore.
	ok(run(scratch({ ...files, 'e2e/ignored.spec.ts': SPEC })), 2);
	const emptied = run(scratch({ ...files, 'e2e/ignored.spec.ts': EMPTY }));
	assert.equal(emptied.status, 1, emptied.out);
	assert.match(emptied.out, AMBIGUOUS);
	assert.match(emptied.out, /\n {2}e2e\/ignored\.spec\.ts\n/);
});

test('.gitignore with no testDir: an ignored spec Playwright skips is ambiguous too; `gen/` ignores nothing nested; a subdirectory testDir expects it', { skip: NO_PW }, () => {
	const files = { 'tests/e2e/a.spec.ts': SPEC, 'tests/e2e/gen/g.spec.ts': SPEC, '.gitignore': 'node_modules\ngen\n' };
	const noTestDir = config('export default defineConfig({});');
	const rootDir = run(scratch({ ...files, 'playwright.config.ts': noTestDir }));
	assert.equal(rootDir.status, 1, rootDir.out);
	assert.match(rootDir.out, AMBIGUOUS);
	const slash = scratch({ ...files, 'tests/e2e/gen/g.spec.ts': EMPTY, '.gitignore': 'node_modules\ngen/\n', 'playwright.config.ts': noTestDir });
	missing(run(slash), 'tests/e2e/gen/g.spec.ts');
	const explicit = scratch({ ...files, 'tests/e2e/gen/g.spec.ts': EMPTY, 'playwright.config.ts': config("export default defineConfig({ testDir: './tests' });") });
	missing(run(explicit), 'tests/e2e/gen/g.spec.ts');
});

// FAIL CLOSED: the gate never guesses a set when the report or the matcher is missing.
test('no report, a report without the config fields, or no matcher to load: BROKEN with the version seen', () => {
	const fake = (report) => {
		const dir = scratch({ 'playwright.config.ts': '', 'e2e/a.spec.ts': SPEC }, { link: false });
		const body = report === null ? 'echo "Error: something else failed"' : `cat > "$PLAYWRIGHT_JSON_OUTPUT_FILE" <<'EOF'\n${JSON.stringify(report).replaceAll('@DIR@', dir)}\nEOF`;
		writeFileSync(join(dir, '.bin/npx'), `#!/bin/sh\n${body}\n`);
		chmodSync(join(dir, '.bin/npx'), 0o755);
		return run(dir);
	};
	const none = fake(null);
	assert.equal(none.status, 1, none.out);
	assert.match(none.out, /Playwright wrote no readable JSON report \(ENOENT\)[\s\S]*Error: something else failed/);
	const base = { rootDir: '@DIR@/e2e', configFile: '@DIR@/playwright.config.ts' };
	const thin = fake({ config: { ...base, version: '9.9.9', projects: [{ testDir: '@DIR@/e2e' }] }, suites: [], errors: [] });
	assert.equal(thin.status, 1, thin.out);
	assert.match(thin.out, /the JSON report of Playwright 9\.9\.9 lacks config\.projects\[0\]\.testMatch, config\.projects\[0\]\.testIgnore/);
	const project = { testDir: '@DIR@/e2e', testMatch: ['**/*.spec.ts'], testIgnore: [] };
	const unmatched = fake({ config: { ...base, version: '1.63.0', projects: [project] }, suites: [{ file: 'a.spec.ts' }], errors: [] });
	assert.equal(unmatched.status, 1, unmatched.out);
	assert.match(unmatched.out, /no playwright-core resolves from the config's directory, so Playwright 1\.63\.0's glob matcher cannot be loaded; searched: [^\n]*\/node_modules, /);
});

/** A host with Playwright linked whose `npx` writes `report` (@DIR@ is the host) instead of running Playwright. */
const faked = (files, report) => {
	const dir = scratch(files);
	// Real Playwright reports paths under the git top level, which resolves /var to /private/var.
	writeFileSync(join(dir, '.bin/npx'), `#!/bin/sh\ncat > "$PLAYWRIGHT_JSON_OUTPUT_FILE" <<'EOF'\n${JSON.stringify(report).replaceAll('@DIR@', realpathSync(dir))}\nEOF\n`);
	return dir;
};
const fakedConfig = (version, suites) => ({
	config: { version, rootDir: '@DIR@/e2e', configFile: '@DIR@/playwright.config.ts', projects: [{ testDir: '@DIR@/e2e', testMatch: ['**/*.spec.ts'], testIgnore: [] }] },
	suites,
	errors: [],
});

test('a report from another Playwright version than the installed playwright-core is refused', { skip: NO_PW }, () => {
	const r = run(faked({ 'playwright.config.ts': '', 'e2e/a.spec.ts': SPEC }, fakedConfig('1.62.0', [{ file: 'a.spec.ts' }])));
	assert.equal(r.status, 1, r.out);
	assert.match(r.out, /the report came from Playwright 1\.62\.0, but the playwright-core installed at [^\n]* is 1\.63\.0/);
});

test("a listed file the gate's walk does not produce is BROKEN, never a quiet pass", { skip: NO_PW }, () => {
	// A symlinked spec inside the testDir: Playwright 1.63.0 skips it, so a report listing it
	// comes from a discovery the gate's copy does not match.
	const dir = faked({ 'playwright.config.ts': '', 'e2e/a.spec.ts': SPEC, 'other/b.spec.ts': SPEC }, fakedConfig('1.63.0', [{ file: 'a.spec.ts' }, { file: 'b.spec.ts' }]));
	symlinkSync('../other/b.spec.ts', join(dir, 'e2e/b.spec.ts'));
	const r = run(dir);
	assert.equal(r.status, 1, r.out);
	assert.match(r.out, /Playwright 1\.63\.0 lists files that this gate's copy of its\ndiscovery does not produce[^\n]*\n {2}e2e\/b\.spec\.ts\n/);
});

// ROUND 5, the audit of the round 4 fix (no Playwright config: nothing to check).
test('no config but E2E_SPEC_GLOB: Playwright runs with its defaults, and an emptied spec the glob names is red', { skip: NO_PW }, () => {
	const files = { 'tests/a.spec.ts': SPEC, 'tests/b.spec.ts': SPEC, '.gitignore': 'node_modules\n' };
	const env = { E2E_SPEC_GLOB: 'tests/*.spec.ts' };
	ok(run(scratch(files), env), 2);
	missing(run(scratch({ ...files, 'tests/b.spec.ts': EMPTY }), env), 'tests/b.spec.ts');
});

test("a nested config with Playwright installed beside it: Playwright and its matcher are found from the config's directory", { skip: NO_PW }, () => {
	const files = {
		'apps/web/playwright.config.ts': config("export default defineConfig({ testDir: './e2e', testMatch: '**/*.spec.ts' });"),
		'apps/web/e2e/a.spec.ts': SPEC,
	};
	const env = { E2E_CONFIG: 'apps/web/playwright.config.ts' };
	ok(run(scratch(files, { link: 'apps/web' }), env), 1);
	missing(run(scratch({ ...files, 'apps/web/e2e/c.spec.ts': EMPTY }, { link: 'apps/web' }), env), 'apps/web/e2e/c.spec.ts');
});

test('a config that throws prints its error message, not only stack frames', { skip: NO_PW }, () => {
	const r = run(scratch({ 'playwright.config.ts': "throw new Error('config boom: the base URL is not set');\n", 'tests/e2e/a.spec.ts': SPEC }));
	assert.equal(r.status, 1, r.out);
	assert.match(r.out, /config boom: the base URL is not set/);
});

test('a spec under a node_modules directory in the testDir is not expected, as Playwright skips it', { skip: NO_PW }, () => {
	const dir = scratch({
		'playwright.config.ts': config("export default defineConfig({ testDir: './tests/e2e' });"),
		'tests/e2e/a.spec.ts': SPEC,
		'tests/e2e/node_modules/pkg/x.spec.ts': EMPTY,
	});
	ok(run(dir), 1);
});

test('a global-flag regex testMatch matches every file: its lastIndex is reset, as Playwright resets it', { skip: NO_PW }, () => {
	const dir = scratch({
		'playwright.config.ts': config("export default defineConfig({ testDir: './tests/e2e', testMatch: /\\.spec\\.ts$/g });"),
		'tests/e2e/a.spec.ts': SPEC,
		'tests/e2e/b.spec.ts': SPEC,
		'tests/e2e/c.spec.ts': SPEC,
	});
	ok(run(dir), 3);
});

test('a sibling config in .mjs is a sibling too: one that does not list the ignored spec is BROKEN', { skip: NO_PW }, () => {
	const files = { 'playwright.config.ts': MAIN_IGNORES_B, 'tests/e2e/a.spec.ts': SPEC, 'tests/e2e/b.spec.ts': SPEC };
	const sibling = (match) => `import { defineConfig } from '@playwright/test';\nexport default defineConfig({ testDir: './tests/e2e', testMatch: ${match} });\n`;
	ok(run(scratch({ ...files, 'playwright.slow.config.mjs': sibling("'**/b.spec.ts'") })), 1);
	const none = run(scratch({ ...files, 'playwright.slow.config.mjs': sibling("'**/*.setup.ts'") }));
	assert.equal(none.status, 1, none.out);
	assert.match(none.out, /discovered by no config at all:\n {2}tests\/e2e\/b\.spec\.ts\n/);
});
