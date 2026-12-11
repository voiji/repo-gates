// The `slop-check` gate row and the pre-commit `slop` job are one fact
// (`slopCheckOn` in lib/plan.js), and a host whose own oxlint config did not
// load the anti-slop plugin gets BOTH back from the skill's tailor step, not
// the gate row alone. Each test below says which measurement it pins.
//
// A real oxlint and lefthook are borrowed from repo-gates' own node_modules
// (symlinked, read-only) and the commit tests SKIP when they are not there.
import './lib/home.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { borrow } from './lib/borrow.js';
import { bdEnv } from './lib/home.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, '..', 'bin', 'repo-gates.js');
const PAYLOAD = join(HERE, '..', 'payload');
const TAILOR = join(HERE, '..', 'skills', 'setup-gates', 'reference', 'tailor.md');
const { dir: MODULES, skip: NO_BORROW } = borrow(['lefthook/bin/index.js', 'oxlint/bin/oxlint', '@oxlint/plugins']);

const env = () => {
	const e = { ...bdEnv(), BD_NON_INTERACTIVE: '1', HOOK_RECEIPTS_CUTOFF: '', NO_COLOR: '1' };
	for (const k of Object.keys(e)) if (/^(BEADS_|BD_ACTOR$|GIT_DIR$|GIT_WORK_TREE$|GIT_INDEX_FILE$)/.test(k)) delete e[k];
	return e;
};
const git = (cwd, ...a) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...a], { cwd, encoding: 'utf8', env: env() });
const init = (cwd, ...a) => {
	const r = spawnSync(process.execPath, [CLI, 'init', ...a], { cwd, encoding: 'utf8', env: env() });
	assert.equal(r.status, 0, r.stdout + r.stderr);
	return r.stdout;
};
const read = (dir, rel) => readFileSync(join(dir, rel), 'utf8');

const OX = { oxlint: '1.82.0', '@oxlint/plugins': '1.82.0', lefthook: '2.0.0' };
const PLANT = 'export const laundered = {} as unknown as number;\n';

function host(devDependencies, files = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'rg-slop-'));
	writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'fx', version: '1.0.0', type: 'module', scripts: { test: 'echo ok' }, devDependencies }));
	writeFileSync(join(dir, '.gitignore'), 'node_modules\n');
	mkdirSync(join(dir, 'src'));
	writeFileSync(join(dir, 'src/ok.ts'), 'export const answer: number = 42;\n');
	for (const [rel, body] of Object.entries(files)) writeFileSync(join(dir, rel), body);
	git(dir, 'init', '-q', '-b', 'main');
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'init');
	return dir;
}

/** Lend the host oxlint, its plugin package and lefthook, then write lefthook's hooks into it. */
function lend(dir) {
	mkdirSync(join(dir, 'node_modules/@oxlint'), { recursive: true });
	mkdirSync(join(dir, 'node_modules/.bin'), { recursive: true });
	symlinkSync(join(MODULES, 'oxlint'), join(dir, 'node_modules/oxlint'));
	symlinkSync(join(MODULES, '@oxlint/plugins'), join(dir, 'node_modules/@oxlint/plugins'));
	symlinkSync('../oxlint/bin/oxlint', join(dir, 'node_modules/.bin/oxlint'));
	symlinkSync(join(MODULES, 'lefthook'), join(dir, 'node_modules/lefthook'));
	symlinkSync('../lefthook/bin/index.js', join(dir, 'node_modules/.bin/lefthook'));
}
const hooksOn = (dir) => execFileSync(join(dir, 'node_modules/.bin/lefthook'), ['install'], { cwd: dir, env: env(), stdio: 'pipe' });
const commit = (dir, msg) => spawnSync('git', ['commit', '-q', '-m', msg], { cwd: dir, encoding: 'utf8', env: env() });

const gateNames = (dir) =>
	read(dir, 'scripts/gates.sh')
		.match(/^NAMES=\((.*)\)$/m)[1]
		.split(' ');
