// Every file the installer writes must pass biome's RECOMMENDED lint rules, on a
// host that has turned nothing off, and must still pass (and still run) after
// the host's formatter rewrites it.
//
// One all-layers install (the host shape of test/fixtext.test.js, biome added),
// then the REAL biome, borrowed from repo-gates' own node_modules (override: BIOME_BIN),
// run over exactly the files the installer wrote or changed, with a biome.json
// the test writes in two variants: `biome init`'s defaults (tab indentation), and
// the same with space indentation. Each variant: `biome check` as written (no
// lint finding allowed, so a safe autofix cannot hide one), `biome check
// --write`, `biome check` again (zero diagnostics), then the installed gates and
// the drift guard on the rewritten tree.
//
// In the double-quote/space style the host then ALSO runs the parsers that read
// another installed file's SOURCE TEXT: see `readsFormattedSource`.
//
// The gates run against a fake `npx` as in fixtext.test.js: type-check is the
// shim's answer, not a measurement. `npx playwright` goes to the real binary.
import './lib/home.js';
import { bdSkip } from './lib/bd.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { borrow } from './lib/borrow.js';
import { bdEnv } from './lib/home.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLI = join(ROOT, 'bin', 'repo-gates.js');

// BIOME_BIN overrides the biome binary only; the rest is borrowed.
const { dir: NODE_MODULES, skip: NO_MODULES } = borrow([...(process.env.BIOME_BIN ? [] : ['.bin/biome']), 'typescript/package.json', '.bin/vitest']);
const VITEST = join(NODE_MODULES ?? '', '.bin', 'vitest');
const BIOME = process.env.BIOME_BIN || join(NODE_MODULES ?? '', '.bin', 'biome');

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
const quietGit = (cwd, ...args) => git(cwd, '-c', 'core.hooksPath=/dev/null', ...args);

/** Run biome over `files` in `dir`: its exit status, its text, and the diagnostics it printed as [{ file, rule }]. */
function biome(dir, args, files) {
	const r = spawnSync(BIOME, [...args, '--colors=off', '--max-diagnostics=none', '--files-ignore-unknown=true', ...files], { cwd: dir, encoding: 'utf8', env: cleanEnv() });
	const out = `${r.stdout}${r.stderr}`;
	const found = [...out.matchAll(/^(\S+?)(?::\d+:\d+)? (\S+)\s+(?:FIXABLE\s+|INTERNAL\s+)?━{3,}/gm)].map((m) => ({ file: m[1], rule: m[2] }));
	return { status: r.status, out, found };
}

/** `file  rule` lines, counted and sorted: an assertion message, and the list a report quotes. */
const list = (found) => {
	const n = new Map();
	for (const { file, rule } of found) n.set(`${file}  ${rule}`, (n.get(`${file}  ${rule}`) ?? 0) + 1);
	return [...n].map(([k, c]) => (c > 1 ? `${k} (x${c})` : k)).sort();
};

let template = null; // the host before the install: committed, bd-initialised
let shim = null;

