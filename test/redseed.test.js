// The red-arms seed: `--write --reason` lists the specs that pre-date
// the first oracle, may only shrink afterwards, and the list stays self-cleaning.
import './lib/home.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'repo-gates.js');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const run = (cwd, args = []) => {
	const r = spawnSync(process.execPath, ['scripts/check-red-arms.mjs', ...args], { cwd, encoding: 'utf8' });
	return { code: r.status, out: `${r.stdout}${r.stderr}`, stdout: r.stdout };
};
const write = (cwd, rel, body) => {
	mkdirSync(dirname(join(cwd, rel)), { recursive: true });
	writeFileSync(join(cwd, rel), body);
};
const commit = (cwd, msg) => {
	git(cwd, 'add', '-A');
	git(cwd, 'commit', '-qm', msg);
};
const ALLOW = 'scripts/red-arm-allowlist.json';
const allowlist = (d) => JSON.parse(readFileSync(join(d, ALLOW), 'utf8'));
const assertion = (n) => `expect(await page.title()).toBe('${n}');`;
const spec = (n) => `test('${n}', async ({ page }) => {\n\t${assertion(n)}\n});\n`;

const made = [];
after(() => {
	for (const d of made) rmSync(d, { recursive: true, force: true });
});

const entry = (id, specPath, a) => ({
	id,
	spec: specPath,
	assertion: a,
	mutation: { broke: 'title emptied', restore: 'byte copy restored with cp' },
	expected_failure_text: 'title was empty',
	red: { output: 'Error: title was empty', value: null },
	green: { output: '1 passed', value: null },
	threshold: null,
	threshold_note: 'pass/fail oracle',
	aiming_guards: ['page loaded first'],
	covers: { observed: ['title'], asserted_by_construction: [], not_falsified: [] },
	source: { kind: 'run', ref: 'NOTES.md' },
});

/** Three specs (a, b, c), one oracle (for a), install committed. */
function host() {
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-redseed-'));
	made.push(dir);
	write(dir, 'package.json', JSON.stringify({ name: 'fx', version: '1.0.0', scripts: { test: 'echo ok' }, devDependencies: { '@playwright/test': '^1.40.0' } }));
	write(dir, 'NOTES.md', 'notes\n');
	for (const n of ['a', 'b', 'c']) write(dir, `tests/e2e/${n}.spec.ts`, spec(n));
	git(dir, 'init', '-q', '-b', 'main');
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	commit(dir, 'init');
	execFileSync(process.execPath, [CLI, 'init', '--with-lanes'], { cwd: dir, encoding: 'utf8' });
	commit(dir, 'install');
	write(dir, 'docs/oracles/a.json', JSON.stringify(entry('a', 'tests/e2e/a.spec.ts', assertion('a')), null, '\t'));
	commit(dir, 'oracle for a');
	return dir;
}

test('first oracle: b and c are red; --write needs a reason and a clean tree; the seed lists exactly b and c', () => {
	const d = host();
	const red = run(d);
	assert.equal(red.code, 1, red.out);
	assert.match(red.out, /2 e2e spec\(s\) have neither a registry entry nor an allowlist line/);
	assert.match(red.out, /--write --reason/);

	const noReason = run(d, ['--write']);
	assert.equal(noReason.code, 1, noReason.out);
	assert.match(noReason.out, /records WHY; none was given/);
	assert.deepEqual(allowlist(d).specsWithoutRedArm, []);

	write(d, 'scratch.txt', 'x');
	const dirty = run(d, ['--write', '--reason', 'pre-existing']);
	assert.equal(dirty.code, 1, dirty.out);
	assert.match(dirty.out, /working tree is dirty/);
	rmSync(join(d, 'scratch.txt'));

	const ok = run(d, ['--write', '--reason', 'pre-existing specs']);
	assert.equal(ok.code, 0, ok.out);
	const a = allowlist(d);
	assert.deepEqual(a.specsWithoutRedArm, ['tests/e2e/b.spec.ts', 'tests/e2e/c.spec.ts']);
	assert.equal(a.seed.reason, 'pre-existing specs');
	assert.match(a.seed.commit, /^[0-9a-f]{7,}$/);
	commit(d, 'seed');
	const green = run(d);
	assert.equal(green.code, 0, green.out);
	assert.match(green.stdout, /^ok /m);
});

test('a fourth spec added after the seed is red, and --write refuses to absorb it without --raise-baseline', () => {
	const d = host();
	assert.equal(run(d, ['--write', '--reason', 'seed']).code, 0);
	commit(d, 'seed');
	write(d, 'tests/e2e/d.spec.ts', spec('d'));
	commit(d, 'add d');
	const red = run(d);
	assert.equal(red.code, 1, red.out);
	assert.match(red.out, /1 e2e spec\(s\) have neither a registry entry nor an allowlist line:\n\s+tests\/e2e\/d\.spec\.ts/);

	const refused = run(d, ['--write', '--reason', 'tidy']);
	assert.equal(refused.code, 1, refused.out);
	assert.match(refused.out, /ADDED\s+tests\/e2e\/d\.spec\.ts/);
	assert.ok(!allowlist(d).specsWithoutRedArm.includes('tests/e2e/d.spec.ts'));
	assert.equal(run(d).code, 1);

	const raised = run(d, ['--write', '--raise-baseline', '--reason', 'd pre-dates review']);
	assert.equal(raised.code, 0, raised.out);
	assert.ok(allowlist(d).specsWithoutRedArm.includes('tests/e2e/d.spec.ts'));
	assert.equal(allowlist(d).seed.reason, 'd pre-dates review');
});

test('recording an arm for a listed spec makes its allowlist line stale and red; --write drops it', () => {
	const d = host();
	assert.equal(run(d, ['--write', '--reason', 'seed']).code, 0);
	commit(d, 'seed');
	write(d, 'docs/oracles/b.json', JSON.stringify(entry('b', 'tests/e2e/b.spec.ts', assertion('b')), null, '\t'));
	commit(d, 'oracle for b');
	const stale = run(d);
	assert.equal(stale.code, 1, stale.out);
	assert.match(stale.out, /1 spec\(s\) that NOW have a registry entry:\n\s+tests\/e2e\/b\.spec\.ts {2}\(covered by b\)/);
	assert.match(stale.out, /Delete those lines/);

	const shrink = run(d, ['--write']);
	assert.equal(shrink.code, 0, shrink.out);
	assert.deepEqual(allowlist(d).specsWithoutRedArm, ['tests/e2e/c.spec.ts']);
	commit(d, 'shrink');
	assert.equal(run(d).code, 0);

	// a spec that no longer exists is stale too
	git(d, 'rm', '-q', 'tests/e2e/c.spec.ts');
	commit(d, 'drop c');
	const gone = run(d);
	assert.equal(gone.code, 1, gone.out);
	assert.match(gone.out, /spec\(s\) git no longer tracks:\n\s+tests\/e2e\/c\.spec\.ts/);
});

test('--write with no oracle refuses rather than switching the gate on', () => {
	const d = host();
	git(d, 'rm', '-q', 'docs/oracles/a.json');
	commit(d, 'drop oracle');
	assert.match(run(d).stdout.trimEnd().split('\n').at(-1), /^SKIP:/);
	const r = run(d, ['--write', '--reason', 'x']);
	assert.equal(r.code, 1, r.out);
	assert.match(r.out, /nothing to seed around/);
	assert.deepEqual(allowlist(d).specsWithoutRedArm, []);
});
