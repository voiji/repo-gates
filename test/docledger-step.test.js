// The docledger-step gate (scripts/check-docledger-step.mjs), run on a scratch host installed with
// --with-lanes --with-docledger. A lane that changes code needs a `docledger: reviewed <sha>` line in a tracked
// docs/lanes/ report, at a commit after which only docs/lanes/ and .docledger-dismissed.jsonl changed.
// The merge arm is driven by the GITHEAD_<sha> variable that git exports to pre-merge-commit on a clean merge
// (scripts/lib/git-reachable.mjs), not by the real hook.
import './lib/home.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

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
/** Run the gate; never throws. */
const gate = (dir, env = {}) => {
	const r = spawnSync(process.execPath, ['scripts/check-docledger-step.mjs'], { cwd: dir, encoding: 'utf8', env: { ...process.env, ...env } });
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
};

/** A scratch host on `main`, installed with the docledger layer and committed, then on a new branch `lane`. */
function lane(t) {
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-docledger-step-'));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	write(dir, 'package.json', JSON.stringify({ name: 'fx', version: '1.0.0', scripts: { test: 'echo ok' } }, null, 2));
	git(dir, 'init', '-q', '-b', 'main');
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	commit(dir, 'init');
	const r = spawnSync(process.execPath, [CLI, 'init', '--with-lanes', '--with-docledger'], { cwd: dir, encoding: 'utf8' });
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
