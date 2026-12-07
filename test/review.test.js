// The board layer's report gates, end to end in scratch repos with a real `bd`:
// review-undone (scripts/check-review-undone.mjs, a gate row AND the
// pre-merge-commit job) and lane-pending (scripts/check-lane-pending.mjs).
//
// As in test/board.test.js, `bd init` runs ONCE into a template repo and every
// test copies it. The merge-hook test also needs a real lefthook, borrowed
// read-only from repo-gates' own node_modules as test/hooks.test.js does;
// each test that needs a missing tool skips, saying which.
import './lib/home.js';
import { BD_ON, bdSkip } from './lib/bd.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { before, test } from 'node:test';
import { borrow } from './lib/borrow.js';
import { bdEnv } from './lib/home.js';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'repo-gates.js');

/** The shell's environment minus everything that would point bd or git at
 *  another repository, or decide an installer constant. */
const cleanEnv = (extra = {}) => {
	const env = { ...bdEnv(), BD_NON_INTERACTIVE: '1' };
	for (const k of Object.keys(env)) {
		if (/^(BEADS_|BD_ACTOR$|BOARD_SYNC_|GIT_DIR$|GIT_WORK_TREE$|GIT_INDEX_FILE$|GITHEAD_)/.test(k)) delete env[k];
	}
	delete env.HOOK_RECEIPTS_CUTOFF;
	delete env.PUBLISHED_REF;
	return { ...env, ...extra };
};
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: cleanEnv() }).trim();
/** git with every hook switched off: fixture plumbing, never the thing under test. */
const gitq = (cwd, ...args) => git(cwd, '-c', 'core.hooksPath=/dev/null', ...args);
const bd = (cwd, ...args) => execFileSync('bd', args, { cwd, encoding: 'utf8', env: cleanEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
const run = (cwd, cmd, args, env = {}) => {
	const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', env: cleanEnv(env) });
	return { status: r.status, out: r.stdout + r.stderr, stdout: r.stdout };
};
const init = (cwd, args = []) => run(cwd, process.execPath, [CLI, 'init', ...args]);
const node = (cwd, script, ...args) => run(cwd, process.execPath, [script, ...args]);
const lastLine = (s) => s.trim().split('\n').at(-1);
/** Stage the named paths (never -A) and commit with hooks off. */
const commitPaths = (cwd, msg, ...paths) => {
	gitq(cwd, 'add', '--', ...paths);
	gitq(cwd, 'commit', '-q', '-m', msg);
};
const commitTracked = (cwd, msg) => {
	gitq(cwd, 'add', '-A');
	gitq(cwd, 'commit', '-q', '-m', msg);
};

const { dir: UPSTREAM_MODULES, skip: NO_LEFTHOOK } = borrow(['lefthook/bin/index.js']);

function plainRepo(pkg = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-review-'));
	writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'fx', version: '1.0.0', scripts: { test: 'echo ok' }, ...pkg }));
	writeFileSync(join(dir, '.gitignore'), 'node_modules\n');
	gitq(dir, 'init', '-q', '-b', 'main');
	gitq(dir, 'config', 'user.email', 'test');
	gitq(dir, 'config', 'user.name', 't');
	commitTracked(dir, 'before the install');
	return dir;
}

let template = null;
before(() => {
	if (!BD_ON) return;
	template = plainRepo();
	bd(template, 'init', '--prefix', 'tst', '--skip-hooks', '--non-interactive', '--quiet');
	if (git(template, 'status', '--porcelain')) commitTracked(template, 'bd init');
});

function bdRepo() {
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-review-bd-'));
	cpSync(template, dir, { recursive: true });
	return dir;
}

/** bd-initialised, board layer installed and committed, on main. */
function installed() {
	const dir = bdRepo();
	const r = init(dir, ['--with-board']);
	assert.equal(r.status, 0, r.out);
	commitTracked(dir, 'install repo-gates');
	return { dir, out: r.out };
}

const write = (dir, rel, text) => {
	mkdirSync(dirname(join(dir, rel)), { recursive: true });
	writeFileSync(join(dir, rel), text);
};
const REPORT = 'docs/reviews/cache-review.md';
const report = (item) => `# Review of the cache lane\n\nWhat was checked.\n\n## Left undone\n\n- ${item}\n`;

