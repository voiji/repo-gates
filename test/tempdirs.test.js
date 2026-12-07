// The two gates of the temp-dirs lane, each proved by inversion in a scratch
// install: plant the defect, demand a refusal carrying the gate's OWN message,
// remove the defect, demand green. A red for any other reason (a crash, a
// missing file) would pass a bare "exits non-zero" assertion, so every red
// here is matched on text only that gate prints.
import './lib/home.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { OXC_PARSER } from '../lib/plan.js';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'repo-gates.js');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const init = (cwd, ...args) => execFileSync(process.execPath, [CLI, 'init', ...args], { cwd, encoding: 'utf8' });
/** Run an installed script; never throws, so a red is read, not caught. */
const node = (cwd, script, ...args) => {
	const r = spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8' });
	return { code: r.status, out: `${r.stdout}${r.stderr}` };
};
const commit = (cwd, msg) => {
	git(cwd, 'add', '-A');
	git(cwd, 'commit', '-qm', msg);
};
const write = (cwd, rel, body) => {
	mkdirSync(dirname(join(cwd, rel)), { recursive: true });
	writeFileSync(join(cwd, rel), body);
};

const made = [];
after(() => {
	for (const d of made) rmSync(d, { recursive: true, force: true });
});

/** A scratch repo that already has history, so every install here is into a
 *  repo whose commits predate the gates. */
function fixture(devDependencies = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-tempdirs-'));
	made.push(dir);
	write(dir, 'package.json', JSON.stringify({ name: 'fx', version: '1.0.0', scripts: { test: 'echo ok' }, devDependencies }, null, 2));
	git(dir, 'init', '-q', '-b', 'main');
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	commit(dir, 'init');
	write(dir, 'README.md', 'history that predates the gates\n');
	commit(dir, 'earlier work');
	return dir;
}

const gateNames = (dir) => readFileSync(join(dir, 'scripts/gates.sh'), 'utf8').match(/^NAMES=\((.*)\)$/m)[1].split(' ');

// ------------------------------------------------------------- temp-dirs ---