/** Build the template once, on first use, so the tests that need no host never pay for it. */
function ensureTemplate() {
	if (template) return;
	{
		const dir = mkdtempSync(join(tmpdir(), 'repo-gates-biome-'));
		writeFileSync(
			join(dir, 'package.json'),
			JSON.stringify({
				name: 'fx',
				version: '1.0.0',
				scripts: { test: 'echo the-test-script-ran' },
				devDependencies: {
					vitest: '^2.0.0',
					typescript: '^5.0.0',
					'@playwright/test': '^1.40.0',
					lefthook: '^1.0.0',
					oxlint: '^1.0.0',
					'@oxlint/plugins': '^1.0.0',
					effect: '^3.0.0',
					'@biomejs/biome': '^2.5.0',
				},
			}),
		);
		writeFileSync(join(dir, 'tsconfig.json'), '{"compilerOptions":{"strict":true}}\n');
		writeFileSync(join(dir, '.gitignore'), 'node_modules\ntest-results\n');
		// The files whose presence changes what the installer generates into the
		// scripts (the port, the configs the suppression scan lists, the
		// browser-reach and temp-dir helpers).
		writeFileSync(join(dir, 'vite.config.ts'), 'export default { server: { port: 5173 } };\n');
		writeFileSync(join(dir, 'playwright.config.ts'), "export default { testDir: 'tests/e2e', use: { baseURL: 'http://localhost:5173' } };\n");
		writeFileSync(join(dir, 'vitest.config.ts'), 'export default {};\n');
		mkdirSync(join(dir, 'src'));
		writeFileSync(join(dir, 'src', 'main.ts'), 'export const x = 1;\n');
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
		shim = mkdtempSync(join(tmpdir(), 'repo-gates-biomeshim-'));
		const f = join(shim, 'npx');
		// `npx playwright …` runs this checkout's real Playwright, so e2e-discovery reads a real JSON report.
		writeFileSync(f, `#!/bin/sh\necho "$*" >> '${join(shim, 'calls.log')}'\ncase "$1" in\nplaywright) shift; exec '${join(NODE_MODULES, '.bin', 'playwright')}' "$@" ;;\nesac\nexit 0\n`);
		chmodSync(f, 0o755);
		template = dir;
	}
}

/**
 * A copy of the host with the biome.json `biome init` writes, then `tweak`
 * applied, committed (it is the host's file, not the installer's); then the
 * install of every layer, committed with no git hook. Returns the directory and
 * the paths the installer wrote or changed (not what bd init wrote).
 */
function installedHost(tweak) {
	ensureTemplate();
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-biomehost-'));
	cpSync(template, dir, { recursive: true });
	execFileSync(BIOME, ['init'], { cwd: dir, stdio: 'ignore', env: cleanEnv() });
	const cfg = JSON.parse(readFileSync(join(dir, 'biome.json'), 'utf8'));
	tweak(cfg);
	writeFileSync(join(dir, 'biome.json'), `${JSON.stringify(cfg, null, '\t')}\n`);
	quietGit(dir, 'add', '-A');
	quietGit(dir, 'commit', '-q', '-m', 'biome config');
	const base = git(dir, 'rev-parse', 'HEAD');
	const env = cleanEnv({ PATH: `${shim}${delimiter}${process.env.PATH}`, E2E_DEFAULT_PORT: '5173' });
	const inst = spawnSync(process.execPath, [CLI, 'init', '--all'], { cwd: dir, encoding: 'utf8', env });
	assert.equal(inst.status, 0, `${inst.stdout}${inst.stderr}`);
	quietGit(dir, 'add', '-A');
	quietGit(dir, 'commit', '-q', '-m', 'install repo-gates');
	const installed = git(dir, 'diff', '--name-only', '--diff-filter=AM', base, 'HEAD').split('\n').filter(Boolean);
	return { dir, installed, install: `${inst.stdout}${inst.stderr}` };
}

/**
 * Every place one installed file reads the SOURCE TEXT of another (or of itself)
 * must still read it after the host's formatter rewrote it with double quotes,
 * spaces and wrapped lines. Each case below is red without its payload fix.
 * `dir` is an installed, formatted, committed host on main with node_modules.
 */
