// The pre-commit job that runs the drift guard must run it on a host whose vitest
// config does not include tests/. The job's command is read back from the
// lefthook.yml the installer wrote and run in a scratch host; this repository's own
// vitest is lent read-only through a symlinked node_modules (test/lib/borrow.js).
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

/** Runs the installed pre-commit `drift-referents` job's command, as lefthook would, from the repo root. */
function runJob(dir) {
	const yml = readFileSync(join(dir, 'lefthook.yml'), 'utf8');
	const line = yml.match(/^ {4}drift-referents:\n {6}run: (.*)$/m);
	assert.ok(line, 'lefthook.yml has no drift-referents job');
	const [exec, bin, ...args] = line[1].split(' ');
	assert.equal(`${exec} ${bin}`, 'npx vitest', line[1]);
	const out = join(dir, '.vitest-out.json');
	const r = spawnSync(VITEST, [...args, '--reporter=default', '--reporter=json', `--outputFile=${out}`], { cwd: dir, encoding: 'utf8' });
	let json = null;
	try {
		json = JSON.parse(readFileSync(out, 'utf8'));
	} catch {}
	return { status: r.status, text: r.stdout + r.stderr, json };
}

for (const shape of Object.keys(VITE_CONFIGS)) {
	test(`drift job, host shape (${shape}): runs the guard's tests and exits 0 on a clean tree`, { skip: SKIP }, () => {
		const r = runJob(host(shape));
		assert.doesNotMatch(r.text, /No test files found/);
		assert.equal(r.status, 0, r.text.slice(0, 3000));
		assert.ok(r.json && r.json.numPassedTests > 30 && r.json.numFailedTests === 0, r.text.slice(0, 3000));
	});

	test(`drift job, host shape (${shape}): a planted dead path exits 1 with the guard's own message`, { skip: SKIP }, () => {
		const dir = host(shape);
		// The comment is built in two pieces so that this file's own text names no dead path for the guard to read.
		const dead = ['src', 'no-such-helper-anywhere.ts'].join('/');
		put(dir, 'src/sum.ts', `export const sum = (a: number, b: number): number => a + b;\n// The helper lives in ${dead}\n`);
		git(dir, 'add', '-A');
		const r = runJob(dir);
		assert.doesNotMatch(r.text, /No test files found/);
		assert.equal(r.status, 1, r.text.slice(0, 3000));
		assert.match(r.text, /no-such-helper-anywhere/);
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

test("init --with-drift says where the guard runs: the pre-commit job always, the host's test gate only if its include reaches tests/", () => {
	const dir = mkdtempSync(join(tmpdir(), 'rg-driftjob-note-'));
	git(dir, 'init', '-q');
	put(dir, 'package.json', JSON.stringify({ name: 'fx', scripts: { test: 'vitest run' }, devDependencies: { vitest: '^5' } }));
	const r = init(dir, '--dry-run');
	assert.match(r.stdout, /drift guard runs in the pre-commit job/);
	assert.match(r.stdout, /--no-verify/);
	assert.match(r.stdout, /vitest run --config tests\/drift-referents\.vitest\.config\.ts/);
});

test('a re-run over a lefthook.yml holding the old drift job line names the line to change', () => {
	const dir = mkdtempSync(join(tmpdir(), 'rg-driftjob-old-'));
	git(dir, 'init', '-q');
	put(dir, 'package.json', JSON.stringify({ name: 'fx', scripts: { test: 'vitest run' }, devDependencies: { vitest: '^5' } }));
	put(dir, 'lefthook.yml', 'pre-commit:\n  commands:\n    drift-referents:\n      run: npx vitest run tests/drift-referents.test.ts --silent\n');
	const r = init(dir);
	assert.equal(r.status, 0, r.stderr);
	assert.match(r.stdout, /npx vitest run --config tests\/drift-referents\.vitest\.config\.ts --silent/);
	assert.match(readFileSync(join(dir, 'lefthook.yml'), 'utf8'), /run: npx vitest run tests\/drift-referents\.test\.ts --silent/, "the host's own block is left as it was");
});
