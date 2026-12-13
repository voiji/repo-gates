// The `drift-referents` gate row must run the drift guard on a host whose vitest
// config does not include tests/. The row's command is read back from the
// scripts/gates.sh the installer wrote and run in a scratch host; this repository's own
// vitest is lent read-only through a symlinked node_modules (test/lib/borrow.js).
// The guard is not a pre-commit job: the hook block the installer writes has none.
import './lib/home.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { borrow } from './lib/borrow.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLI = join(ROOT, 'bin', 'repo-gates.js');
const { dir: MODULES, skip: SKIP } = borrow(['.bin/vitest']);
const VITEST = join(MODULES ?? '', '.bin', 'vitest');

const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' });
const put = (dir, rel, body) => {
	mkdirSync(dirname(join(dir, rel)), { recursive: true });
	writeFileSync(join(dir, rel), body);
};
const init = (dir, ...args) => spawnSync(process.execPath, [CLI, 'init', '--with-drift', ...args], { cwd: dir, encoding: 'utf8' });

const VITE_CONFIGS = {
	// (a) no vitest config: vitest's own default include
	a: null,
	// (b) the include a Vite host narrows to so Playwright specs stay out of vitest
	b: "export default { test: { include: ['src/**/*.test.ts'] } };\n",
	// (d) the default include with tests/ excluded
	d: "export default { test: { exclude: ['**/node_modules/**', 'tests/**'] } };\n",
};

/** A scratch host of one config shape, the install made and added to the index. */
function host(shape) {
	const dir = mkdtempSync(join(tmpdir(), 'rg-driftjob-'));
	git(dir, 'init', '-q');
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	put(dir, 'package.json', JSON.stringify({ name: 'fx', version: '1.0.0', type: 'module', scripts: { test: 'vitest run' }, devDependencies: { vitest: '^5' } }));
	put(dir, '.gitignore', 'node_modules\n');
	put(dir, 'README.md', '# fx\n\nThe sum lives in `src/sum.ts`.\n');
	put(dir, 'src/sum.ts', 'export const sum = (a: number, b: number): number => a + b;\n');
	put(dir, 'src/sum.test.ts', "import { expect, it } from 'vitest';\nimport { sum } from './sum';\nit('sums', () => expect(sum(1, 2)).toBe(3));\n");
	if (VITE_CONFIGS[shape]) put(dir, 'vite.config.ts', VITE_CONFIGS[shape]);
	const r = init(dir);
	assert.equal(r.status, 0, r.stdout + r.stderr);
	git(dir, 'add', '-A');
	symlinkSync(MODULES, join(dir, 'node_modules'));
	return dir;
}

/** Runs the installed `drift-referents` gate row's command, as scripts/gates.sh would, from the repo root. */
function runJob(dir) {
	const sh = readFileSync(join(dir, 'scripts/gates.sh'), 'utf8');
	const names = sh.match(/^NAMES=\(([^)\n]*)\)$/m)[1].split(' ');
	const cmds = sh
		.match(/^CMDS=\(\n([\s\S]*?)\n\)$/m)[1]
		.split('\n')
		.map((l) => l.trim().replace(/^"|"$/g, ''));
	const i = names.indexOf('drift-referents');
	assert.ok(i >= 0, `scripts/gates.sh has no drift-referents row: ${names.join(' ')}`);
	const [exec, bin, ...args] = cmds[i].split(' ');
	assert.equal(`${exec} ${bin}`, 'npx vitest', cmds[i]);
	const out = join(dir, '.vitest-out.json');
	const r = spawnSync(VITEST, [...args, '--reporter=default', '--reporter=json', `--outputFile=${out}`], { cwd: dir, encoding: 'utf8' });
	let json = null;
	try {
		json = JSON.parse(readFileSync(out, 'utf8'));
	} catch {}
	return { status: r.status, text: r.stdout + r.stderr, json };
}