function readsFormattedSource(dir) {
	const node = (...args) => {
		const r = spawnSync(process.execPath, args, { cwd: dir, encoding: 'utf8', env: cleanEnv() });
		return { code: r.status, out: `${r.stdout}${r.stderr}` };
	};
	const fmt = (...files) => assert.equal(biome(dir, ['check', '--write'], files).status, 0);
	const commit = (msg) => {
		quietGit(dir, 'add', '-A');
		quietGit(dir, 'commit', '-q', '-m', msg);
	};
	rmSync(join(dir, '.vitest-report.json'), { force: true });

	// ci-skips: a long Playwright import is wrapped over lines by the formatter.
	writeFileSync(
		join(dir, 'scripts', 'check-browser.mjs'),
		"import { chromium, firefox, webkit, devices, request, selectors, errors } from '@playwright/test';\nvoid [chromium, firefox, webkit, devices, request, selectors, errors];\n",
	);
	fmt('scripts/check-browser.mjs');
	const browser = readFileSync(join(dir, 'scripts', 'check-browser.mjs'), 'utf8');
	assert.match(browser, /^import \{\n/, `the formatter did not wrap the import:\n${browser}`);
	const gatesPath = join(dir, 'scripts', 'gates.sh');
	const gates = readFileSync(gatesPath, 'utf8');
	writeFileSync(gatesPath, gates.replace(/^NAMES=\(/m, 'NAMES=(browser ').replace(/^CMDS=\(\n/m, 'CMDS=(\n\t"node scripts/check-browser.mjs"\n'));
	const ci = node('scripts/check-ci-skips.mjs');
	assert.equal(ci.code, 1, `ci-skips did not see the wrapped @playwright import:\n${ci.out}`);
	assert.match(ci.out, /browser {2}\(scripts\/check-browser\.mjs imports @playwright\)/);
	writeFileSync(gatesPath, gates);
	rmSync(join(dir, 'scripts', 'check-browser.mjs'));

	// red-arms: a spec's recorded assertion survives the formatter's quote style.
	const assertion = "expect(await page.title()).toBe('Alpha');";
	mkdirSync(join(dir, 'tests', 'e2e'), { recursive: true });
	writeFileSync(join(dir, 'tests', 'e2e', 'a.spec.ts'), `test('a', async ({ page }) => {\n\t${assertion}\n});\n`);
	mkdirSync(join(dir, 'docs', 'oracles'), { recursive: true });
	writeFileSync(
		join(dir, 'docs', 'oracles', 'a.json'),
		JSON.stringify({
			id: 'a',
			spec: 'tests/e2e/a.spec.ts',
			assertion,
			mutation: { broke: 'title made to return nothing', restore: 'byte copy restored with cp' },
			expected_failure_text: 'title was empty',
			red: { output: 'Error: title was empty', value: null },
			green: { output: '1 passed', value: null },
			threshold: null,
			threshold_note: 'pass/fail oracle',
			aiming_guards: ['the page is loaded before the title is read'],
			covers: { observed: ['title'], asserted_by_construction: [], not_falsified: [] },
			source: { kind: 'run', ref: 'docs/oracles/README.md' },
		}),
	);
	fmt('tests/e2e/a.spec.ts');
	assert.match(readFileSync(join(dir, 'tests', 'e2e', 'a.spec.ts'), 'utf8'), /toBe\("Alpha"\);/, 'the formatter did not requote the spec');
	commit('a spec, formatted, with a red-arm record');
	const arms = node('scripts/check-red-arms.mjs');
	assert.equal(arms.code, 0, `red-arms reads a formatter's re-quoting as a changed assertion:\n${arms.out}`);
	assert.doesNotMatch(arms.out, /STALE/);

	// drift-referents: the allowlists are read as source text. Two entries for one
	// referent, in the style the formatter left, must still be found.
	const driftPath = join(dir, 'tests', 'drift-referents.test.ts');
	const drift = readFileSync(driftPath, 'utf8');
	assert.match(drift, /const ALLOWED_PATHS: Record<string, string> = \{\};/, 'the formatter collapses the empty allowlist: that is the shape under test');
	writeFileSync(
		driftPath,
		drift.replace('const ALLOWED_PATHS: Record<string, string> = {};', 'const ALLOWED_PATHS: Record<string, string> = {\n  "docs/zz-gone.md": "one",\n  "docs/zz-gone.md": "two",\n};'),
	);
	const report = join(dir, '.vitest-dup.json');
	spawnSync(VITEST, ['run', 'tests/drift-referents.test.ts', '--reporter=json', `--outputFile=${report}`], { cwd: dir, encoding: 'utf8', env: cleanEnv() });
	const cases = JSON.parse(readFileSync(report, 'utf8')).testResults.flatMap((f) => f.assertionResults);
	const dup = cases.find((c) => /no duplicate key in its own allowlists/.test(c.title));
	assert.ok(dup, 'the duplicate-key case did not run');
	assert.equal(dup.status, 'failed', 'a duplicate allowlist key went unseen after the formatter re-indented the file');
	assert.match(dup.failureMessages.join('\n'), /a duplicate key was merged into an allowlist/);
	writeFileSync(driftPath, drift);
	rmSync(report, { force: true });

	// baseline-commits: the remedy names the owner's --write. The owner's import
	// of the ratchet library is double-quoted now.
	const owner = readFileSync(join(dir, 'scripts', 'check-breakpoints.mjs'), 'utf8');
	assert.match(owner, /from "\.\/lib\/ratchet\.mjs"/, "the formatter did not requote the owner's import");
	quietGit(dir, 'checkout', '-q', '-b', 'feature');
	writeFileSync(join(dir, 'app.css'), '@media (min-width: 640px) { a { color: red } }\n');
	commit('a breakpoint');
	const seed = node('scripts/check-breakpoints.mjs', '--write', '--raise-baseline');
	assert.equal(seed.code, 0, seed.out);
	commit('seed the breakpoint baseline');
	quietGit(dir, 'checkout', '-q', 'main');
	quietGit(dir, 'merge', '-q', '--squash', 'feature');
	commit('feature (squashed)');
	const red = node('scripts/check-baseline-commits.mjs');
	assert.equal(red.code, 1, red.out);
	assert.match(red.out, /scripts\/breakpoint-baseline\.json baselineCommit = [0-9a-f]+ — EXISTS but is NOT REACHABLE from HEAD\./);
	assert.match(red.out, /check-breakpoints\.mjs --write/, `the remedy does not name the owner's --write:\n${red.out}`);
	assert.doesNotMatch(red.out, /has NO `--write` path/);
}

const VARIANTS = {
	'biome init defaults (recommended rules, tab indentation)': () => {},
	'recommended rules, space indentation, double quotes': (cfg) => {
		cfg.formatter = { ...cfg.formatter, indentStyle: 'space', indentWidth: 2 };
		cfg.javascript = { ...cfg.javascript, formatter: { ...cfg.javascript?.formatter, quoteStyle: 'double' } };
	},
};

for (const [name, tweak] of Object.entries(VARIANTS)) {
	test(`installed files pass biome's recommended rules, before and after the host formats them: ${name}`, { skip: bdSkip(NO_MODULES), timeout: 300_000 }, () => {
		const { dir, installed } = installedHost(tweak);
		assert.ok(installed.length > 60, `${installed.length} installed files: the file list was read wrong`);
		assert.ok(installed.includes('scripts/check-red-arms.mjs'), 'the installed list lacks a file every all-layers install writes');
		assert.ok(!installed.some((p) => p.startsWith('.beads/')), ".beads/ is bd's, never the installer's");

		// As written: no LINT finding. (`format` findings are expected: the files
		// are plain copies in the payload's style and the host formats them once.)
		const asWritten = biome(dir, ['check'], installed);
		const lint = asWritten.found.filter((d) => !/^(format|organizeImports|assist)/.test(d.rule));
		assert.deepEqual(list(lint), [], `installed files break biome's recommended lint rules as written:\n${list(lint).join('\n')}`);

		// Formatted once, the way the install note tells the host to.
		const wrote = biome(dir, ['check', '--write'], installed);
		assert.deepEqual(list(wrote.found), [], `biome check --write leaves findings:\n${list(wrote.found).join('\n')}`);
		assert.equal(wrote.status, 0, wrote.out.slice(-3000));
		const again = biome(dir, ['check'], installed);
		assert.deepEqual(list(again.found), []);
		assert.equal(again.status, 0, again.out.slice(-3000));

		// The rewritten tree still works: fold the rewrite into the install commit
		// (the hook-receipts cutoff, so no bare commit follows it), then run the
		// installed gates and the drift guard over it.
		quietGit(dir, 'add', '-A');
		quietGit(dir, 'commit', '-q', '--amend', '--no-edit');
		rmSync(join(dir, 'node_modules'), { recursive: true, force: true });
		symlinkSync(NODE_MODULES, join(dir, 'node_modules'));
		const env = cleanEnv({ PATH: `${shim}${delimiter}${process.env.PATH}` });
		const ci = spawnSync('bash', ['scripts/gates.sh', '--ci'], { cwd: dir, encoding: 'utf8', env });
		const out = `${ci.stdout}${ci.stderr}`;
		assert.equal(ci.status, 0, out.slice(-6000));
		assert.doesNotMatch(out, /\bFAIL\b/);
		assert.match(out, /^gates passed in /m);

		// slop-check for real (the gate row above ran against the shim): the
		// reformatted anti-slop plugin still loads and lints the tree.
		const oxlint = join(NODE_MODULES, '.bin', 'oxlint');
		if (existsSync(oxlint)) {
			const slop = spawnSync(oxlint, [], { cwd: dir, encoding: 'utf8', env: cleanEnv() });
			assert.equal(slop.status, 0, `${slop.stdout}${slop.stderr}`.slice(0, 4000));
		}

		const report = join(dir, '.vitest-report.json');
		const drift = spawnSync(VITEST, ['run', 'tests/drift-referents.test.ts', '--reporter=default', '--reporter=json', `--outputFile=${report}`], { cwd: dir, encoding: 'utf8', env: cleanEnv() });
		const j = JSON.parse(readFileSync(report, 'utf8'));
		assert.equal(j.numFailedTests, 0, `${drift.stdout}${drift.stderr}`.slice(0, 6000));
		assert.ok(j.numPassedTests > 30 && j.numPassedTests === j.numTotalTests, `${j.numPassedTests} of ${j.numTotalTests}`);

		if (name.includes('double quotes')) readsFormattedSource(dir);
	});
}

// A script that prints its own header as usage must not depend on the header's
// line numbers: a host formatter or an edit that adds a line must not cut the
// usage short or print code. (biome formats neither file, but a host may.)
for (const script of ['lane.sh', 'e2e-lease.sh']) {
	test(`${script}: the usage text is its header comment block, wherever the block ends`, () => {
		const dir = mkdtempSync(join(tmpdir(), 'repo-gates-usage-'));
		git(dir, 'init', '-q', '-b', 'main');
		const lines = readFileSync(join(ROOT, 'payload', 'scripts', script), 'utf8').split('\n');
		const added = Array.from({ length: 9 }, (_, i) => `# added header line ${i + 1}`);
		const file = join(dir, script);
		writeFileSync(file, [lines[0], ...added, ...lines.slice(1)].join('\n'));
		chmodSync(file, 0o755);
		const r = spawnSync('bash', [file, 'no-such-command'], { cwd: dir, encoding: 'utf8', env: cleanEnv() });
		assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
		const shown = r.stdout.split('\n').filter(Boolean);
		const header = [...added];
		for (const l of lines.slice(1)) {
			if (!l.startsWith('#')) break;
			header.push(l);
		}
		assert.deepEqual(shown, header, 'usage is the whole header comment block and nothing else');
		rmSync(dir, { recursive: true, force: true });
	});
}

// The installer's biome note: the command it prints formats what the install
// wrote, and the ignore entry it prints keeps biome off what bd wrote, so the
// whole-tree `biome check` the `biome-check` gate runs is green with nothing
// else done. The note's own text is what the test runs: nothing is retyped here.
const NOTE = /^ {4}! biome: every file installed is a plain copy[\s\S]*?(?=\n {4}! |\n\n {2}from now on)/m;
const noteOf = (out) => NOTE.exec(out)?.[0];

test("the biome note: its command formats what the install wrote, its ignore entry keeps biome off bd's files, the whole tree is clean", { skip: bdSkip(NO_MODULES), timeout: 300_000 }, () => {
	ensureTemplate();
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-biomenote-'));
	cpSync(template, dir, { recursive: true });
	const env = cleanEnv({ PATH: `${shim}${delimiter}${process.env.PATH}`, E2E_DEFAULT_PORT: '5173' });
	const run = (...args) => {
		const r = spawnSync(process.execPath, [CLI, 'init', '--all', ...args], { cwd: dir, encoding: 'utf8', env });
		assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
		return `${r.stdout}${r.stderr}`;
	};

	// The note reads the same in a dry run, so the host's biome.json can carry its entry before the install.
	const dry = run('--dry-run');
	const note = noteOf(dry);
	assert.ok(note, `no biome note in:\n${dry.slice(-3000)}`);
	assert.equal(dry.split('biome: every file installed').length - 1, 1, 'the biome note is printed once');
	// The entries are on the `host files:` line (a note here: there is no biome.json yet), to go behind the `**` biome needs first.
	const entryLine = /^ {4}biome\.json: NOT edited \(.*\)\. Add: `files\.includes` \+= (.*)$/m.exec(dry)?.[1];
	assert.ok(entryLine, `no biome.json line in:\n${dry.slice(-3000)}`);
	const files = { includes: ['**', ...JSON.parse(`[${entryLine}]`)] };
	assert.deepEqual(files.includes.slice(0, 2), ['**', '!.beads'], 'the entry starts with a positive pattern and ignores .beads');
	assert.match(note, /NOT yours to format: \.beads\//);

	// Without the entry biome walks .beads (bd's file, in bd's style): the entry is not decoration.
	execFileSync(BIOME, ['init'], { cwd: dir, stdio: 'ignore', env: cleanEnv() });
	const bare = biome(dir, ['check'], ['.beads/metadata.json']);
	assert.ok(
		bare.found.some((x) => x.file === '.beads/metadata.json'),
		`biome did not flag bd's own file with no ignore entry:\n${bare.out.slice(0, 1500)}`,
	);

	const cfg = JSON.parse(readFileSync(join(dir, 'biome.json'), 'utf8'));
	cfg.files = { ...cfg.files, ...files };
	writeFileSync(join(dir, 'biome.json'), `${JSON.stringify(cfg, null, '\t')}\n`);
	// The host's own files are the host's to have formatted already.
	assert.equal(biome(dir, ['check', '--write'], ['.']).status, 0);
	quietGit(dir, 'add', '-A');
	quietGit(dir, 'commit', '-q', '-m', 'the host, formatted');

	const real = run();
	const command = /^ {6}(git ls-files .*)$/m.exec(noteOf(real))?.[1];
	assert.ok(command, 'the note prints the format command');
	assert.match(command, /--write/);
	const bare2 = biome(dir, ['check'], ['.']);
	assert.ok(bare2.found.length > 10, `the install left ${bare2.found.length} format findings: this test would measure nothing`);
	const fmt = spawnSync('sh', ['-c', command.replace(/\bnpx biome\b/, `'${BIOME}'`)], { cwd: dir, encoding: 'utf8', env: cleanEnv() });
	assert.equal(fmt.status, 0, `${fmt.stdout}${fmt.stderr}`);

	const whole = biome(dir, ['check'], ['.']);
	assert.deepEqual(list(whole.found), [], `the whole tree is not clean after the note's command:\n${whole.out.slice(0, 3000)}`);
	assert.equal(whole.status, 0, whole.out.slice(-2000));
	rmSync(dir, { recursive: true, force: true });
});

test('the biome note is not printed on a host that has no biome', () => {
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-nobiome-'));
	writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'fx', version: '1.0.0', scripts: { test: 'echo ok' }, devDependencies: { vitest: '^2.0.0' } }));
	git(dir, 'init', '-q', '-b', 'main');
	const r = spawnSync(process.execPath, [CLI, 'init', '--dry-run'], { cwd: dir, encoding: 'utf8', env: cleanEnv() });
	assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
	assert.doesNotMatch(r.stdout, /biome: every file installed/);
	rmSync(dir, { recursive: true, force: true });
});

// The pre-commit fixer must cover every file the whole-tree `biome check` gate
// covers: biome 2.6 formats markdown and yaml, which the fixer's old extension
// glob never selected, so such a commit was clean and `biome-check` was red.
// The fixer's text comes from lefthookBlocks; the borrowed lefthook runs it.
const LEFTHOOK = join(NODE_MODULES ?? '', '.bin', 'lefthook');
test(
	'the pre-commit biome fixer formats and re-stages every kind of file the whole-tree check covers',
	{ skip: bdSkip(NO_MODULES) || (existsSync(LEFTHOOK) ? false : `no lefthook at ${LEFTHOOK}`), timeout: 120_000 },
	async () => {
		const { lefthookBlocks } = await import('../lib/plan.js');
		const dir = mkdtempSync(join(tmpdir(), 'repo-gates-fixer-'));
		git(dir, 'init', '-q', '-b', 'main');
		git(dir, 'config', 'user.email', 'test');
		git(dir, 'config', 'user.name', 't');
		execFileSync(BIOME, ['init'], { cwd: dir, stdio: 'ignore', env: cleanEnv() });
		const block = lefthookBlocks({ pm: { exec: 'npx' }, biome: true, deps: {}, pkgPath: join(dir, 'package.json') }, { lefthook: false })['pre-commit'];
		assert.ok(block, 'a biome host gets a pre-commit block');
		writeFileSync(join(dir, 'lefthook.yml'), `${block.replace(/\bnpx biome\b/, BIOME)}\n`);
		// One file per kind: code, json, markdown, yaml (the last two only biome >= 2.6 formats), a file biome does not know.
		writeFileSync(join(dir, 'a.ts'), 'export  const a =  1\n');
		writeFileSync(join(dir, 'b.json'), '{"a":1}\n');
		writeFileSync(join(dir, 'note.md'), '#  Note\n\n*  item\n');
		writeFileSync(join(dir, 'c.yml'), 'a:    1\nb:\n      - 2\n');
		writeFileSync(join(dir, 'run.sh'), '#!/bin/sh\necho   hi\n');
		git(dir, 'add', '-A');
		const env = cleanEnv({ PATH: `${join(NODE_MODULES, '.bin')}${delimiter}${process.env.PATH}` });
		const r = spawnSync(LEFTHOOK, ['run', 'pre-commit'], { cwd: dir, encoding: 'utf8', env });
		assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
		// What biome handles on this version is formatted AND staged as formatted: nothing is left unstaged.
		assert.equal(git(dir, 'diff', '--name-only'), '', 'the fixer left an unstaged rewrite: stage_fixed did not re-stage it');
		const whole = biome(dir, ['check'], ['.']);
		assert.deepEqual(list(whole.found), [], `whole-tree check after the fixer:\n${whole.out.slice(0, 2000)}`);
		assert.equal(whole.status, 0, whole.out.slice(-2000));
		assert.match(readFileSync(join(dir, 'a.ts'), 'utf8'), /^export const a = 1;\n$/);
		assert.equal(readFileSync(join(dir, 'run.sh'), 'utf8'), '#!/bin/sh\necho   hi\n', 'a file biome does not know is left alone');
		rmSync(dir, { recursive: true, force: true });
	},
);

// The assertion text a red-arm record holds is compared with the spec after the
// host's formatter has rewritten the spec (quotes, wrapped call, trailing comma),
// by two copies of one normalisation: the recorder's and the gate's.
test('red-arm assertion comparison ignores quote style, a trailing comma and wrapping; both copies agree', async () => {
	const { norm } = await import(join(ROOT, 'payload', 'scripts', 'red-arm-record.mjs'));
	assert.equal(norm("expect(await page.title()).toBe('Alpha');"), norm('expect(\n  await page.title(),\n).toBe("Alpha")'));
	assert.notEqual(norm("toBe('Alpha')"), norm("toBe('Beta')"));
	const gate = readFileSync(join(ROOT, 'payload', 'scripts', 'check-red-arms.mjs'), 'utf8');
	const line = (t) => /^(?:export )?const norm = (.*);$/m.exec(t)?.[1];
	assert.equal(line(gate), line(readFileSync(join(ROOT, 'payload', 'scripts', 'red-arm-record.mjs'), 'utf8')));
});

// Two things the skill hands the host to type, held against the real biome.
test('the vitest setup snippet in tailor.md is biome-clean in one pass', { skip: bdSkip(NO_MODULES) }, () => {
	const tailor = readFileSync(join(ROOT, 'skills', 'setup-gates', 'reference', 'tailor.md'), 'utf8');
	const snippet = /```ts\n(import \{ afterAll \}[\s\S]*?)```/.exec(tailor)?.[1];
	assert.ok(snippet, 'the snippet is not in tailor.md');
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-snippet-'));
	execFileSync(BIOME, ['init'], { cwd: dir, stdio: 'ignore', env: cleanEnv() });
	writeFileSync(join(dir, 'temp-dirs.ts'), snippet);
	const r = biome(dir, ['check'], ['temp-dirs.ts']);
	assert.deepEqual(list(r.found), [], r.out.slice(0, 2000));
	assert.equal(r.status, 0, r.out.slice(0, 2000));
	rmSync(dir, { recursive: true, force: true });
});

test(
	'the biome ignore entry the installer note and the skill give is the folder form: no useBiomeIgnoreFolder warning, and the plugin is not formatted; the /** form warns',
	{ skip: bdSkip(NO_MODULES) },
	() => {
		ensureTemplate();
		const dry = spawnSync(process.execPath, [CLI, 'init', '--all', '--dry-run'], {
			cwd: template,
			encoding: 'utf8',
			env: cleanEnv({ PATH: `${shim}${delimiter}${process.env.PATH}`, E2E_DEFAULT_PORT: '5173' }),
		});
		assert.equal(dry.status, 0, `${dry.stdout}${dry.stderr}`);
		assert.match(dry.stdout, /^ {4}biome\.json: .*`files\.includes` \+= .*"!tools\/oxlint\/anti-slop"/m, 'the installer line does not give the folder form');
		const dir = mkdtempSync(join(tmpdir(), 'repo-gates-ignore-'));
		mkdirSync(join(dir, 'tools', 'oxlint', 'anti-slop'), { recursive: true });
		writeFileSync(join(dir, 'tools', 'oxlint', 'anti-slop', 'x.ts'), 'export  const a=1\n');
		execFileSync(BIOME, ['init'], { cwd: dir, stdio: 'ignore', env: cleanEnv() });
		const rewrite = (entry) => {
			const cfg = JSON.parse(readFileSync(join(dir, 'biome.json'), 'utf8'));
			cfg.files = { ...cfg.files, includes: ['**', entry] };
			writeFileSync(join(dir, 'biome.json'), `${JSON.stringify(cfg, null, '\t')}\n`);
			biome(dir, ['format', '--write'], ['biome.json']);
		};
		rewrite('!tools/oxlint/anti-slop');
		const folder = biome(dir, ['check'], ['.']);
		assert.deepEqual(list(folder.found), [], folder.out.slice(0, 1500));
		assert.equal(folder.status, 0, folder.out.slice(0, 1500));
		assert.match(folder.out, /Checked 1 file\b/, 'the plugin folder was walked');
		rewrite('!tools/oxlint/anti-slop/**');
		const glob = biome(dir, ['check'], ['.']);
		assert.ok(
			glob.found.some((d) => /useBiomeIgnoreFolder/.test(d.rule)),
			`the /** form no longer warns on this biome:\n${glob.out.slice(0, 1500)}`,
		);
		rmSync(dir, { recursive: true, force: true });
	},
);