const LAYER_FILES = ['scripts/check-review-undone.mjs', 'scripts/check-lane-pending.mjs', 'scripts/review-undone-baseline.json', 'scripts/lib/md-fence.mjs', 'scripts/lib/git-reachable.mjs'];
const namesLine = (gatesSh) => /^NAMES=\(.*\)$/m.exec(gatesSh)[0];

// ------------------------------------------------------- no prerequisite ---

test('review gates: without the board layer, neither script nor row nor merge job is installed', () => {
	const dir = plainRepo({ devDependencies: { '@biomejs/biome': '^2.0.0' } });
	const r = init(dir);
	assert.equal(r.status, 0, r.out);
	for (const f of LAYER_FILES.slice(0, 3)) assert.ok(!existsSync(join(dir, f)), `${f} must not be written`);
	assert.doesNotMatch(namesLine(readFileSync(join(dir, 'scripts/gates.sh'), 'utf8')), /review-undone|lane-pending/);
	const yml = readFileSync(join(dir, 'lefthook.yml'), 'utf8');
	assert.match(yml, /^pre-merge-commit:\n[\s\S]*?\n {4}lint:\n/m, 'the lint job is still there');
	assert.doesNotMatch(yml, /review-undone/);
});

// ------------------------------------------------------------- installed ---