for (const shape of Object.keys(VITE_CONFIGS)) {
	test(`drift row, host shape (${shape}): runs the guard's tests and exits 0 on a clean tree`, { skip: SKIP }, () => {
		const dir = host(shape);
		assert.doesNotMatch(readFileSync(join(dir, 'lefthook.yml'), 'utf8'), /drift-referents/, 'the guard is not a pre-commit job');
		const r = runJob(dir);
		assert.doesNotMatch(r.text, /No test files found/);
		assert.equal(r.status, 0, r.text.slice(0, 3000));
		assert.ok(r.json && r.json.numPassedTests > 30 && r.json.numFailedTests === 0, r.text.slice(0, 3000));
	});

	test(`drift row, host shape (${shape}): a planted dead path exits 1 with the guard's own message`, { skip: SKIP }, () => {
		const dir = host(shape);
		// The comment is built in two pieces so that this file's own text names no dead path for the guard to read.
		const dead = ['src', 'no-such-helper-anywhere.ts'].join('/');
		put(dir, 'src/sum.ts', `export const sum = (a: number, b: number): number => a + b;\n// The helper lives in ${dead}\n`);
		git(dir, 'add', '-A');
		const r = runJob(dir);
		assert.doesNotMatch(r.text, /No test files found/);
		assert.equal(r.status, 1, r.text.slice(0, 3000));
		assert.match(r.text, /no-such-helper-anywhere/);
		// The manifest recipe's expectRed for tests/drift-referents.test.ts.
		assert.ok(r.text.includes('names no file path that no tracked file resolves'), r.text.slice(0, 3000));
		assert.equal(r.json.numFailedTests, 1);
	});
}

const DRIFT_FILES = ['tests/drift-referents.test.ts', 'tests/drift-referents.vitest.config.ts'];

test('init --with-drift --dry-run on a plain vitest host lists the guard and its run config in wrote:', () => {
	const dir = mkdtempSync(join(tmpdir(), 'rg-driftjob-dry-'));
	git(dir, 'init', '-q');
	put(dir, 'package.json', JSON.stringify({ name: 'fx', scripts: { test: 'vitest run' }, devDependencies: { vitest: '^5' } }));
	const r = init(dir, '--dry-run');
	assert.equal(r.status, 0, r.stderr);
	const wrote = r.stdout
		.split('\n')
		.filter((l) => /^ {4}\+ /.test(l))
		.map((l) => l.slice(6));
	// 16 files for this host with --with-drift, the run config, and the record of what was installed.
	assert.equal(wrote.length, 18, wrote.join('\n'));
	assert.equal(wrote.at(-1), 'scripts/repo-gates-files.json');
	assert.deepEqual(
		wrote.filter((f) => f.startsWith('tests/drift-')),
		DRIFT_FILES,
	);
	assert.equal(wrote.indexOf(DRIFT_FILES[1]), wrote.indexOf(DRIFT_FILES[0]) + 1);
});

test('init --with-drift says where the guard runs: the drift-referents gate row, not a pre-commit job', () => {
	const dir = mkdtempSync(join(tmpdir(), 'rg-driftjob-note-'));
	git(dir, 'init', '-q');
	put(dir, 'package.json', JSON.stringify({ name: 'fx', scripts: { test: 'vitest run' }, devDependencies: { vitest: '^5' } }));
	const r = init(dir, '--dry-run');
	assert.match(r.stdout, /drift guard runs in the `drift-referents` gate row/);
	assert.match(r.stdout, /It is not a pre-commit job/);
	assert.match(r.stdout, /vitest run --config tests\/drift-referents\.vitest\.config\.ts/);
	const plan = JSON.parse(init(dir, '--plan-json').stdout);
	assert.deepEqual(
		plan.gates.filter((g) => g.name === 'drift-referents').map((g) => g.cmd),
		['npx vitest run --config tests/drift-referents.vitest.config.ts'],
	);
});

const ROW_CMD = 'npx vitest run --config tests/drift-referents.vitest.config.ts';
const CONFIG_JOB = `${ROW_CMD} --silent`;
const OLDEST_JOB = 'npx vitest run tests/drift-referents.test.ts --silent';

