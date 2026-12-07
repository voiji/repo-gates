// The board layer, end to end in scratch repos with a real `bd init`.
//
// `bd init` costs ~15s here, so it runs ONCE, into a template repo, and every
// test copies that repo (the embedded Dolt database is plain files; a copy is
// an independent database). `--skip-hooks` keeps bd off core.hooksPath: who
// owns the hooks path is the hooks lane's question, not this layer's.
//
// A test that needs bd skips, saying so, when bd is not on the PATH. The two
// tests about a MISSING prerequisite need no bd and always run.
import './lib/home.js';
import { BD_ON, bdSkip } from './lib/bd.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { before, test } from 'node:test';
import { bdEnv } from './lib/home.js';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'repo-gates.js');

/** The shell's environment minus everything that would point bd or git at
 *  another repository, or decide an installer constant. */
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
const bd = (cwd, ...args) => execFileSync('bd', args, { cwd, encoding: 'utf8', env: cleanEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
const run = (cwd, cmd, args, env = {}) => {
	const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', env: cleanEnv(env) });
	return { status: r.status, out: r.stdout + r.stderr, stdout: r.stdout };
};
const init = (cwd, args = [], env = {}) => run(cwd, process.execPath, [CLI, 'init', ...args], env);
const node = (cwd, script, ...args) => run(cwd, process.execPath, [script, ...args]);
const commitAll = (cwd, msg) => {
	git(cwd, 'add', '-A');
	git(cwd, 'commit', '-q', '-m', msg);
};


/** PATH with every directory that holds a `bd` taken out. */
const pathWithoutBd = () =>
	(process.env.PATH ?? '')
		.split(delimiter)
		.filter((d) => d && !existsSync(join(d, 'bd')))
		.join(delimiter);

/** A plain JS repo with one commit; no bd, no .beads. */
function plainRepo() {
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-board-'));
	writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'fx', version: '1.0.0', scripts: { test: 'echo ok' } }));
	writeFileSync(join(dir, '.gitignore'), 'node_modules\n');
	git(dir, 'init', '-q', '-b', 'main');
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	commitAll(dir, 'before the install');
	return dir;
}

let template = null;
before(() => {
	if (!BD_ON) return;
	template = plainRepo();
	bd(template, 'init', '--prefix', 'tst', '--skip-hooks', '--non-interactive', '--quiet');
	if (git(template, 'status', '--porcelain')) commitAll(template, 'bd init');
});

/** A copy of the bd-initialised template: an independent repo and database. */
function bdRepo() {
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-board-bd-'));
	cpSync(template, dir, { recursive: true });
	return dir;
}

/** bd-initialised, board layer installed (--with-board) and committed, on main. */
function installed(args = []) {
	const dir = bdRepo();
	const r = init(dir, ['--with-board', ...args]);
	assert.equal(r.status, 0, r.out);
	commitAll(dir, 'install repo-gates');
	return { dir, out: r.out };
}

const CELLS = { 'board.what': 'a measured gap', 'board.default': 'leave it', 'board.cost': 'it stays' };
/** Create a board row; returns its id. */
function boardRow(dir, condition) {
	const meta = JSON.stringify({ ...CELLS, 'board.condition': condition });
	const out = bd(dir, 'create', '--title', 'row', '--labels', 'board', '--metadata', meta, '--json');
	return JSON.parse(out).id;
}
const setCondition = (dir, id, condition) =>
	bd(dir, 'update', id, '--metadata', JSON.stringify({ 'board.condition': condition }));
/** Sync the snapshot from bd and commit it, as the main branch does. */
function sync(dir, msg = 'board sync') {
	const w = node(dir, 'scripts/board-sync.mjs', '--write');
	assert.equal(w.status, 0, w.out);
	if (git(dir, 'status', '--porcelain')) commitAll(dir, msg);
}
/** Raise the board baseline to the current board and commit it. */
function raise(dir) {
	const w = node(dir, 'scripts/check-parked-items.mjs', '--write', '--raise-baseline');
	assert.equal(w.status, 0, w.out);
	commitAll(dir, 'raise the board baseline');
}

