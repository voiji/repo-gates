// The docledger-step gate (scripts/check-docledger-step.mjs), run on a scratch host installed with
// --with-lanes --with-docledger. A lane that changes code needs a `docledger: reviewed <sha>` line in a tracked
// docs/lanes/ report, at a commit after which only docs/lanes/ and .docledger-dismissed.jsonl changed.
// The merge arm is driven twice: by the GITHEAD_<sha> variable that git exports to pre-merge-commit on a clean
// merge (scripts/lib/git-reachable.mjs), and by a real `git merge` through lefthook's pre-merge-commit hook. That
// test borrows lefthook read-only from repo-gates' own node_modules, as test/review.test.js does, and skips without it.
import './lib/home.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { borrow } from './lib/borrow.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLI = join(ROOT, 'bin', 'repo-gates.js');
const git = (cwd, ...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8' }).trim();
const write = (dir, rel, text) => {
	mkdirSync(dirname(join(dir, rel)), { recursive: true });
	writeFileSync(join(dir, rel), text);
};
const commit = (dir, msg) => {
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', msg);
	return git(dir, 'rev-parse', 'HEAD');
};
/** The environment minus what would point git at another repository or fake a merge. */
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GIT_DIR|GIT_WORK_TREE|GIT_INDEX_FILE|GITHEAD_.*)$/.test(k)));
const { dir: UPSTREAM_MODULES, skip: NO_LEFTHOOK } = borrow(['lefthook/bin/index.js']);
/** Run the gate; never throws. */
const gate = (dir, env = {}) => {
	const r = spawnSync(process.execPath, ['scripts/check-docledger-step.mjs'], { cwd: dir, encoding: 'utf8', env: { ...process.env, ...env } });
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
};

/** A scratch host on `main`, installed with the docledger layer and committed, then on a new branch `lane`. */
function lane(t, { lefthook = false } = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-docledger-step-'));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const pkg = { name: 'fx', version: '1.0.0', scripts: { test: 'echo ok' } };
	if (lefthook) pkg.devDependencies = { lefthook: '^2.0.0' };
	write(dir, 'package.json', JSON.stringify(pkg, null, 2));
	write(dir, '.gitignore', 'node_modules\n');
	if (lefthook) {
		mkdirSync(join(dir, 'node_modules/.bin'), { recursive: true });
		symlinkSync(join(UPSTREAM_MODULES, 'lefthook'), join(dir, 'node_modules/lefthook'));
		symlinkSync('../lefthook/bin/index.js', join(dir, 'node_modules/.bin/lefthook'));
	}
	git(dir, 'init', '-q', '-b', 'main');
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	commit(dir, 'init');
	const r = spawnSync(process.execPath, [CLI, 'init', '--with-lanes', '--with-docledger'], { cwd: dir, encoding: 'utf8', env: cleanEnv() });
	assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
	commit(dir, 'gates');
	git(dir, 'switch', '-q', '-c', 'lane');
	return dir;
}

test('on main there is no lane to judge: SKIP, not ok', (t) => {
	const dir = lane(t);
	git(dir, 'switch', '-q', 'main');
	const r = gate(dir);
	assert.equal(r.status, 0, r.out);
	assert.match(r.out, /^SKIP: on main/m);
});

