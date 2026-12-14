// Layers are opt-in: core by default; lanes-e2e, board and ai each by their own flag; a layer
// already on disk stays on at a re-run without its flag. One test for each row of the lane's decision table
// (bare host, Playwright host, bd host, --all, a re-run, --no-ai, ...), in scratch hosts.
//
// A host here is a plain git repository, no core.hooksPath. Playwright and bd are DETECTED, never run by
// the installer (a dependency in package.json; a `bd` on the PATH and a .beads directory), so a Playwright
// host is a devDependency and a bd host is a stub `bd` first on PATH plus an empty .beads directory: no
// browser, no `bd init`, nothing to skip. board.test.js and ai.test.js hold the real-bd end to end.
import './lib/home.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { loadManifest } from '../lib/manifest.js';
import { DOC_ANCHORS } from '../lib/layers.js';
import { resolveSections } from '../lib/plan.js';
import { borrow } from './lib/borrow.js';

const { dir: MODULES, skip: NO_VITEST } = borrow(['.bin/vitest']);
const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'repo-gates.js');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

/** PATH with every directory that holds a `bd` taken out. */
const NO_BD_PATH = (process.env.PATH ?? '')
	.split(delimiter)
	.filter((d) => d && !existsSync(join(d, 'bd')))
	.join(delimiter);
/** PATH with a stub `bd` first: the installer only asks whether an executable of that name is there. */
const BD_PATH = (() => {
	const dir = mkdtempSync(join(tmpdir(), 'rg-layer-bd-'));
	writeFileSync(join(dir, 'bd'), '#!/bin/sh\nexit 0\n');
	chmodSync(join(dir, 'bd'), 0o755);
	return `${dir}${delimiter}${NO_BD_PATH}`;
})();

/** A one-commit JS repo. `playwright` adds the dependency; `beads` adds an empty .beads directory. */
function host({ playwright = false, beads = false } = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-layers-'));
	const pkg = { name: 'fx', version: '1.0.0', scripts: { test: 'echo ok' } };
	if (playwright) pkg.devDependencies = { '@playwright/test': '1.63.0' };
	writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg, null, 2));
	writeFileSync(join(dir, '.gitignore'), 'node_modules\n');
	if (beads) mkdirSync(join(dir, '.beads'));
	git(dir, 'init', '-q', '-b', 'main');
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-q', '-m', 'before the install');
	return dir;
}

/** The installer, in `dir`. `bd` says whether a `bd` is on the PATH it sees. */
function init(dir, args = [], { bd = false } = {}) {
	const env = { ...process.env, PATH: bd ? BD_PATH : NO_BD_PATH };
	for (const k of ['HOOK_RECEIPTS_CUTOFF', 'PUBLISHED_REF', 'E2E_DEFAULT_PORT']) delete env[k];
	const r = spawnSync(process.execPath, [CLI, 'init', ...args], { cwd: dir, encoding: 'utf8', env });
	return { status: r.status, out: r.stdout + r.stderr };
}
const ok = (dir, args, o) => {
	const r = init(dir, args, o);
	assert.equal(r.status, 0, r.out);
	return r;
};

const read = (dir, rel) => readFileSync(join(dir, rel), 'utf8');
const has = (dir, rel) => existsSync(join(dir, rel));

/** Every file under `dir` except .git, as sorted relative paths. */
function tree(dir, sub = '') {
	const out = [];
	for (const e of readdirSync(join(dir, sub), { withFileTypes: true })) {
		if (e.name === '.git') continue;
		const rel = sub ? `${sub}/${e.name}` : e.name;
		if (e.isDirectory()) out.push(`${rel}/`, ...tree(dir, rel));
		else out.push(rel);
	}
	return out.sort();
}

// ------------------------------------------------ what each layer writes ---
// From payload/MANIFEST.json, not from a list kept here: a file that joins a layer there is held here too.
const ROWS = loadManifest();
/** Where a payload file lands in a host. ai's skills and hook land under .claude/; two payload files land in no file of their own. */
const hostPath = (row) => {
	if (row.payload === 'docs/PROCESS.md' || row.payload === 'memory/MEMORY.md') return null;
	if (row.payload.startsWith('skills/')) return `.claude/${row.payload}`;
	if (row.payload.startsWith('hooks/block-owed')) return `.claude/${row.payload}`;
	return row.payload;
};
const layerFiles = (layer) =>
	ROWS.filter((r) => r.layer === layer)
		.map(hostPath)
		.filter(Boolean);