const LAYER_FILES = [
	'scripts/board-sync.mjs',
	'scripts/check-parked-items.mjs',
	'scripts/lib/board.mjs',
	'scripts/lib/parked-evaluate.mjs',
	'scripts/lib/parked-selfcheck.mjs',
	'scripts/board-baseline.json',
	'docs/board.jsonl',
	'docs/PARKED.md',
];

/** The installed gate set's NAMES line. */
const namesLine = (gatesSh) => /^NAMES=\(.*\)$/m.exec(gatesSh)[0];

// ------------------------------------------------------- no prerequisite ---

test('board layer: no .beads directory — nothing of the layer is written, and the note says why', () => {
	const dir = plainRepo();
	const r = init(dir);
	assert.equal(r.status, 0, r.out);
	for (const f of LAYER_FILES) assert.ok(!existsSync(join(dir, f)), `${f} must not be written`);
	assert.match(r.out, /board: not installed \(.*there is no \.beads directory.*\); --with-board adds it once that is fixed/s);
	const gates = readFileSync(join(dir, 'scripts/gates.sh'), 'utf8');
	assert.doesNotMatch(namesLine(gates), /board-sync|parked-items/);
	assert.match(gates, /^CI_SKIP_NAMES=\(\)$/m, 'no layer skip, so the pair stays empty');
});

test('board layer: bd not on the PATH — nothing of the layer is written, and the note says why', () => {
	const dir = plainRepo();
	mkdirSync(join(dir, '.beads'));
	const r = init(dir, [], { PATH: pathWithoutBd() });
	assert.equal(r.status, 0, r.out);
	for (const f of LAYER_FILES) assert.ok(!existsSync(join(dir, f)), `${f} must not be written`);
	assert.match(r.out, /board: not installed \(`bd` is not on the PATH\); --with-board adds it once that is fixed/);
	assert.doesNotMatch(r.out, /no \.beads directory/, 'only what is missing is named');
	assert.doesNotMatch(namesLine(readFileSync(join(dir, 'scripts/gates.sh'), 'utf8')), /board-sync|parked-items/);
});

test('board layer: without it, LANES.md keeps its in-file tables and no layer marker', () => {
	const dir = plainRepo();
	assert.equal(init(dir, ['--with-lanes']).status, 0);
	const lanes = readFileSync(join(dir, 'LANES.md'), 'utf8');
	assert.match(lanes, /\| lane \| question \| default on silence \|/);
	assert.doesNotMatch(lanes, /Open work lives in `bd`/);
	assert.doesNotMatch(lanes, /repo-gates:/);
});

// ------------------------------------------------------------- installed ---