test('each temp-dir helper is installed only with its runner, and the gate allowlists exactly those', () => {
	const vitest = fixture({ vitest: '^2.0.0' });
	init(vitest);
	assert.ok(existsSync(join(vitest, 'tests/helpers/temp-dir.ts')));
	assert.ok(!existsSync(join(vitest, 'tests/e2e/temp-dir.ts')), 'no Playwright, no Playwright helper');
	const gate = readFileSync(join(vitest, 'scripts/check-temp-dirs.mjs'), 'utf8');
	assert.doesNotMatch(gate, /@@/, 'the helper list was substituted');
	assert.match(gate, /\["tests\/helpers\/temp-dir\.ts",/);
	assert.doesNotMatch(gate, /\["tests\/e2e\/temp-dir\.ts",/);
	assert.ok(gateNames(vitest).includes('temp-dirs'));
	// The gate imports these two; without --with-drift nothing else brings them.
	assert.ok(existsSync(join(vitest, 'scripts/lib/git-env.mjs')));
	assert.ok(existsSync(join(vitest, 'scripts/lib/repo-root.mjs')));

	const pw = fixture({ '@playwright/test': '^1.40.0' });
	init(pw);
	assert.ok(existsSync(join(pw, 'tests/e2e/temp-dir.ts')));
	assert.ok(!existsSync(join(pw, 'tests/helpers/temp-dir.ts')), 'no vitest, no vitest helper');
	assert.match(readFileSync(join(pw, 'scripts/check-temp-dirs.mjs'), 'utf8'), /\["tests\/e2e\/temp-dir\.ts",/);
	assert.ok(gateNames(pw).includes('temp-dirs'));

	const both = fixture({ vitest: '^2.0.0', '@playwright/test': '^1.40.0' });
	const out = init(both, '--with-drift');
	assert.ok(existsSync(join(both, 'tests/helpers/temp-dir.ts')) && existsSync(join(both, 'tests/e2e/temp-dir.ts')));
	assert.doesNotMatch(out, /scripts\/lib\/(?:git-env|repo-root)\.mjs \(exists/, 'the shared libs are copied once');
});

test('no test runner: no temp-dir helper, no gate, no script', () => {
	const dir = fixture();
	init(dir);
	assert.ok(!gateNames(dir).includes('temp-dirs'));
	assert.ok(!existsSync(join(dir, 'scripts/check-temp-dirs.mjs')));
	assert.ok(!existsSync(join(dir, 'tests/helpers/temp-dir.ts')));
	assert.ok(!existsSync(join(dir, 'tests/e2e/temp-dir.ts')));
});

test('temp-dirs inversion: a test that mints its own temp directory is red, the helper is green', () => {
	const dir = fixture({ vitest: '^2.0.0' });
	init(dir);
	// The forbidden shape, including the cleanup that makes it look fine.
	write(
		dir,
		'tests/leak.test.ts',
		"import { mkdtempSync, rmSync } from 'node:fs';\nimport { tmpdir } from 'node:os';\nimport { join } from 'node:path';\nconst d = mkdtempSync(join(tmpdir(), 'leak-'));\nif (process.env.NEVER) rmSync(d, { recursive: true });\n",
	);
	commit(dir, 'install + a leaking test');
	const red = node(dir, 'scripts/check-temp-dirs.mjs');
	assert.equal(red.code, 1);
	assert.match(red.out, /temp-dirs: 4 direct temp-directory call\(s\) in 1 file\(s\)\./);
	assert.match(red.out, /tests\/leak\.test\.ts/);
	assert.match(red.out, /tempDir\(prefix\)\s+from tests\/helpers\/temp-dir/, 'the refusal names the installed helper');
	assert.doesNotMatch(red.out, /e2eTempDir/, 'and not one that was not installed');

	write(dir, 'tests/leak.test.ts', "import { tempDir } from './helpers/temp-dir';\nexport const d = tempDir('leak-');\n");
	commit(dir, 'use the helper');
	const green = node(dir, 'scripts/check-temp-dirs.mjs');
	assert.match(green.out, /^ok {2}1 file\(s\) scanned .* 0 direct temp-dir calls; 1 helper\(s\) allowlisted\./);
	assert.equal(green.code, 0);
});

test('temp-dirs sees a co-located spec, a renamed import, and not prose or TMPDIR', () => {
	const dir = fixture({ '@playwright/test': '^1.40.0' });
	init(dir, '--with-lanes');
	// Outside any test directory: found by its .spec. name, in a .tsx.
	write(dir, 'app/feature/save.spec.tsx', "import { tmpdir as osTemp } from 'node:os';\nexport const where = osTemp();\n");
	commit(dir, 'install + aliased import');
	const red = node(dir, 'scripts/check-temp-dirs.mjs');
	assert.equal(red.code, 1);
	assert.match(red.out, /1 direct temp-directory call\(s\) in 1 file\(s\)\./);
	assert.match(red.out, /app\/feature\/save\.spec\.tsx\n\s+:1 /);
	assert.match(red.out, /e2eTempDir\(prefix\)/);

	write(
		dir,
		'app/feature/save.spec.tsx',
		"// mkdtempSync(join(tmpdir(), 'x')) is what this used to do.\nexport const where = process.env.TMPDIR; // not tmpdir()\n",
	);
	// Application code is not a test file, so it may use the OS temp dir.
	write(dir, 'app/feature/cache.ts', "import { tmpdir } from 'node:os';\nexport const cache = tmpdir();\n");
	commit(dir, 'prose only');
	const green = node(dir, 'scripts/check-temp-dirs.mjs');
	// Two: the spec, and the lease check Playwright installs into tests/e2e/.
	assert.match(green.out, /^ok {2}2 file\(s\) scanned/);
	assert.equal(green.code, 0);
});

test('temp-dirs on a new project: no test file yet is green and SAYS it holds nothing; a scan that saw nothing is BROKEN', () => {
	const dir = fixture({ vitest: '^2.0.0' });
	init(dir);
	commit(dir, 'install');
	const empty = node(dir, 'scripts/check-temp-dirs.mjs');
	assert.equal(empty.code, 0, empty.out);
	assert.match(empty.out, /^temp-dirs: holding nothing yet — no test file in scope besides the 1 allowlisted helper\(s\), so nothing was checked\./);
	assert.doesNotMatch(empty.out, /^ok /m, 'informational, never the word a real scan prints');
	assert.match(empty.out.trimEnd().split('\n').at(-1), /^SKIP: no test file in scope yet — nothing was checked for a direct temp-dir call$/);

	// The first test committed is checked with no further step.
	write(dir, 'tests/first.test.ts', "import { tmpdir } from 'node:os';\nexport const t = tmpdir();\n");
	commit(dir, 'first test, leaking');
	const red = node(dir, 'scripts/check-temp-dirs.mjs');
	assert.equal(red.code, 1);
	assert.match(red.out, /2 direct temp-directory call\(s\) in 1 file\(s\)\./);

	// The other arm: a test file EXISTS on disk but the scan sees nothing at
	// all (nothing is tracked). That is a scanner failure, not an empty project.
	git(dir, 'rm', '-rq', '--cached', '.');
	const blind = node(dir, 'scripts/check-temp-dirs.mjs');
	assert.equal(blind.code, 1);
	assert.match(blind.out, /BROKEN — scanned 0 files\./);

	// And a tracked test file that cannot be read is BROKEN, not "nothing yet".
	git(dir, 'add', '-A');
	rmSync(join(dir, 'tests/first.test.ts'));
	const unreadable = node(dir, 'scripts/check-temp-dirs.mjs');
	assert.equal(unreadable.code, 1);
	assert.match(unreadable.out, /BROKEN — tests\/first\.test\.ts is tracked by git but could not be read\./);
});

test('temp-dirs fails closed: a helper gone, a helper that no longer mints, a stray argument', () => {
	const dir = fixture({ vitest: '^2.0.0' });
	init(dir);
	commit(dir, 'install');

	write(dir, 'tests/a.test.ts', 'export const a = 1;\n');
	commit(dir, 'a test');
	assert.equal(node(dir, 'scripts/check-temp-dirs.mjs').code, 0);

	const stray = node(dir, 'scripts/check-temp-dirs.mjs', '--rooot', '/x');
	assert.equal(stray.code, 1);
	assert.match(stray.out, /BROKEN — unrecognised argument\(s\): --rooot \/x/);

	const helper = readFileSync(join(dir, 'tests/helpers/temp-dir.ts'), 'utf8');
	write(dir, 'tests/helpers/temp-dir.ts', 'export const tempDir = () => "/nowhere";\n');
	const ghost = node(dir, 'scripts/check-temp-dirs.mjs');
	assert.equal(ghost.code, 1);
	assert.match(ghost.out, /BROKEN — allowlisted helper tests\/helpers\/temp-dir\.ts no longer calls mkdtemp\./);

	rmSync(join(dir, 'tests/helpers/temp-dir.ts'));
	const gone = node(dir, 'scripts/check-temp-dirs.mjs');
	assert.equal(gone.code, 1);
	assert.match(gone.out, /BROKEN — allowlisted helper tests\/helpers\/temp-dir\.ts does not exist\./);
	write(dir, 'tests/helpers/temp-dir.ts', helper);
	assert.equal(node(dir, 'scripts/check-temp-dirs.mjs').code, 0);
});

// The helpers are TypeScript. Node runs them directly only where it strips
// types; elsewhere this is a SKIP, which is not a pass.
const stripsTypes = spawnSync(process.execPath, ['--experimental-strip-types', '-e', '0'], { encoding: 'utf8' }).status === 0;

test('the installed helpers remove what they mint', { skip: stripsTypes ? false : 'this node cannot run .ts' }, () => {
	const dir = fixture({ vitest: '^2.0.0', '@playwright/test': '^1.40.0' });
	init(dir);
	write(
		dir,
		'probe.mjs',
		[
			"import { existsSync } from 'node:fs';",
			"import { tempDir, tempDirUnder, dropTempDirs } from './tests/helpers/temp-dir.ts';",
			"import { createE2eTempRoot, e2eTempDir, E2E_TMP_ROOT_ENV } from './tests/e2e/temp-dir.ts';",
			"const a = tempDir('a-');",
			"const b = tempDirUnder(a, 'b-');",
			'const before = [a, b].map((d) => existsSync(d));',
			'dropTempDirs();',
			'dropTempDirs();',
			'const { root, drop } = createE2eTempRoot();',
			"const e = e2eTempDir('dl-');",
			'const inside = e.startsWith(root) && process.env[E2E_TMP_ROOT_ENV] === root && existsSync(e);',
			'drop();',
			// One left for the exit backstop: the parent checks it is gone.
			"const late = tempDir('late-');",
			'console.log(JSON.stringify({ before, after: [a, b].map((d) => existsSync(d)), inside, e2eGone: !existsSync(root), late }));',
		].join('\n'),
	);
	const r = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', 'probe.mjs'], { cwd: dir, encoding: 'utf8' });
	assert.equal(r.status, 0, r.stderr);
	const got = JSON.parse(r.stdout);
	assert.deepEqual(got.before, [true, true]);
	assert.deepEqual(got.after, [false, false]);
	assert.equal(got.inside, true);
	assert.equal(got.e2eGone, true);
	assert.equal(existsSync(got.late), false, 'the exit backstop removed what no drop was called for');
});

// ------------------------------------------------------ baseline-commits ---

test('baseline-commits is installed with the baselines it guards, and not without them', () => {
	const plain = fixture();
	init(plain);
	assert.ok(!gateNames(plain).includes('baseline-commits'));
	assert.ok(!existsSync(join(plain, 'scripts/check-baseline-commits.mjs')));

	const drift = fixture();
	init(drift, '--with-drift');
	assert.ok(gateNames(drift).includes('baseline-commits'));
	const gate = readFileSync(join(drift, 'scripts/check-baseline-commits.mjs'), 'utf8');
	assert.doesNotMatch(gate, /@@/);
	assert.match(gate, /npm run \$\{name\} --write/, 'the remediation speaks this repo\'s package manager');
	// A later run with no flag still sees the baselines the first one shipped.
	commit(drift, 'install');
	assert.match(init(drift, '--dry-run'), /baseline-commits\s+node scripts\/check-baseline-commits\.mjs/);
});

test('baseline-commits exits 0 on a fresh install into a repo with earlier history, and SKIPs: every field is unseeded', () => {
	const dir = fixture({ typescript: '^5.0.0', 'oxc-parser': OXC_PARSER });
	init(dir, '--with-drift');
	commit(dir, 'install');
	const r = node(dir, 'scripts/check-baseline-commits.mjs');
	assert.match(r.out, /check-baseline-commits: nothing recorded yet — 3 field\(s\) named \*Commit/);
	assert.doesNotMatch(r.out, /check-baseline-commits: ok/, 'a run that compared no commit does not say ok');
	assert.match(r.out.trimEnd().split('\n').at(-1), /^SKIP: all 3 \*Commit field\(s\) are unseeded — no recorded commit was checked against HEAD$/);
	assert.equal(r.out.match(/^ {2}unseeded {3}scripts\/.*baselineCommit = null/gm).length, 3);
	assert.doesNotMatch(r.out, /reachable {2}/, 'an unseeded baseline is not counted as reachable');
	assert.equal(r.code, 0);
});

test('baseline-commits inversion: a stamp dissolved by a squash merge is red, a re-stamp on the merged tree is green', () => {
	const dir = fixture({ typescript: '^5.0.0', 'oxc-parser': OXC_PARSER });
	init(dir, '--with-drift');
	commit(dir, 'install');

	// Seed on a branch, the way the install note says to: the stamp names a
	// commit of that branch.
	git(dir, 'checkout', '-q', '-b', 'feature');
	write(dir, 'app.css', '@media (min-width: 640px) { a { color: red } }\n');
	commit(dir, 'a breakpoint');
	const stamped = git(dir, 'rev-parse', '--short', 'HEAD');
	const seed = node(dir, 'scripts/check-breakpoints.mjs', '--write', '--raise-baseline');
	assert.equal(seed.code, 0, seed.out);
	commit(dir, 'seed the breakpoint baseline');
	const onBranch = node(dir, 'scripts/check-baseline-commits.mjs');
	assert.match(onBranch.out, new RegExp(`reachable {2}scripts/breakpoint-baseline\\.json baselineCommit = ${stamped}`));
	assert.equal(onBranch.code, 0);

	// The plant: squash the branch into main. The stamped commit still exists
	// and is an ancestor of nothing on main.
	git(dir, 'checkout', '-q', 'main');
	git(dir, 'merge', '-q', '--squash', 'feature');
	git(dir, 'commit', '-qm', 'feature (squashed)');
	const red = node(dir, 'scripts/check-baseline-commits.mjs');
	assert.equal(red.code, 1);
	assert.match(red.out, /check-baseline-commits: REFUSED/);
	assert.match(red.out, new RegExp(`scripts/breakpoint-baseline\\.json baselineCommit = ${stamped} — EXISTS but is NOT REACHABLE from HEAD\\.`));
	// The remediation is derived: the one script that declares this baseline.
	assert.match(red.out, /node scripts\/check-breakpoints\.mjs --write/);
	assert.equal(red.out.match(/unseeded {3}/g).length, 2, 'the other two are still listed');

	// The fix the gate prints, not a hand-edited sha.
	const restamp = node(dir, 'scripts/check-breakpoints.mjs', '--write');
	assert.equal(restamp.code, 0, restamp.out);
	commit(dir, 're-stamp on the merged tree');
	const green = node(dir, 'scripts/check-baseline-commits.mjs');
	assert.match(green.out, /check-baseline-commits: ok/);
	assert.match(green.out, /reachable {2}scripts\/breakpoint-baseline\.json baselineCommit = [0-9a-f]{7,}/);
	// One seeded, two unseeded: a commit WAS checked, so this is ok, not a skip.
	assert.equal(green.out.match(/unseeded {3}/g).length, 2);
	assert.doesNotMatch(green.out, /^SKIP: /m);
	assert.equal(green.code, 0);
});

test('scripts/gates.sh: a gate that checked nothing is a skip row, never ok, and the stamp says so', () => {
	const run = (dir) => {
		const r = spawnSync('bash', ['scripts/gates.sh'], { cwd: dir, encoding: 'utf8' });
		return { code: r.status, out: `${r.stdout}${r.stderr}`, stamp: readFileSync(join(dir, '.git/gates-ok'), 'utf8') };
	};

	// A runner and no test file yet: temp-dirs has nothing in scope.
	const fresh = fixture({ vitest: '^2.0.0' });
	init(fresh);
	commit(fresh, 'install');
	assert.deepEqual(gateNames(fresh), ['ci-skips', 'temp-dirs', 'test']);
	let r = run(fresh);
	assert.equal(r.code, 0, r.out);
	assert.match(r.out, /temp-dirs\s+skip\s+\d+s  — no test file in scope yet — nothing was checked for a direct temp-dir call/);
	assert.doesNotMatch(r.out, /temp-dirs\s+ok/);
	// The gates that did measure something still read ok.
	assert.match(r.out, /ci-skips\s+ok/);
	assert.match(r.out, /test\s+ok/);
	assert.match(r.out, /gates SKIPPED \(no input on this machine\): temp-dirs\. Those rows measured nothing\./);
	assert.match(r.stamp, /^skipped=temp-dirs$/m);
	// With a first test, the same row reads ok.
	write(fresh, 'tests/first.test.ts', 'export const one = 1;\n');
	commit(fresh, 'a first test');
	r = run(fresh);
	assert.match(r.out, /temp-dirs\s+ok/);
	assert.doesNotMatch(r.stamp, /^skipped=/m);

	// Ratchet baselines shipped empty, and no width media feature in the tree.
	const drift = fixture();
	init(drift, '--with-drift');
	commit(drift, 'install');
	assert.deepEqual(gateNames(drift), ['ci-skips', 'breakpoints', 'baseline-commits', 'test']);
	r = run(drift);
	assert.equal(r.code, 0, r.out);
	assert.match(r.out, /breakpoints\s+skip\s+\d+s  — 0 width media features in the tree and an empty baseline — nothing was held/);
	assert.match(r.out, /baseline-commits\s+skip\s+\d+s  — all 1 \*Commit field\(s\) are unseeded — no recorded commit was checked against HEAD/);
	assert.doesNotMatch(r.out, /(?:breakpoints|baseline-commits)\s+ok/);
	assert.match(r.stamp, /^skipped=breakpoints baseline-commits$/m);
	// Seeded, the same rows read ok.
	write(drift, 'app.css', '@media (min-width: 640px) {\n\tbody { margin: 0; }\n}\n');
	commit(drift, 'a breakpoint');
	const seed = node(drift, 'scripts/check-breakpoints.mjs', '--write', '--raise-baseline');
	assert.equal(seed.code, 0, seed.out);
	commit(drift, 'seed');
	r = run(drift);
	assert.equal(r.code, 0, r.out);
	assert.match(r.out, /breakpoints\s+ok/);
	assert.match(r.out, /baseline-commits\s+ok/);
	assert.doesNotMatch(r.stamp, /^skipped=/m);
});

test('baseline-commits refuses numbers with no commit, a sha this repo does not hold, and a tree with no field', () => {
	const dir = fixture();
	init(dir, '--with-drift');
	commit(dir, 'install');
	const path = join(dir, 'scripts/breakpoint-baseline.json');
	const original = readFileSync(path, 'utf8');
	const set = (patch) => writeFileSync(path, `${JSON.stringify({ ...JSON.parse(original), ...patch }, null, '\t')}\n`);

	// `null` is the unseeded state only while nothing is recorded beside it.
	set({ baselineTotal: 4 });
	let r = node(dir, 'scripts/check-baseline-commits.mjs');
	assert.equal(r.code, 1);
	assert.match(r.out, /baselineCommit = null — but numbers or entries ARE recorded beside it\./);
	set({ perBreakpoint: { 'min-width:640': 4 } });
	r = node(dir, 'scripts/check-baseline-commits.mjs');
	assert.equal(r.code, 1);
	assert.match(r.out, /baselineCommit = null — but numbers or entries ARE recorded beside it\./);

	set({ baselineCommit: 'deadbee' });
	r = node(dir, 'scripts/check-baseline-commits.mjs');
	assert.equal(r.code, 1);
	assert.match(r.out, /baselineCommit = deadbee — NO SUCH COMMIT in this repository\./);

	set({ baselineCommit: 'pending' });
	r = node(dir, 'scripts/check-baseline-commits.mjs');
	assert.equal(r.code, 1);
	assert.match(r.out, /a key named \*Commit that does not name a commit/);

	writeFileSync(path, original);
	assert.equal(node(dir, 'scripts/check-baseline-commits.mjs').code, 0);

	// The vacuous pass: no field at all is "did not measure", not green.
	const bare = join(dir, 'bare');
	mkdirSync(bare);
	writeFileSync(join(bare, 'x.json'), '{}\n');
	const none = spawnSync(process.execPath, ['scripts/check-baseline-commits.mjs'], {
		cwd: dir,
		encoding: 'utf8',
		env: { ...process.env, BASELINE_COMMITS_DIR: bare },
	});
	assert.equal(none.status, 1);
	assert.match(none.stderr, /REFUSED — no \*Commit field found in bare\/\*\.json\./);
});