const LANES = layerFiles('lanes-e2e');
const BOARD = layerFiles('board');
const AI_SKILLS = layerFiles('ai').filter((f) => f.startsWith('.claude/skills/'));
/** The lanes-e2e files that need no Playwright, as `--with-lanes` has always written them. */
const LANES_NO_PLAYWRIGHT = ['scripts/lane.sh', 'scripts/git-guard.sh', 'scripts/e2e-lease.sh', 'LANES.md'];

/** Nothing of these layers on disk, and no row of theirs in the gate set or the hook file. */
function assertNoLayer(dir, files, rows, label) {
	for (const f of files) assert.ok(!has(dir, f), `${label}: ${f} must not be written`);
	const gates = read(dir, 'scripts/gates.sh');
	const names = /^NAMES=\((.*)\)$/m.exec(gates)[1].split(' ');
	for (const row of rows) assert.ok(!names.includes(row), `${label}: gate row ${row} must not be in scripts/gates.sh`);
	if (has(dir, 'lefthook.yml')) for (const row of rows) assert.ok(!read(dir, 'lefthook.yml').includes(row), `${label}: ${row} in lefthook.yml`);
}
const LANES_ROWS = ['e2e-discovery', 'e2e-freshness', 'red-arms'];
const BOARD_ROWS = ['board-sync', 'parked-items', 'review-undone', 'lane-pending'];

// ----------------------------------------------------------------- table ---

test('row 1, a bare host with no flag: core only, and every layer line says how to add the rest', () => {
	const dir = host();
	const r = ok(dir);
	assertNoLayer(dir, [...LANES, ...BOARD, ...AI_SKILLS, '.claude/settings.json', '.claude/hooks/block-owed-verification.sh', 'CLAUDE.md', 'AGENTS.md'], [...LANES_ROWS, ...BOARD_ROWS], 'bare host');
	assert.ok(has(dir, 'scripts/gates.sh') && has(dir, 'scripts/check-gates.sh'), 'core is installed');
	assert.match(r.out, /core: installed/);
	assert.match(r.out, /lanes-e2e: not installed; add --with-lanes to install it/);
	assert.match(r.out, /board: not installed \(.*`bd` is not on the PATH.*\); --with-board adds it once that is fixed/s);
	assert.match(r.out, /ai: not installed; add --with-ai to install it/);
	assert.doesNotMatch(r.out, /kept, found/);
});

test('row 2, a Playwright and bd host with no flag: core only, one line each names the flag that adds the layer', () => {
	const dir = host({ playwright: true, beads: true });
	const r = ok(dir, [], { bd: true });
	assertNoLayer(dir, [...LANES, ...BOARD, ...AI_SKILLS, '.claude/settings.json', 'CLAUDE.md'], [...LANES_ROWS, ...BOARD_ROWS], 'Playwright + bd host');
	// Core still reads Playwright: the temp-dir helper is a core file and has its gate row.
	assert.ok(has(dir, 'tests/e2e/temp-dir.ts'), 'the temp-dir helper is core, detected from Playwright');
	assert.match(read(dir, 'scripts/gates.sh'), /^NAMES=\(.* temp-dirs.*\)$/m);
	assert.match(r.out, /lanes-e2e: not installed \(Playwright is detected\); add --with-lanes to install it/);
	assert.match(r.out, /board: not installed \(`bd` and a \.beads directory are here\); add --with-board to install it/);
	assert.doesNotMatch(r.out, /The board layer was NOT installed/, 'the old "NOT installed" note is for a layer asked for');
});

test('row 3, a Playwright host with --with-lanes: every file of the lanes-e2e layer, and its gate rows', () => {
	const dir = host({ playwright: true });
	const r = ok(dir, ['--with-lanes']);
	for (const f of LANES) assert.ok(has(dir, f), `${f} is a lanes-e2e file and must be written`);
	const names = /^NAMES=\((.*)\)$/m.exec(read(dir, 'scripts/gates.sh'))[1].split(' ');
	for (const row of LANES_ROWS) assert.ok(names.includes(row), `${row} is in the gate set`);
	assert.match(r.out, /lanes-e2e: installed\n/);
	assert.doesNotMatch(r.out, /left out/);
	assertNoLayer(dir, [...BOARD, ...AI_SKILLS], BOARD_ROWS, 'lanes alone');
});