test('board layer: install lands the files, the two gates, the CI skip, and a green gate run', { skip: bdSkip() }, () => {
	const { dir, out } = installed(['--with-lanes']);
	for (const f of LAYER_FILES) assert.ok(existsSync(join(dir, f)), `${f} must be written`);
	assert.equal(readFileSync(join(dir, 'docs/board.jsonl'), 'utf8'), '', 'the snapshot ships empty');
	assert.match(out, /Board layer: open work is bd issues/);

	const gatesSh = readFileSync(join(dir, 'scripts/gates.sh'), 'utf8');
	assert.match(gatesSh, /^NAMES=\(.*\bboard-sync parked-items\b.*\bbaseline-commits\b/m);
	assert.match(gatesSh, /^CI_SKIP_NAMES=\(board-sync\)$/m);
	assert.match(gatesSh, /^CI_SKIP_WHY=\(\n\t"compares the tracked board snapshot/m);
	assert.doesNotMatch(readFileSync(join(dir, 'scripts/check-parked-items.mjs'), 'utf8'), /@@/);
	assert.match(readFileSync(join(dir, 'scripts/lib/board.mjs'), 'utf8'), /^export const MAIN_BRANCH = 'main';$/m);

	const lanes = readFileSync(join(dir, 'LANES.md'), 'utf8');
	assert.match(lanes, /Open work does not live in\nthis file\*\*: it lives in `bd`.*docs\/PARKED\.md/s, 'LANES.md keeps a pointer');
	assert.doesNotMatch(lanes, /## Open work lives in `bd`/, 'the rules themselves live in docs/PARKED.md');
	const parked = readFileSync(join(dir, 'docs/PARKED.md'), 'utf8');
	assert.match(parked, /## The board: open work lives in `bd`/);
	assert.match(parked, /### Board writes happen on the main branch only/);
	assert.doesNotMatch(lanes, /\| lane \| question \|/, 'the in-file Needs a human table goes');
	assert.doesNotMatch(lanes, /repo-gates:/);

	const skips = node(dir, 'scripts/check-ci-skips.mjs');
	assert.equal(skips.status, 0, `ci-skips must stay green with the board scripts installed:\n${skips.out}`);

	const g = run(dir, 'bash', ['scripts/gates.sh']);
	assert.equal(g.status, 0, g.out);
	assert.match(g.out, /board-sync\s+ok/);
	assert.match(g.out, /parked-items\s+skip .*nothing to hold yet/, 'an empty unseeded board is a skip, never ok');

	const ci = run(dir, 'bash', ['scripts/gates.sh', '--ci']);
	assert.equal(ci.status, 0, ci.out);
	assert.match(ci.out, /board-sync\s+skip \(ci\) — compares the tracked board snapshot/);
	assert.match(ci.out, /parked-items\s+skip/);
});

test('parked-items on a host with a suppression file reads ok, having measured the file and the canary, not skip', { skip: bdSkip() }, () => {
	const dir = bdRepo();
	writeFileSync(join(dir, 'biome.json'), '{}\n');
	commitAll(dir, 'a lint config the installer lists');
	const r = init(dir, ['--with-board']);
	assert.equal(r.status, 0, r.out);
	commitAll(dir, 'install repo-gates');
	assert.match(readFileSync(join(dir, 'scripts/check-parked-items.mjs'), 'utf8'), /SUPPRESSION_FILES = \[[^\]]*"biome\.json"/);

	const p = node(dir, 'scripts/check-parked-items.mjs');
	assert.equal(p.status, 0, p.out);
	assert.doesNotMatch(p.out, /SKIP:/, 'a suppression file was scanned: that is not "nothing to hold"');
	assert.match(p.out, /ok {2}1 parked item\(s\): 1 pending, 0 human/, 'it measured the canary');
	assert.match(p.out, /ok {2}0 open board rows, was 0; 0 carry no condition, was 0\./, 'it measured the empty board');

	const g = run(dir, 'bash', ['scripts/gates.sh']);
	assert.equal(g.status, 0, g.out);
	assert.match(g.out, /parked-items\s+ok/);
	assert.doesNotMatch(g.out, /parked-items\s+skip/);
});

test('board-sync inversion: a bd row the snapshot lacks is red on main; green after --write', { skip: bdSkip() }, () => {
	const { dir } = installed();
	assert.equal(node(dir, 'scripts/board-sync.mjs').status, 0, 'green before the plant');

	const id = boardRow(dir, 'after:2099-01-01');
	const red = node(dir, 'scripts/board-sync.mjs');
	assert.equal(red.status, 1, red.out);
	assert.match(red.out, /docs\/board\.jsonl is STALE against bd on main, where this is the deciding run/);
	assert.match(red.out, new RegExp(`in bd, not in the snapshot \\(1\\): ${id}`));

	// The same lag on a lane branch is not this lane's to commit: a BYPASS row.
	git(dir, 'checkout', '-q', '-b', 'lane/x');
	const lane = node(dir, 'scripts/board-sync.mjs');
	assert.equal(lane.status, 0, lane.out);
	assert.match(lane.stdout.trim().split('\n').at(-1), /^BYPASS: docs\/board\.jsonl stale against bd on `lane\/x`/);
	const refused = node(dir, 'scripts/board-sync.mjs', '--write');
	assert.equal(refused.status, 1);
	assert.match(refused.out, /board-sync --write: refused on `lane\/x` — the board is written on main only/);
	git(dir, 'checkout', '-q', 'main');

	const w = node(dir, 'scripts/board-sync.mjs', '--write');
	assert.equal(w.status, 0, w.out);
	assert.match(w.out, /wrote docs\/board\.jsonl: 1 open board row\(s\) from bd/);
	const green = node(dir, 'scripts/board-sync.mjs');
	assert.equal(green.status, 0, green.out);
	assert.match(green.out, /ok {2}docs\/board\.jsonl matches bd: 1 open board row\(s\)/);
});

test('parked-items inversion: a board row with no condition is red with the gate message; green once it has one', { skip: bdSkip() }, () => {
	const { dir } = installed();
	const id = boardRow(dir, 'after:2099-01-01');
	sync(dir);
	const grown = node(dir, 'scripts/check-parked-items.mjs');
	assert.equal(grown.status, 1, 'the first row is a raise');
	assert.match(grown.out, /has GROWN — 1 open rows, baseline 0/);
	raise(dir);
	const seeded = node(dir, 'scripts/check-parked-items.mjs');
	assert.equal(seeded.status, 0, seeded.out);
	assert.match(seeded.out, /ok {2}1 open board rows, was 1; 0 carry no condition, was 0/);
	assert.doesNotMatch(seeded.out, /SKIP:/, 'a board with a row was measured');

	setCondition(dir, id, '');
	sync(dir, 'plant: a row with no condition');
	const red = node(dir, 'scripts/check-parked-items.mjs');
	assert.equal(red.status, 1, red.out);
	assert.match(red.out, /gained a row with NO CONDITION — 1, baseline 0/);
	assert.match(red.out, new RegExp(`docs/board\\.jsonl ${id} {2}NO board\\.condition: a measured gap`));

	setCondition(dir, id, 'after:2099-01-01');
	sync(dir, 'remove the plant');
	const green = node(dir, 'scripts/check-parked-items.mjs');
	assert.equal(green.status, 0, green.out);
});

test('parked-items: a ripe board condition is reported as ripe, by row id', { skip: bdSkip() }, () => {
	const { dir } = installed();
	const id = boardRow(dir, 'after:2000-01-01');
	sync(dir);
	raise(dir);
	const r = node(dir, 'scripts/check-parked-items.mjs');
	assert.equal(r.status, 1, r.out);
	assert.match(r.out, new RegExp(`docs/board\\.jsonl ${id} {2}board condition SATISFIED`));
	assert.match(r.out, /checked: today is \d{4}-\d{2}-\d{2}, condition date 2000-01-01/);
	assert.match(r.out, /close the row \(bd close <id>/, 'on main the advice is to close it in bd');
});

test('parked-items: a tool-backed condition on a host without the tool fails closed, by name', { skip: bdSkip() }, () => {
	const { dir } = installed();
	writeFileSync(join(dir, 'NOTES.md'), 'PARKED[biome-quiet:lint/suspicious/noDebugger|src] the debugger suppression\n');
	writeFileSync(join(dir, 'OTHER.md'), 'PARKED[oxlint-quiet:no-debugger|src] the oxlint override\n');
	commitAll(dir, 'two tool-backed markers');
	const r = node(dir, 'scripts/check-parked-items.mjs');
	assert.equal(r.status, 1, r.out);
	assert.match(r.out, /NOTES\.md:1 {2}condition NOT EVALUABLE/);
	assert.match(r.out, /biome-quiet asks biome, and this repo has none installed/);
	assert.match(r.out, /oxlint-quiet asks oxlint, and this repo has none installed/);
	assert.doesNotMatch(r.out, /\n\s+at /, 'a reason, not a stack trace');
});

test('board-sync: a host whose trunk is master writes its board there (MAIN_BRANCH, not a hardcoded main)', { skip: bdSkip() }, () => {
	const dir = bdRepo();
	git(dir, 'branch', '-m', 'main', 'master');
	assert.equal(init(dir, ['--with-board']).status, 0);
	commitAll(dir, 'install repo-gates');
	assert.match(readFileSync(join(dir, 'scripts/lib/board.mjs'), 'utf8'), /^export const MAIN_BRANCH = 'master';$/m);
	// Installed without --with-lanes: no file of the layer may cite LANES.md, which is not here.
	assert.ok(!existsSync(join(dir, 'LANES.md')));
	for (const f of LAYER_FILES) assert.doesNotMatch(readFileSync(join(dir, f), 'utf8'), /LANES\.md/, `${f} cites LANES.md`);
	boardRow(dir, 'after:2099-01-01');
	const stale = node(dir, 'scripts/board-sync.mjs');
	assert.equal(stale.status, 1, 'master is the deciding branch here, so a stale snapshot is red');
	assert.match(stale.out, /STALE against bd on master, where this is the deciding run/);
	const w = node(dir, 'scripts/board-sync.mjs', '--write');
	assert.equal(w.status, 0, w.out);
	assert.match(w.out, /wrote docs\/board\.jsonl: 1 open board row\(s\)/);
});

test('parked-items self-check: an evaluator without --full-history is BROKEN, not quietly blind', { skip: bdSkip() }, () => {
	const { dir } = installed();
	const lib = join(dir, 'scripts/lib/parked-evaluate.mjs');
	const src = readFileSync(lib, 'utf8');
	assert.ok(src.includes("'--full-history', "), 'the flag under test is where this test expects it');
	writeFileSync(lib, src.replace("'--full-history', ", ''));
	const red = node(dir, 'scripts/check-parked-items.mjs');
	assert.equal(red.status, 1, red.out);
	assert.match(red.out, /check-parked-items is BROKEN — its own self-check failed/);
	assert.match(red.out, /everTracked has lost --full-history/);
	writeFileSync(lib, src);
	assert.equal(node(dir, 'scripts/check-parked-items.mjs').status, 0);
});

test('board layer on a host whose core.hooksPath bd owns: bd\'s hooks are left byte-for-byte and the board gates run green', { skip: bdSkip() }, () => {
	const dir = bdRepo();
	bd(dir, 'hooks', 'install', '--beads');
	assert.match(git(dir, 'config', '--get', 'core.hooksPath'), /\.beads\/hooks$/, 'bd owns the hooks path');
	const hooksDir = join(dir, '.beads/hooks');
	const bdOwn = Object.fromEntries(readdirSync(hooksDir).map((f) => [f, readFileSync(join(hooksDir, f), 'utf8')]));
	assert.ok(Object.keys(bdOwn).includes('pre-commit'), 'bd wrote its shims');
	if (git(dir, 'status', '--porcelain')) commitAll(dir, 'bd hooks');

	const r = init(dir, ['--with-board']);
	assert.equal(r.status, 0, r.out);
	assert.match(r.out, /bd owns core\.hooksPath/);
	for (const f of LAYER_FILES) assert.ok(existsSync(join(dir, f)), `${f} must be written`);
	for (const [f, bytes] of Object.entries(bdOwn)) assert.equal(readFileSync(join(hooksDir, f), 'utf8'), bytes, `bd's ${f} changed`);

	commitAll(dir, 'install repo-gates'); // through bd's pre-commit shim
	const g = run(dir, 'bash', ['scripts/gates.sh', '--no-stamp']);
	assert.equal(g.status, 0, g.out);
	assert.match(g.out, /board-sync\s+ok/);
	assert.match(g.out, /parked-items\s+skip/);
});

test('baseline-commits inversion on a board host without drift: a review-undone stamp dissolved by a squash merge is red; a re-stamp is green', { skip: bdSkip() }, () => {
	// The prove.md plant for a host that has no breakpoints baseline (the drift layer): the board layer's own ratchet.
	const { dir } = installed();
	assert.ok(!existsSync(join(dir, 'scripts/breakpoint-baseline.json')), 'no drift layer here');
	git(dir, 'checkout', '-q', '-b', 'feature');
	git(dir, 'commit', '-q', '--allow-empty', '-m', 'measure here');
	const seed = node(dir, 'scripts/check-review-undone.mjs', '--write', '--raise-baseline');
	assert.equal(seed.status, 0, seed.out);
	commitAll(dir, 'seed the review-undone baseline');
	git(dir, 'checkout', '-q', 'main');
	git(dir, 'merge', '-q', '--squash', 'feature');
	git(dir, 'commit', '-qm', 'feature (squashed)');
	const red = node(dir, 'scripts/check-baseline-commits.mjs');
	assert.equal(red.status, 1, red.out);
	assert.match(red.out, /review-undone-baseline\.json baselineCommit = [0-9a-f]+ — EXISTS but is NOT REACHABLE from HEAD/);
	const restamp = node(dir, 'scripts/check-review-undone.mjs', '--write');
	assert.equal(restamp.status, 0, restamp.out);
	commitAll(dir, 're-stamp on the merged tree');
	const green = node(dir, 'scripts/check-baseline-commits.mjs');
	assert.equal(green.status, 0, green.out);
});