test('a lane that changes only its report owes nothing', (t) => {
	const dir = lane(t);
	write(dir, 'docs/lanes/x.md', '# x\n');
	commit(dir, 'report');
	const r = gate(dir);
	assert.equal(r.status, 0, r.out);
	assert.match(r.out, /changes nothing outside docs\/lanes\//);
});

test('a lane that changes code: red without the line, green with it, red again after a later code edit', (t) => {
	const dir = lane(t);
	write(dir, 'src/a.js', 'export const a = 1;\n');
	const work = commit(dir, 'work');

	const none = gate(dir);
	assert.equal(none.status, 1, none.out);
	assert.match(none.out, /records no docledger step/);

	write(dir, 'docs/lanes/x.md', `# x\n\ndocledger: reviewed ${work.slice(0, 10)}, 0 blocking\n`);
	commit(dir, 'report');
	const green = gate(dir);
	assert.equal(green.status, 0, green.out);
	assert.match(green.out, new RegExp(`docledger step recorded at ${work.slice(0, 8)}`));

	write(dir, '.docledger-dismissed.jsonl', '{"path":"src/a.js","quote":"a","kind":"filler","reason":"owner"}\n');
	commit(dir, 'a dismissal');
	assert.equal(gate(dir).status, 0, 'a dismissal does not make the line stale');

	write(dir, 'src/a.js', 'export const a = 2;\n');
	commit(dir, 'more work');
	const stale = gate(dir);
	assert.equal(stale.status, 1, stale.out);
	assert.match(stale.out, /is stale: 1 path\(s\) changed after it, such as src\/a\.js/);
});

test('the line counts only when committed, and only for a commit of this lane', (t) => {
	const dir = lane(t);
	write(dir, 'src/a.js', 'export const a = 1;\n');
	const work = commit(dir, 'work');
	write(dir, 'docs/lanes/x.md', `docledger: reviewed ${work}\n`);
	assert.equal(gate(dir).status, 1, 'an uncommitted report is not read');

	write(dir, 'docs/lanes/x.md', 'docledger: reviewed 0123456789abcdef0123456789abcdef01234567\n');
	commit(dir, 'report naming nothing');
	const r = gate(dir);
	assert.equal(r.status, 1, r.out);
	assert.match(r.out, /0123456789abcdef0123456789abcdef01234567 names no commit/);
});

test('during a merge it judges the incoming head, not HEAD', (t) => {
	const dir = lane(t);
	write(dir, 'src/a.js', 'export const a = 1;\n');
	const work = commit(dir, 'work');
	git(dir, 'switch', '-q', 'main');
	const red = gate(dir, { [`GITHEAD_${work}`]: 'lane' });
	assert.equal(red.status, 1, red.out);
	assert.match(red.out, new RegExp(`incoming ${work.slice(0, 8)} changes 1 path\\(s\\)`));

	git(dir, 'switch', '-q', 'lane');
	write(dir, 'docs/lanes/x.md', `docledger: reviewed ${work}\n`);
	const tip = commit(dir, 'report');
	git(dir, 'switch', '-q', 'main');
	const green = gate(dir, { [`GITHEAD_${tip}`]: 'lane' });
	assert.equal(green.status, 0, green.out);
});

test('a real `git merge` through lefthook: a lane with no docledger step is refused; with it, the merge lands', { skip: NO_LEFTHOOK }, (t) => {
	const dir = lane(t, { lefthook: true });
	assert.match(readFileSync(join(dir, '.git/hooks/pre-merge-commit'), 'utf8'), /lefthook/, 'premise: init installed the hook');

	write(dir, 'src/a.js', 'export const a = 1;\n');
	const work = commit(dir, 'work');
	git(dir, 'switch', '-q', 'main');
	write(dir, 'main.txt', 'main moves\n');
	commit(dir, 'main moves');
	const before = git(dir, 'rev-parse', 'HEAD');

	/** `git merge lane` with the hooks on, as a person runs it. Aborts a refused merge. */
	const merge = () => {
		const r = spawnSync('git', ['merge', '--no-ff', '-m', 'merge lane', 'lane'], { cwd: dir, encoding: 'utf8', env: cleanEnv() });
		if (r.status !== 0) git(dir, 'merge', '--abort');
		return { status: r.status, out: `${r.stdout}${r.stderr}`, head: git(dir, 'rev-parse', 'HEAD') };
	};

	const refused = merge();
	assert.notEqual(refused.status, 0, refused.out);
	assert.match(refused.out, /docledger-step/, 'the job ran');
	assert.match(refused.out, new RegExp(`incoming ${work.slice(0, 8)}[0-9a-f]* changes 1 path\\(s\\) outside docs/lanes/ and records no docledger step`));
	assert.equal(refused.head, before, 'no merge commit was made');

	git(dir, 'switch', '-q', 'lane');
	write(dir, 'docs/lanes/x.md', `docledger: reviewed ${work}\n`);
	commit(dir, 'report');
	git(dir, 'switch', '-q', 'main');
	const landed = merge();
	assert.equal(landed.status, 0, landed.out);
	assert.match(landed.out, /docledger-step/, 'the job ran');
	assert.equal(git(dir, 'rev-list', '--parents', '-n', '1', 'HEAD').split(' ').length - 1, 2, 'git merge itself made the two-parent commit');
});

test('a host with its own pre-merge-commit block keeps it, and is told the exact lines and the gap until they are added', (t) => {
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-docledger-own-'));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const own = 'pre-merge-commit:\n  commands:\n    mine:\n      run: echo mine\n';
	write(dir, 'package.json', JSON.stringify({ name: 'fx', version: '1.0.0', scripts: { test: 'echo ok' } }, null, 2));
	write(dir, 'lefthook.yml', own);
	git(dir, 'init', '-q', '-b', 'main');
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	commit(dir, 'the host has its own merge hook');
	const install = () => {
		const r = spawnSync(process.execPath, [CLI, 'init', '--with-lanes', '--with-docledger'], { cwd: dir, encoding: 'utf8', env: cleanEnv() });
		assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
		return `${r.stdout}${r.stderr}`;
	};

	const out = install();
	const yml = readFileSync(join(dir, 'lefthook.yml'), 'utf8');
	assert.ok(yml.startsWith(own), 'the host block is kept byte-for-byte');
	assert.doesNotMatch(yml, /docledger-step/, 'nothing is written into it');
	assert.match(
		out,
		/lefthook\.yml has its own pre-merge-commit block, so docledger-step is NOT in it\. Add\n\s+these two lines under that block's `commands:`, as printed \(the job at four spaces\):\n {4}docledger-step:\n {6}run: node scripts\/check-docledger-step\.mjs\n\s+Until they are added, an unrecorded docledger step is caught by the gate run \(the\n\s+docledger-step row\), but NOT at merge time: a merge can land it\./,
	);
	assert.doesNotMatch(out, /lacks these jobs[\s\S]*docledger-step:/, 'named once, in its own note');

	// Once the host has added the lines, a re-run says nothing about it.
	write(dir, 'lefthook.yml', yml.replace('      run: echo mine\n', '      run: echo mine\n    docledger-step:\n      run: node scripts/check-docledger-step.mjs\n'));
	assert.doesNotMatch(install(), /docledger-step is NOT in it/);
});