test('row 4, a host with no Playwright and --with-lanes: the parts that need none, and a line saying which parts are left out', () => {
	const dir = host();
	const r = ok(dir, ['--with-lanes']);
	for (const f of LANES_NO_PLAYWRIGHT) assert.ok(has(dir, f), `${f} needs no Playwright`);
	for (const f of ['scripts/e2e-full.sh', 'scripts/check-e2e-freshness.mjs', 'scripts/check-red-arms.mjs', 'scripts/e2e-integrity.sh', 'tests/e2e/lease-check.ts', 'scripts/app-identity.mjs']) {
		assert.ok(!has(dir, f), `${f} needs Playwright and must not be written`);
	}
	assertNoLayer(dir, [], LANES_ROWS, 'lanes without Playwright');
	assert.match(r.out, /lanes-e2e: installed without the parts that need Playwright \(not detected\): .*scripts\/e2e-full\.sh/);
});

test('row 5, a bd host with no flag: core only, one line names --with-board', () => {
	const dir = host({ beads: true });
	const r = ok(dir, [], { bd: true });
	assertNoLayer(dir, BOARD, BOARD_ROWS, 'bd host');
	assert.ok(!has(dir, 'docs/board.jsonl') && !has(dir, 'docs/PARKED.md'));
	assert.match(r.out, /board: not installed \(`bd` and a \.beads directory are here\); add --with-board to install it/);
});

test('row 6, a bd host with --with-board: every file of the board layer, and its gate rows', () => {
	const dir = host({ beads: true });
	const r = ok(dir, ['--with-board'], { bd: true });
	for (const f of BOARD) assert.ok(has(dir, f), `${f} is a board file and must be written`);
	const names = /^NAMES=\((.*)\)$/m.exec(read(dir, 'scripts/gates.sh'))[1].split(' ');
	for (const row of BOARD_ROWS) assert.ok(names.includes(row), `${row} is in the gate set`);
	assert.match(r.out, /board: installed\n/);
	assertNoLayer(dir, [...LANES, ...AI_SKILLS], LANES_ROWS, 'board alone');
});

test('row 7, --with-board with no bd or no .beads: exit 1, nothing written (a dry run too), the reason boardFor gives', () => {
	for (const [label, h, o, why] of [
		['no bd, no .beads', host(), { bd: false }, /`bd` is not on the PATH.*there is no \.beads directory/s],
		['no bd, a .beads', host({ beads: true }), { bd: false }, /`bd` is not on the PATH/],
		['a bd, no .beads', host(), { bd: true }, /there is no \.beads directory/],
	]) {
		for (const extra of [[], ['--dry-run']]) {
			const before = tree(h);
			const r = init(h, ['--with-board', ...extra], o);
			assert.equal(r.status, 1, `${label} ${extra}: ${r.out}`);
			assert.match(r.out, why, label);
			assert.match(r.out, /--with-board/, label);
			assert.deepEqual(tree(h), before, `${label} ${extra}: a refusal writes nothing`);
		}
	}
});

test('row 8, --all on a bare host: lanes, ai and drift in; board left out with its reason, and exit 0', () => {
	const dir = host();
	const r = ok(dir, ['--all']);
	for (const f of LANES_NO_PLAYWRIGHT) assert.ok(has(dir, f), `${f} is installed by --all`);
	for (const f of AI_SKILLS) assert.ok(has(dir, f), `${f} is installed by --all`);
	assert.ok(has(dir, '.claude/hooks/block-owed-verification.sh'), '--all carries verify-owed');
	assert.ok(has(dir, 'scripts/check-breakpoints.mjs'), '--all carries drift');
	assertNoLayer(dir, BOARD, BOARD_ROWS, '--all, no bd');
	assert.match(r.out, /board: left out of --all \(.*`bd` is not on the PATH.*there is no \.beads directory.*\)/s);
	assert.equal(r.out.match(/left out of --all/g).length, 1, 'one line for the one layer left out');
});

test('row 8b, --all on a bd and Playwright host: every layer in, nothing left out', () => {
	const dir = host({ playwright: true, beads: true });
	const r = ok(dir, ['--all'], { bd: true });
	for (const f of [...LANES, ...BOARD, ...AI_SKILLS]) assert.ok(has(dir, f), `${f} is installed by --all`);
	assert.doesNotMatch(r.out, /left out of --all/);
});