test('review gates: the layer lands both scripts, their rows after parked-items, the merge job, and two SKIP rows', { skip: bdSkip() }, () => {
	const { dir, out } = installed();
	for (const f of LAYER_FILES) assert.ok(existsSync(join(dir, f)), `${f} must be written`);
	for (const f of LAYER_FILES) assert.doesNotMatch(readFileSync(join(dir, f), 'utf8'), /@@[A-Z_]+@@/, `${f} has an unfilled token`);
	assert.match(out, /review-undone and lane-pending read docs\/reviews\/ and docs\/lanes\//);
	// Installed without --with-lanes: nothing here may cite LANES.md, which is not here.
	assert.ok(!existsSync(join(dir, 'LANES.md')));
	for (const f of LAYER_FILES) assert.doesNotMatch(readFileSync(join(dir, f), 'utf8'), /LANES\.md/, `${f} cites LANES.md`);

	const baseline = JSON.parse(readFileSync(join(dir, 'scripts/review-undone-baseline.json'), 'utf8'));
	assert.deepEqual([baseline.perFile, baseline.boardCapacityDismissals, baseline.baselineTotal, baseline.baselineCommit], [{}, {}, 0, null], 'ships empty and unseeded');

	const gatesSh = readFileSync(join(dir, 'scripts/gates.sh'), 'utf8');
	assert.match(namesLine(gatesSh), /\bboard-sync parked-items review-undone lane-pending\b/);
	assert.match(gatesSh, /^CI_SKIP_NAMES=\(board-sync\)$/m, 'neither is a CI skip: both are tree reads');
	assert.match(gatesSh, /\t"node scripts\/check-review-undone\.mjs"\n\t"node scripts\/check-lane-pending\.mjs"/);

	const yml = readFileSync(join(dir, 'lefthook.yml'), 'utf8');
	assert.match(yml, /^pre-merge-commit:\n[\s\S]*?\n {2}commands:\n[\s\S]*?\n {4}review-undone:\n {6}run: node scripts\/check-review-undone\.mjs\n/m);
	assert.doesNotMatch(yml, /\n {4}lint:\n/, 'no linter here, so no lint job');
	assert.match(out, /No linter detected, and lefthook is not a dependency, so no pre-merge-commit hook runs\n\s+\(the one in lefthook\.yml would lint NOTHING: it runs only review-undone\)/);

	const skips = node(dir, 'scripts/check-ci-skips.mjs');
	assert.equal(skips.status, 0, `ci-skips must stay green with both scripts installed:\n${skips.out}`);

	// No report anywhere: each gate measured nothing, and says so.
	const ru = node(dir, 'scripts/check-review-undone.mjs');
	assert.equal(ru.status, 0, ru.out);
	assert.match(lastLine(ru.stdout), /^SKIP: git tracks no \.md file under docs\/reviews or docs\/lanes/);
	const lp = node(dir, 'scripts/check-lane-pending.mjs');
	assert.equal(lp.status, 0, lp.out);
	assert.match(lastLine(lp.stdout), /^SKIP: no docs\/lanes\/ directory/);
	// An empty, tracked-nothing docs/lanes is the same skip, worded for it.
	mkdirSync(join(dir, 'docs/lanes'));
	write(dir, 'docs/lanes/scratch.md', 'untracked: PENDING\n');
	const untracked = node(dir, 'scripts/check-lane-pending.mjs');
	assert.equal(untracked.status, 0, untracked.out);
	assert.match(lastLine(untracked.stdout), /^SKIP: git tracks no \.md file under docs\/lanes\//, 'an untracked file is a non-event');

	const g = run(dir, 'bash', ['scripts/gates.sh', '--no-stamp']);
	assert.equal(g.status, 0, g.out);
	assert.match(g.out, /review-undone\s+skip .*git tracks no \.md file/);
	assert.match(g.out, /lane-pending\s+skip .*git tracks no \.md file under docs\/lanes/);
	const ci = run(dir, 'bash', ['scripts/gates.sh', '--ci']);
	assert.equal(ci.status, 0, ci.out);
	assert.match(ci.out, /review-undone\s+skip\s+\d+s\s+— git tracks/, 'runs in CI, and skips for its own reason, not (ci)');
});

test('review gates: a host with its own pre-merge-commit block keeps it, and is told the exact lines and the gap until they are added', { skip: bdSkip() }, () => {
	const dir = bdRepo();
	const own = 'pre-merge-commit:\n  commands:\n    mine:\n      run: echo mine\n';
	write(dir, 'lefthook.yml', own);
	commitPaths(dir, 'the host has its own merge hook', 'lefthook.yml');

	const r = init(dir, ['--with-board']);
	assert.equal(r.status, 0, r.out);
	const yml = readFileSync(join(dir, 'lefthook.yml'), 'utf8');
	assert.ok(yml.startsWith(own), 'the host block is kept byte-for-byte');
	assert.doesNotMatch(yml, /review-undone/, 'nothing is written into it');
	assert.match(
		r.out,
		/lefthook\.yml has its own pre-merge-commit block, so review-undone is NOT in it\. Add\n\s+these two lines under that block's `commands:`, as printed \(the job at four spaces\):\n {4}review-undone:\n {6}run: node scripts\/check-review-undone\.mjs\n\s+Until they are added, an undone review item is caught by the gate run \(the\n\s+review-undone row\), but NOT at merge time: a merge can land it\./,
	);

	// Once the host has added the lines, a re-run says nothing about it.
	write(dir, 'lefthook.yml', yml.replace('      run: echo mine\n', '      run: echo mine\n    review-undone:\n      run: node scripts/check-review-undone.mjs\n'));
	const again = init(dir);
	assert.equal(again.status, 0, again.out);
	assert.doesNotMatch(again.out, /review-undone is NOT in it/);

	// And no board layer, no note.
	const plain = plainRepo();
	write(plain, 'lefthook.yml', own);
	commitPaths(plain, 'own merge hook', 'lefthook.yml');
	assert.doesNotMatch(init(plain).out, /review-undone is NOT in it/);
});

test('review-undone inversion: an undone item merged into main is red with the gate message; green once boarded', { skip: bdSkip() }, () => {
	const { dir } = installed();
	gitq(dir, 'checkout', '-q', '-b', 'lane/cache');
	write(dir, REPORT, report('The cache is never evicted under memory pressure.'));
	commitPaths(dir, 'the cache lane report', REPORT);
	gitq(dir, 'checkout', '-q', 'main');
	gitq(dir, 'merge', '-q', '--no-ff', '-m', 'merge lane/cache', 'lane/cache');

	const red = node(dir, 'scripts/check-review-undone.mjs');
	assert.equal(red.status, 1, red.out);
	assert.match(red.out, /UNDISPOSED {2}docs\/reviews\/cache-review\.md {2}1 item\(s\), and the baseline does not carry this file/);
	assert.match(red.out, /docs\/reviews\/cache-review\.md:7 {2}UNDISPOSED undone item\n {2}says: {2}The cache is never evicted/);
	assert.match(red.out, /check-review-undone FAILED/);
	assert.match(run(dir, 'bash', ['scripts/gates.sh', '--no-stamp']).out, /gates FAILED at 'review-undone'/);

	// A board claim for a row that is not on the board is still red, by name.
	const PHRASE = 'the cache is never evicted under memory pressure';
	write(dir, REPORT, report(`The cache is never evicted under memory pressure. -> board: "${PHRASE}"`));
	commitPaths(dir, 'claim it is on the board', REPORT);
	const unboarded = node(dir, 'scripts/check-review-undone.mjs');
	assert.equal(unboarded.status, 1, unboarded.out);
	assert.match(unboarded.out, /claimed TRANSCRIBED, but the phrase does not identify a row/);
	assert.match(unboarded.out, /Board writes are made on main only/);

	// Discharged the way the script defines: the row is on the board, and the
	// phrase is in exactly one of its cells.
	const meta = { 'board.what': `${PHRASE}: entries outlive the session`, 'board.default': 'leave it', 'board.cost': 'memory grows', 'board.condition': 'after:2099-01-01' };
	bd(dir, 'create', '--title', 'cache eviction', '--labels', 'board', '--metadata', JSON.stringify(meta), '--json');
	assert.equal(node(dir, 'scripts/board-sync.mjs', '--write').status, 0);
	commitPaths(dir, 'board the cache row', 'docs/board.jsonl');
	const green = node(dir, 'scripts/check-review-undone.mjs');
	assert.equal(green.status, 0, green.out);
	assert.match(lastLine(green.stdout), /^review-undone: 1 undone item\(s\) across 1 report\(s\) in docs\/reviews, docs\/lanes; 0 undisposed/);
	assert.doesNotMatch(green.out, /SKIP:/, 'a report was read');

	// The other two dispositions, and the one dismissal reason the gate refuses.
	write(dir, REPORT, report('Eviction. -> dismissed: the cache is bounded by the process lifetime'));
	commitPaths(dir, 'dismissed', REPORT);
	assert.equal(node(dir, 'scripts/check-review-undone.mjs').status, 0);
	write(dir, REPORT, report('Eviction. -> dismissed: the board is down-only, so no row'));
	commitPaths(dir, 'a banned reason', REPORT);
	const capacity = node(dir, 'scripts/check-review-undone.mjs');
	assert.equal(capacity.status, 1, capacity.out);
	assert.match(capacity.out, /BANNED REASON {2}docs\/reviews\/cache-review\.md/);
	assert.match(capacity.out, /grounds: “board is down-only”/);
	write(dir, REPORT, report(`Eviction. -> fixed: ${git(dir, 'rev-parse', '--short', 'HEAD~1')} the dismissal commit`));
	commitPaths(dir, 'fixed at a reachable sha', REPORT);
	assert.equal(node(dir, 'scripts/check-review-undone.mjs').status, 0);
});

test('lane-pending inversion: a PENDING marker in a tracked lane doc is red; green once the number is written', { skip: bdSkip() }, () => {
	const { dir } = installed();
	const LANE = 'docs/lanes/sweep/report.md';
	write(dir, LANE, '# Sweep\n\n## Runtime\n\nruntime: PENDING\n');
	commitPaths(dir, 'a lane report with a placeholder', LANE);
	const red = node(dir, 'scripts/check-lane-pending.mjs');
	assert.equal(red.status, 1, red.out);
	assert.match(red.out, /docs\/lanes\/sweep\/report\.md:5 {2}unfilled-claim marker PENDING\n {2}says: {2}runtime: PENDING/);
	assert.match(red.out, /check-lane-pending FAILED — 1 site\(s\) across 1 lane doc\(s\)\./);

	// Quoted inside a fence it is a quotation, not a placeholder.
	write(dir, LANE, '# Sweep\n\n## Runtime\n\nruntime: 38 s (median of 5)\n\nThe gate refused the first draft:\n\n```\nruntime: PENDING\n```\n');
	commitPaths(dir, 'write the number', LANE);
	const green = node(dir, 'scripts/check-lane-pending.mjs');
	assert.equal(green.status, 0, green.out);
	assert.match(lastLine(green.stdout), /^ok {2}1 tracked lane doc\(s\) under docs\/lanes\/ \(all depths\), no unfilled-claim markers/);
});

// --------------------------------------------- the real pre-merge-commit ---

test(
	'pre-merge-commit on a bd host (bd owns core.hooksPath, lefthook behind it): a merge landing an undone item is refused; a fix on the incoming branch merges',
	{ skip: bdSkip(NO_LEFTHOOK) },
	() => {
		const dir = bdRepo();
		bd(dir, 'hooks', 'install', '--beads');
		assert.match(git(dir, 'config', '--get', 'core.hooksPath'), /\.beads\/hooks$/, 'bd owns the hooks path');
		const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
		pkg.devDependencies = { lefthook: '^2.0.0' };
		writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg));
		mkdirSync(join(dir, 'node_modules/.bin'), { recursive: true });
		symlinkSync(join(UPSTREAM_MODULES, 'lefthook'), join(dir, 'node_modules/lefthook'));
		symlinkSync('../lefthook/bin/index.js', join(dir, 'node_modules/.bin/lefthook'));
		commitTracked(dir, 'host: lefthook, bd hooks');

		const r = init(dir, ['--with-board']);
		assert.equal(r.status, 0, r.out);
		assert.match(r.out, /\+ \.beads\/hooks\/pre-merge-commit \(lefthook pre-merge-commit\)/, 'bd has no pre-merge-commit shim: ours is the hook itself');
		git(dir, 'add', '-A');
		const c = run(dir, 'git', ['commit', '-q', '-m', 'install repo-gates']);
		assert.equal(c.status, 0, c.out);

		/** Commit `item` as the report on a new branch off main, add one commit to
		 *  main so the merge is a real three-way merge, then merge through the hooks. */
		let n = 0;
		const mergeReport = (item, { extraSideCommit = false } = {}) => {
			const side = `lane/r${++n}`;
			gitq(dir, 'checkout', '-q', '-b', side, 'main');
			let fix = null;
			if (extraSideCommit) {
				write(dir, `fix${n}.txt`, 'the fix\n');
				commitPaths(dir, 'the fix', `fix${n}.txt`);
				fix = git(dir, 'rev-parse', 'HEAD');
			}
			write(dir, REPORT, report(item(fix)));
			commitPaths(dir, 'the report', REPORT);
			gitq(dir, 'checkout', '-q', 'main');
			write(dir, `main${n}.txt`, 'main moves\n');
			commitPaths(dir, 'main moves', `main${n}.txt`);
			const before = git(dir, 'rev-parse', 'HEAD');
			const m = run(dir, 'git', ['merge', '--no-ff', '-m', `merge ${side}`, side]);
			const parents = git(dir, 'rev-list', '--parents', '-n', '1', 'HEAD').split(' ').length - 1;
			if (m.status !== 0) gitq(dir, 'merge', '--abort');
			return { m, parents, before, after: git(dir, 'rev-parse', 'HEAD'), fix };
		};

		const refused = mergeReport(() => 'The cache is never evicted under memory pressure.');
		assert.notEqual(refused.m.status, 0, refused.m.out);
		assert.match(refused.m.out, /review-undone/);
		assert.match(refused.m.out, /docs\/reviews\/cache-review\.md:7 {2}UNDISPOSED undone item/);
		assert.equal(refused.after, refused.before, 'no merge commit was made');

		// The MERGE arm: the cited fix is reachable only from the incoming parent.
		// git writes no MERGE_HEAD before pre-merge-commit on a clean merge; the
		// gate learns the other parent from GITHEAD_<sha>, through bd's hooks dir
		// and lefthook, or this merge would be refused for a true claim.
		const merged = mergeReport((fix) => `Eviction. -> fixed: ${fix}`, { extraSideCommit: true });
		assert.equal(merged.m.status, 0, merged.m.out);
		assert.equal(merged.parents, 2, 'git merge itself made the two-parent commit');
		assert.match(merged.m.out, /review-undone/, 'the job ran');
		const onMain = run(dir, 'git', ['merge-base', '--is-ancestor', merged.fix, merged.before]);
		assert.equal(onMain.status, 1, 'premise: the fix was not on main before the merge');

		// And a fix on NEITHER side is still refused mid-merge.
		gitq(dir, 'checkout', '-q', '-b', 'third', 'main~1');
		write(dir, 'third.txt', 'on neither side\n');
		commitPaths(dir, 'third', 'third.txt');
		const third = git(dir, 'rev-parse', 'HEAD');
		gitq(dir, 'checkout', '-q', 'main');
		const neither = mergeReport(() => `Eviction. -> fixed: ${third}`);
		assert.notEqual(neither.m.status, 0, neither.m.out);
		assert.match(neither.m.out, /claimed FIXED at a commit HEAD cannot reach/);
		assert.equal(neither.after, neither.before);
	},
);