/** A host an earlier repo-gates installed: its lefthook.yml holds the pre-commit drift job `job`, and `edit` reshapes its scripts/gates.sh. */
function installedBefore(job, edit = (t) => t) {
	const dir = mkdtempSync(join(tmpdir(), 'rg-driftjob-old-'));
	git(dir, 'init', '-q');
	put(dir, 'package.json', JSON.stringify({ name: 'fx', scripts: { test: 'vitest run' }, devDependencies: { vitest: '^5' } }));
	put(dir, 'lefthook.yml', `pre-commit:\n  commands:\n    drift-referents:\n      run: ${job}\n`);
	assert.equal(init(dir).status, 0);
	const sh = join(dir, 'scripts/gates.sh');
	writeFileSync(sh, edit(readFileSync(sh, 'utf8')));
	return dir;
}
/** gates.sh as an install before the row existed wrote it: no drift-referents row. */
const withoutRow = (t) => t.replace(/^(NAMES=\(.*?) drift-referents/m, '$1').replace(`\t"${ROW_CMD}"\n`, '');

test('a re-run over an install without the row adds it, and names the old pre-commit job to delete', () => {
	const dir = installedBefore(CONFIG_JOB, withoutRow);
	assert.doesNotMatch(readFileSync(join(dir, 'scripts/gates.sh'), 'utf8'), /drift-referents/, 'the plant: no row before the re-run');
	const r = init(dir);
	assert.equal(r.status, 0, r.stderr);
	assert.match(r.stdout, /scripts\/gates\.sh \(\+ drift-referents\)/);
	assert.match(readFileSync(join(dir, 'scripts/gates.sh'), 'utf8'), new RegExp(`^NAMES=\\(.* drift-referents[ )]`, 'm'));
	assert.ok(r.stdout.includes(`lefthook.yml still runs the drift guard as a pre-commit job, \`${CONFIG_JOB}\``), r.stdout);
	assert.match(r.stdout, /A row of scripts\/gates\.sh now runs it/);
	assert.match(r.stdout, /or keep it: it checks the same thing/);
	assert.ok(readFileSync(join(dir, 'lefthook.yml'), 'utf8').includes(`run: ${CONFIG_JOB}`), "the host's own block is left as it was");
});

test('a re-run over the oldest job line says that form refuses every commit on a narrow include', () => {
	const r = init(installedBefore(OLDEST_JOB, withoutRow));
	assert.equal(r.status, 0, r.stderr);
	assert.ok(r.stdout.includes(`pre-commit job, \`${OLDEST_JOB}\``), r.stdout);
	assert.match(r.stdout, /This old form also finds no test file/);
	assert.doesNotMatch(r.stdout, /or keep it/);
});

test('a re-run that cannot read scripts/gates.sh says to keep the job until the row is there', () => {
	const r = init(installedBefore(CONFIG_JOB, (t) => withoutRow(t).replace(/^NAMES=\(/m, 'NAMES=( \\\n')));
	assert.equal(r.status, 0, r.stderr);
	assert.match(r.stdout, /did NOT add its missing rows/);
	assert.match(r.stdout, /scripts\/gates\.sh has no row that runs it\. Keep the job/);
	assert.ok(r.stdout.includes(`drift-referents: NAMES gets drift-referents, CMDS gets "${ROW_CMD}"`), r.stdout);
	assert.doesNotMatch(r.stdout, /A row of scripts\/gates\.sh now runs it/);
});

test('a re-run over a gates.sh whose counts differ says no row runs the guard: the runner stops before any row', () => {
	const r = init(installedBefore(CONFIG_JOB, (t) => t.replace(/^CMDS=\(\n/m, 'CMDS=(\n\t"echo extra"\n')));
	assert.equal(r.status, 0, r.stderr);
	assert.match(r.stdout, /did NOT add its missing rows, because NAMES has \d+ entries and CMDS has \d+/);
	assert.match(r.stdout, /scripts\/gates\.sh has no row that runs it\. Keep the job/);
	assert.doesNotMatch(r.stdout, /A row of scripts\/gates\.sh now runs it/);
});

test('a re-run over an installed row indented with spaces says a row runs the guard, and adds none', () => {
	const dir = installedBefore(CONFIG_JOB, (t) => t.replace(/^\t"/gm, '  "'));
	assert.match(readFileSync(join(dir, 'scripts/gates.sh'), 'utf8'), new RegExp(`^  "${ROW_CMD}"$`, 'm'), 'the plant: space indentation');
	const r = init(dir);
	assert.equal(r.status, 0, r.stderr);
	assert.doesNotMatch(r.stdout, /\+ drift-referents/);
	assert.match(r.stdout, /A row of scripts\/gates\.sh now runs it/);
	assert.doesNotMatch(r.stdout, /has no row that runs it/);
});

test('a re-run over a host row that runs the guard under another name adds no second row', () => {
	const dir = installedBefore(CONFIG_JOB, (t) => t.replace(/^(NAMES=\(.*?) drift-referents/m, '$1 my-drift'));
	const r = init(dir);
	assert.equal(r.status, 0, r.stderr);
	assert.doesNotMatch(r.stdout, /\+ drift-referents/);
	const sh = readFileSync(join(dir, 'scripts/gates.sh'), 'utf8');
	assert.equal(sh.split(`"${ROW_CMD}"`).length - 1, 1, 'the command runs once');
	assert.match(r.stdout, /A row of scripts\/gates\.sh now runs it/);
});