/** All four layers installed and committed: Playwright and bd, every flag. */
function allLayers() {
	const dir = host({ playwright: true, beads: true });
	ok(dir, ['--with-lanes', '--with-board', '--with-ai'], { bd: true });
	git(dir, 'add', '-A');
	git(dir, 'commit', '-q', '-m', 'install');
	return dir;
}

test('row 9, a re-run with no flag on a host with all four layers: each layer is kept, named by its marker file, nothing changes', () => {
	const dir = allLayers();
	const before = tree(dir);
	const r = ok(dir, [], { bd: true });
	assert.match(r.out, /lanes-e2e: kept, found scripts\/e2e-lease\.sh/);
	assert.match(r.out, /board: kept, found scripts\/board-sync\.mjs/);
	assert.match(r.out, /ai: kept, found \.claude\/skills\/earn-the-green\/SKILL\.md/);
	assert.deepEqual(tree(dir), before, 'a re-run adds and removes no file');
	assert.equal(git(dir, 'status', '--porcelain'), '', 'and changes none');
});

test("row 9b, a re-run with --force and no flag regenerates the gate set with every layer's rows still in it", () => {
	const dir = allLayers();
	const rows = (d) => /^NAMES=\((.*)\)$/m.exec(read(d, 'scripts/gates.sh'))[1];
	const before = rows(dir);
	ok(dir, ['--force'], { bd: true });
	assert.equal(rows(dir), before, 'the gate set is the one the flags made');
	for (const row of [...LANES_ROWS, ...BOARD_ROWS]) assert.ok(rows(dir).split(' ').includes(row), row);
	assert.match(read(dir, 'CLAUDE.md'), /VERIFY-OWED|verify/i, 'the process section keeps the ai layer');
});

test('row 9c, a kept layer whose prerequisite is gone is kept, not dropped: bd off the PATH at the re-run', () => {
	const dir = allLayers();
	const before = tree(dir);
	const r = ok(dir, [], { bd: false });
	assert.match(r.out, /board: kept, found scripts\/board-sync\.mjs/);
	assert.match(r.out, /`bd` is not on the PATH/, 'and the line says what is now missing');
	assert.deepEqual(tree(dir), before);
	// --force with no bd: the gate set still names the board rows, so the layer is not half-removed.
	ok(dir, ['--force'], { bd: false });
	assert.match(read(dir, 'scripts/gates.sh'), /^NAMES=\(.*board-sync.*\)$/m);
	// Asking for the layer by flag is another thing: the flag fails closed on the missing prerequisite, kept or not.
	const refused = init(dir, ['--with-board'], { bd: false });
	assert.equal(refused.status, 1, refused.out);
});

test('row 10, --no-ai on a new host: accepted, writes no ai file, and says ai is off by default', () => {
	const dir = host();
	const r = ok(dir, ['--no-ai']);
	assertNoLayer(dir, [...AI_SKILLS, '.claude/settings.json', 'CLAUDE.md'], [], '--no-ai, new host');
	assert.match(r.out, /--no-ai: the ai layer is off by default, so this flag changes nothing/);
});

test('row 11, --no-ai on a host with ai on disk: nothing removed, and the ai files are not refreshed this run', () => {
	const dir = host();
	ok(dir, ['--with-ai']);
	const claude = read(dir, 'CLAUDE.md');
	const stale = claude.replace(/(<!-- repo-gates:process -->\n)/, '$1STALE LINE\n');
	assert.notEqual(stale, claude);
	writeFileSync(join(dir, 'CLAUDE.md'), stale);
	const before = tree(dir);
	const r = ok(dir, ['--no-ai']);
	assert.match(r.out, /ai: kept, found \.claude\/skills\/earn-the-green\/SKILL\.md.*--no-ai/);
	assert.deepEqual(tree(dir), before, 'no file removed');
	assert.equal(read(dir, 'CLAUDE.md'), stale, '--no-ai leaves the process section as it was');
	// Without it the same re-run refreshes the section: the difference is the flag's.
	ok(dir);
	assert.equal(read(dir, 'CLAUDE.md'), claude, 'a re-run with no flag refreshes it');
});