const preCommit = (dir) => /^pre-commit:\n(?:[ #].*\n|\n)*/m.exec(read(dir, 'lefthook.yml'))?.[0] ?? '';
const jobNames = (dir) => [...preCommit(dir).matchAll(/^ {4}([\w-]+):$/gm)].map((m) => m[1]);

const MINE = '{\n  "rules": { "no-debugger": "error" }\n}\n';
const LOADS = readFileSync(join(PAYLOAD, '.oxlintrc.json'), 'utf8');

// ---------------------------------------------------------------- the one fact ---

test('the slop-check gate row and the pre-commit slop job are on together or off together, for every host shape whose pre-commit block init writes', () => {
	const shapes = [
		['oxlint + plugin, no config yet: init writes one that loads it', OX, {}, true],
		['oxlint + plugin, a host config that loads the plugin', OX, { '.oxlintrc.json': LOADS }, true],
		['oxlint + plugin, a host config that does NOT load it', OX, { '.oxlintrc.json': MINE }, false],
		['oxlint + plugin, a host config init cannot read as JSON', OX, { '.oxlintrc.json': '{ "rules": {\n' }, false],
		['oxlint without @oxlint/plugins', { oxlint: '1.82.0', lefthook: '2.0.0' }, {}, false],
		['no oxlint at all', { lefthook: '2.0.0' }, {}, false],
	];
	for (const [label, deps, files, on] of shapes) {
		const dir = host(deps, files);
		init(dir);
		assert.equal(gateNames(dir).includes('slop-check'), on, `${label}: gate row`);
		assert.equal(jobNames(dir).includes('slop'), on, `${label}: pre-commit job`);
	}
});

test('the note on a withheld host names the gate row AND the pre-commit job, and carries the job to add', () => {
	const dir = host(OX, { '.oxlintrc.json': MINE });
	const out = init(dir, '--dry-run');
	assert.match(out, /`slop-check` gate is WITHHELD, and so is the pre-commit `slop` job/);
	assert.match(out, /once the keys are merged, re-run init: it adds the `slop-check` row/);
	assert.match(out, /^ {4}slop:\n {6}run: npx oxlint$/m, 'the job at the indent lefthook.yml holds jobs at, ready to paste');
});

test("once the keys are merged, a re-run adds the slop-check row and prints the slop job for the host's own pre-commit block", () => {
	const dir = host(OX, { '.oxlintrc.json': MINE });
	init(dir);
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'install');
	assert.ok(!gateNames(dir).includes('slop-check'), 'withheld');
	const printed = JSON.parse(LOADS);
	delete printed.$schema;
	const mine = JSON.parse(read(dir, '.oxlintrc.json'));
	writeFileSync(join(dir, '.oxlintrc.json'), `${JSON.stringify({ ...mine, ...printed, rules: { ...mine.rules, ...printed.rules } }, null, 2)}\n`);
	git(dir, 'commit', '-qam', 'merge the keys');

	const out = init(dir);
	assert.ok(gateNames(dir).includes('slop-check'), 'the re-run adds the gate row');
	assert.match(out, /scripts\/gates\.sh \(\+ slop-check\)/);
	assert.match(out, /lefthook\.yml lacks these jobs[\s\S]*?\n {4}under `pre-commit:`:\n {4}slop:\n {6}run: npx oxlint\n/);
	assert.deepEqual(jobNames(dir), ['oxlint'], "the host's pre-commit block is not edited");
});

// ---------------------------------------------------------------- the restore path ---

/**
 * The tailor step for `<config> already exists and does not load the anti-slop plugin`, done the
 * way tailor.md says: merge the printed keys, add the gate row, add the pre-commit job the note
 * prints. The job is read OUT OF the installer's note, and tailor.md must send the reader to it.
 */
function restore(dir, note) {
	const printed = JSON.parse(LOADS);
	delete printed.$schema;
	const mine = JSON.parse(read(dir, '.oxlintrc.json'));
	writeFileSync(join(dir, '.oxlintrc.json'), `${JSON.stringify({ ...mine, ...printed, rules: { ...mine.rules, ...printed.rules } }, null, 2)}\n`);

	const gates = read(dir, 'scripts/gates.sh')
		.replace(/^NAMES=\(/m, 'NAMES=(slop-check ')
		.replace(/^CMDS=\(\n/m, 'CMDS=(\n\t"npx oxlint"\n');
	writeFileSync(join(dir, 'scripts/gates.sh'), gates);

	const doc = readFileSync(TAILOR, 'utf8');
	const row = doc.split('\n').find((l) => l.startsWith('| `<config> already exists and does not load the anti-slop plugin`'));
	assert.ok(row, 'tailor.md has the row');
	assert.match(row, /pre-commit/, 'the row restores the pre-commit job too');
	assert.match(row, /lefthook\.yml/);
	assert.match(row, /`slop:`/);
	const job = /^ {4}slop:\n {6}run: .*$/m.exec(note)?.[0];
	assert.ok(job, 'the note prints the job');
	const yml = read(dir, 'lefthook.yml').replace(/\n*$/, '\n');
	const pc = preCommit(dir).replace(/\n*$/, '\n');
	assert.ok(pc, 'the host has a pre-commit block to add it to');
	// "under `commands:` of the pre-commit block": after the block's last job.
	// Pasted exactly as the note prints it: no re-indenting.
	writeFileSync(join(dir, 'lefthook.yml'), yml.replace(pc, `${pc}${job}\n\n`));
}

test("the restored host ends with the gate row and, beside the host's own oxlint job, the very slop job init writes when the config loaded the plugin from the start", () => {
	const withheld = host(OX, { '.oxlintrc.json': MINE });
	const note = init(withheld);
	assert.deepEqual(jobNames(withheld), ['oxlint'], 'measured: withheld, the installer writes the host-oxlint job, not `slop`');
	assert.ok(!gateNames(withheld).includes('slop-check'));
	restore(withheld, note);

	const native = host(OX, { '.oxlintrc.json': LOADS });
	init(native);
	// No other linter here, so the plain oxlint fixer sits beside the slop job either way (lib/plan.js plainOxlint).
	assert.deepEqual(jobNames(native), ['slop', 'oxlint']);
	assert.deepEqual(jobNames(withheld), ['oxlint', 'slop']);
	const slopJob = (dir) => /^ {4}slop:\n(?: {6}.*\n)+/m.exec(preCommit(dir))[0];
	assert.equal(slopJob(withheld), slopJob(native), 'one fact: the same job text either way');
	assert.deepEqual(
		gateNames(withheld).filter((n) => n === 'slop-check'),
		['slop-check'],
		'exactly one gate row',
	);
});

test('real commits through lefthook. Withheld, a plant in the tree is never refused; after the restore the slop job refuses it, naming the rule', { skip: NO_BORROW }, () => {
	const dir = host(OX, { '.oxlintrc.json': MINE });
	lend(dir);
	const note = init(dir);
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'install');
	hooksOn(dir);

	// Withheld: the host config does not load the plugin, so nothing refuses the plant, not even a
	// later commit that leaves it in the tree. This is what the note says, and why the restore matters.
	writeFileSync(join(dir, 'src/planted.ts'), PLANT);
	git(dir, 'add', 'src/planted.ts');
	const planted = commit(dir, 'plant while withheld');
	assert.equal(planted.status, 0, planted.stdout + planted.stderr);

	restore(dir, note);
	git(dir, 'add', '-A');
	const stale = commit(dir, 'tailor, plant still in the tree');
	assert.notEqual(stale.status, 0, 'the restored slop job let a plant that is in the tree but not in this commit through');
	assert.match(stale.stdout + stale.stderr, /slop ❯/, 'refused by the `slop` job (whole tree), not by the host oxlint job (staged files)');
	assert.match(stale.stdout + stale.stderr, /anti-slop\(no-chained-type-assertions\)/);

	git(dir, 'rm', '-q', 'src/planted.ts');
	const tailored = commit(dir, 'tailor');
	assert.equal(tailored.status, 0, tailored.stdout + tailored.stderr);

	writeFileSync(join(dir, 'src/planted.ts'), PLANT);
	git(dir, 'add', 'src/planted.ts');
	const red = commit(dir, 'plant after restore');
	assert.notEqual(red.status, 0, 'the commit was accepted');
	assert.match(red.stdout + red.stderr, /anti-slop\(no-chained-type-assertions\)/);

	writeFileSync(join(dir, 'src/planted.ts'), 'export const fine: number = 1;\n');
	git(dir, 'add', 'src/planted.ts');
	const ok = commit(dir, 'clean');
	assert.equal(ok.status, 0, ok.stdout + ok.stderr);
});

// The two documents the skill hands an agent say what the tests above measure. A revert of either
// sentence passed every test before this one.
test('SKILL.md and prove.md say the gate row and the slop job are withheld together, and how a withheld host is proven', () => {
	const flat = (rel) => readFileSync(join(HERE, '..', 'skills', 'setup-gates', ...rel), 'utf8').replace(/\s+/g, ' ');
	const skill = flat(['SKILL.md']);
	assert.ok(skill.includes('where init withheld `slop-check` because the host config did not load the plugin, it withheld the `slop` job too, and step 4 adds both'));
	const prove = flat(['reference', 'prove.md']);
	assert.ok(prove.includes('before step 4 merged the keys, the plant is COMMITTED with the hooks on'));
	assert.ok(prove.includes("the host's own `oxlint:` job can refuse it too, so a refusal alone does not prove the `slop` job"));
	assert.ok(prove.includes('record `installed, unproven: no pre-commit slop job` for the hook'));
});