test('the process section has a blank line inside each marker, so a host formatter leaves it as written', () => {
	const dir = host();
	ok(dir, ['--with-ai']);
	const claude = read(dir, 'CLAUDE.md');
	// prettier and oxfmt put a blank line after an HTML comment line and before one: the section ships in that shape.
	assert.match(claude, /<!-- repo-gates:process -->\n\n## /);
	assert.match(claude, /[^\n]\n\n<!-- \/repo-gates:process -->\n/);
	const again = ok(dir, ['--with-ai']);
	assert.match(again.out, /CLAUDE\.md \(process section unchanged\)/);
	assert.equal(read(dir, 'CLAUDE.md'), claude);
});

test('--with-docledger says that the install branch is a lane to docledger-step', () => {
	const dir = host();
	const r = ok(dir, ['--with-lanes', '--with-docledger']);
	assert.match(r.out, /docledger-step: a branch that installs or updates repo-gates is a lane to this gate/);
	const none = ok(host(), ['--with-lanes']);
	assert.doesNotMatch(none.out, /is a lane to this gate/);
});

// -------------------------------------------- the rest of the behaviour ---

test('--with-ai: the ai layer and its verify-owed hook, nothing else', () => {
	const dir = host({ playwright: true });
	const r = ok(dir, ['--with-ai']);
	for (const f of AI_SKILLS) assert.ok(has(dir, f), f);
	assert.ok(has(dir, '.claude/hooks/block-owed-verification.sh'), 'verify-owed follows --with-ai');
	assert.ok(has(dir, 'CLAUDE.md'));
	assertNoLayer(dir, [...LANES, ...BOARD], [...LANES_ROWS, ...BOARD_ROWS], '--with-ai alone');
	assert.match(r.out, /ai: installed/);
});

test('verify-owed follows --with-ai or --with-verify-owed and nothing else; --with-verify-owed alone is not the ai layer', () => {
	const none = host();
	ok(none);
	assert.ok(!has(none, '.claude/hooks/block-owed-verification.sh'), 'no flag, no hook (it used to ride the ai default)');
	const only = host();
	const r = ok(only, ['--with-verify-owed']);
	assert.ok(has(only, '.claude/hooks/block-owed-verification.sh'));
	for (const f of AI_SKILLS) assert.ok(!has(only, f), `${f}: --with-verify-owed is not the ai layer`);
	assert.ok(!has(only, 'CLAUDE.md'));
	assert.match(r.out, /ai: not installed/);
	// So the hook alone is not the ai layer's marker at a re-run.
	assert.doesNotMatch(ok(only).out, /ai: kept/);
});

test('--with-ai with --no-ai contradict each other: exit 1, nothing written', () => {
	const dir = host();
	const before = tree(dir);
	const r = init(dir, ['--with-ai', '--no-ai']);
	assert.equal(r.status, 1, r.out);
	assert.match(r.out, /--with-ai and --no-ai/);
	assert.deepEqual(tree(dir), before);
});

/** A host installed under the old defaults: Playwright wrote the e2e parts and `scripts/e2e-lease.sh`, no lane.sh. */
const LANE_PARTS = ['scripts/lane.sh', 'scripts/git-guard.sh', 'LANES.md', 'scripts/hooks/lane-first-guard.mjs'];
function legacyPlaywright(extra = []) {
	const dir = host({ playwright: true });
	ok(dir, ['--with-lanes', ...extra]);
	for (const f of LANE_PARTS) if (has(dir, f)) execFileSync('rm', [f], { cwd: dir });
	git(dir, 'add', '-A');
	git(dir, 'commit', '-q', '-m', 'old-default install');
	return dir;
}

test('M1: a kept lanes layer keeps what is on disk: a no-flag re-run on a legacy Playwright host adds no lane part, and the line names them and --with-lanes', () => {
	const dir = legacyPlaywright();
	const before = tree(dir);
	const r = ok(dir);
	assert.match(r.out, /lanes-e2e: kept, found scripts\/e2e-lease\.sh; left out: scripts\/lane\.sh, scripts\/git-guard\.sh, LANES\.md and the lane-first-guard hook \(--with-lanes adds them\)/);
	for (const f of LANE_PARTS) assert.ok(!has(dir, f), `${f} must not be added by a kept layer`);
	assert.deepEqual(tree(dir), before, 'a re-run adds and removes no file');
});

test('M1: the ai layer on a legacy Playwright host registers no lane-first-guard and writes no lanes section; --with-lanes completes the layer', () => {
	const dir = legacyPlaywright();
	const r = ok(dir, ['--with-ai']);
	assert.ok(!has(dir, 'scripts/hooks/lane-first-guard.mjs'));
	assert.doesNotMatch(read(dir, '.claude/settings.json'), /lane-first-guard/);
	assert.doesNotMatch(read(dir, 'CLAUDE.md'), /## Parallel lanes|lane\.sh/);
	assert.match(r.out, /lane-first-guard was NOT installed/);
	ok(dir, ['--with-lanes']);
	for (const f of LANE_PARTS) assert.ok(has(dir, f), `--with-lanes completes the layer: ${f}`);
	assert.match(read(dir, 'CLAUDE.md'), /## Parallel lanes/);
});

test("L1: a host that deleted the lanes marker by hand keeps the lanes and e2e text in CLAUDE.md while the layer's other files are on disk", () => {
	const dir = host({ playwright: true });
	ok(dir, ['--with-lanes', '--with-ai']);
	const doc = read(dir, 'CLAUDE.md');
	assert.match(doc, /## Parallel lanes/);
	execFileSync('rm', ['scripts/e2e-lease.sh'], { cwd: dir });
	const r = ok(dir);
	assert.match(r.out, /lanes-e2e: not installed/);
	assert.equal(read(dir, 'CLAUDE.md'), doc, "the section follows the layer's files, not the marker");
});

test("L1: a host that deleted the board marker by hand keeps the board text in CLAUDE.md while the layer's other files are on disk", () => {
	const dir = host({ beads: true });
	ok(dir, ['--with-board', '--with-ai'], { bd: true });
	const doc = read(dir, 'CLAUDE.md');
	assert.match(doc, /board-sync/);
	execFileSync('rm', ['scripts/board-sync.mjs'], { cwd: dir });
	const r = ok(dir, [], { bd: true });
	assert.match(r.out, /board: not installed/);
	assert.equal(read(dir, 'CLAUDE.md'), doc, "the section follows the layer's files, not the marker");
});

/** The installed drift guard, run in `dir` with the borrowed vitest (read-only). Returns the failed-test count. */
function driftGuardFailures(dir) {
	git(dir, 'add', '-A');
	symlinkSync(MODULES, join(dir, 'node_modules'));
	const out = join(dir, '.vitest-out.json');
	spawnSync(join(MODULES, '.bin', 'vitest'), ['run', 'tests/drift-referents.test.ts', '--reporter=json', `--outputFile=${out}`], { cwd: dir, encoding: 'utf8' });
	return JSON.parse(readFileSync(out, 'utf8')).numFailedTests;
}

test("M2: a host's own LANES.md turns no part on: --with-ai --with-drift writes no lanes or e2e text, and the installed drift guard is green", { skip: NO_VITEST }, () => {
	const dir = host();
	writeFileSync(join(dir, 'LANES.md'), '# our lanes\nwritten by hand\n');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-q', '-m', 'own LANES.md');
	ok(dir, ['--with-ai', '--with-drift']);
	const doc = read(dir, 'CLAUDE.md');
	assert.doesNotMatch(doc, /lane\.sh|## Parallel lanes|e2e-full|e2e-lease/);
	assert.equal(driftGuardFailures(dir), 0);
});

test("M2: a host's own docs/PARKED.md turns no part on: --with-ai --with-drift writes no board text, and the installed drift guard is green", { skip: NO_VITEST }, () => {
	const dir = host();
	mkdirSync(join(dir, 'docs'));
	writeFileSync(join(dir, 'docs/PARKED.md'), '# parked\nwritten by hand\n');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-q', '-m', 'own PARKED.md');
	ok(dir, ['--with-ai', '--with-drift']);
	assert.doesNotMatch(read(dir, 'CLAUDE.md'), /board-sync|## Open work|check-parked-items/);
	assert.equal(driftGuardFailures(dir), 0);
});

test('M2: the process section anchors the doc rule reads each exist in the payload text, inside their own part', () => {
	const text = readFileSync(join(dirname(CLI), '..', 'payload/docs/PROCESS.md'), 'utf8');
	for (const [part, anchor] of Object.entries(DOC_ANCHORS)) {
		assert.ok(text.includes(anchor), `${part}: anchor missing from PROCESS.md: ${anchor}`);
		const only = resolveSections(text, { [part]: true, 'pre-push': true });
		const none = resolveSections(text, { 'pre-push': true });
		assert.ok(only.includes(anchor) && !none.includes(anchor), `${part}: the anchor must be in that part and nowhere else`);
	}
});
