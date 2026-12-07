// The lanes-e2e red-arm lane, proved by inversion in scratch installs: plant
// the defect, demand red WITH the gate's own message, fix it, demand green.
// record-red-arm spawns `npx playwright test`; a fake `npx` on PATH stands in
// for it (fails while the live file holds the BROKEN marker, passes otherwise).
import './lib/home.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'repo-gates.js');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const init = (cwd, ...args) => execFileSync(process.execPath, [CLI, 'init', ...args], { cwd, encoding: 'utf8' });
const run = (cwd, script, args = [], env = process.env) => {
	const r = spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8', env });
	return { code: r.status, out: `${r.stdout}${r.stderr}`, stdout: r.stdout };
};
const commit = (cwd, msg) => {
	git(cwd, 'add', '-A');
	git(cwd, 'commit', '-qm', msg);
};
const write = (cwd, rel, body) => {
	mkdirSync(dirname(join(cwd, rel)), { recursive: true });
	writeFileSync(join(cwd, rel), body);
};
const gateNames = (dir) =>
	readFileSync(join(dir, 'scripts/gates.sh'), 'utf8')
		.match(/^NAMES=\((.*)\)$/m)[1]
		.split(' ');

const made = [];
after(() => {
	for (const d of made) rmSync(d, { recursive: true, force: true });
});

const GATE = 'scripts/check-red-arms.mjs';
const ASSERT_A = "expect(await page.title()).toBe('Alpha');";
const ASSERT_B = "expect(await page.title()).toBe('Beta');";

/** A repo with Playwright, two e2e specs, one source file, and the install committed. */
function fixture(devDependencies = { '@playwright/test': '^1.40.0' }) {
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-redarms-'));
	made.push(dir);
	write(dir, 'package.json', JSON.stringify({ name: 'fx', version: '1.0.0', scripts: { test: 'echo ok' }, devDependencies }, null, 2));
	write(dir, 'src/title.ts', "export const title = 'ok';\n");
	write(dir, 'NOTES.md', 'where the arms are written up\n');
	write(dir, 'tests/e2e/a.spec.ts', `test('a', async ({ page }) => {\n\t${ASSERT_A}\n});\n`);
	write(dir, 'tests/e2e/b.spec.ts', `test('b', async ({ page }) => {\n\t${ASSERT_B}\n});\n`);
	git(dir, 'init', '-q', '-b', 'main');
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	commit(dir, 'init');
	init(dir, '--with-lanes');
	commit(dir, 'install');
	return dir;
}

/** A valid, hand-built registry entry for `spec` (the shape the recorder writes). */
function entry(id, spec, assertion, over = {}) {
	return {
		id,
		spec,
		assertion,
		mutation: { broke: 'title made to return nothing', restore: 'byte copy restored with cp' },
		expected_failure_text: 'title was empty',
		red: { output: 'Error: title was empty', value: null },
		green: { output: '1 passed', value: null },
		threshold: null,
		threshold_note: 'pass/fail oracle',
		aiming_guards: ['the page is loaded before the title is read'],
		covers: { observed: ['title'], asserted_by_construction: [], not_falsified: [] },
		source: { kind: 'run', ref: 'NOTES.md' },
		...over,
	};
}

/** A directory holding a fake `npx`: red while the fixture's source file says BROKEN. */
function fakeNpx() {
	const bin = mkdtempSync(join(tmpdir(), 'repo-gates-fakenpx-'));
	made.push(bin);
	const f = join(bin, 'npx');
	writeFileSync(f, '#!/bin/sh\nif grep -q BROKEN src/title.ts; then echo "Error: title was empty"; echo "1 failed"; exit 1; fi\necho "1 passed"\nexit 0\n');
	chmodSync(f, 0o755);
	return bin;
}

const manifestFor = (broken) => ({
	id: 'b',
	spec: 'tests/e2e/b.spec.ts',
	assertion: ASSERT_B,
	mutation: { broke: 'title made empty', restore: 'byte copy restored with cp' },
	expected_failure_text: 'title was empty',
	aiming_guards: ['the page is loaded before the title is read'],
	covers: { observed: ['title'], asserted_by_construction: [], not_falsified: [] },
	threshold: null,
	threshold_note: 'pass/fail oracle',
	source_ref: 'NOTES.md',
	mutate: { path: 'src/title.ts', broken_copy: broken },
});

test('red-arms rides with Playwright: gate row and files installed, nothing without it', () => {
	const pw = fixture();
	assert.ok(gateNames(pw).includes('red-arms'));
	for (const f of ['scripts/check-red-arms.mjs', 'scripts/record-red-arm.mjs', 'scripts/red-arm-record.mjs', 'scripts/red-arm-allowlist.json', 'docs/oracles/README.md', 'scripts/lib/git-env.mjs']) {
		assert.ok(existsSync(join(pw, f)), f);
	}
	assert.deepEqual(JSON.parse(readFileSync(join(pw, 'scripts/red-arm-allowlist.json'), 'utf8')).specsWithoutRedArm, []);

	const plain = mkdtempSync(join(tmpdir(), 'repo-gates-redarms-plain-'));
	made.push(plain);
	write(plain, 'package.json', JSON.stringify({ name: 'fx', version: '1.0.0', scripts: { test: 'echo ok' } }));
	git(plain, 'init', '-q', '-b', 'main');
	git(plain, 'config', 'user.email', 'test');
	git(plain, 'config', 'user.name', 't');
	commit(plain, 'init');
	init(plain, '--with-lanes');
	assert.ok(!gateNames(plain).includes('red-arms'));
	assert.ok(!existsSync(join(plain, 'scripts/check-red-arms.mjs')));
	assert.ok(!existsSync(join(plain, 'docs/oracles')));
});

test('red-arms with zero oracles and an empty allowlist measures nothing and ends with SKIP', () => {
	const dir = fixture();
	const r = run(dir, GATE);
	assert.equal(r.code, 0, r.out);
	const last = r.stdout.trimEnd().split('\n').at(-1);
	assert.match(last, /^SKIP: no oracle claims a red arm/);
	assert.doesNotMatch(r.stdout, /^ok /m);
});

test('red-arms inversion: a spec with no red record is red; recording its arm with record-red-arm turns it green', () => {
	const dir = fixture();
	// One oracle is claimed (spec a); spec b has no record.
	write(dir, 'docs/oracles/a.json', JSON.stringify(entry('a', 'tests/e2e/a.spec.ts', ASSERT_A), null, '\t'));
	commit(dir, 'oracle for a');
	const red = run(dir, GATE);
	assert.equal(red.code, 1, red.out);
	assert.match(red.out, /1 e2e spec\(s\) have neither a registry entry nor an allowlist line:/);
	assert.match(red.out, /tests\/e2e\/b\.spec\.ts/);
	assert.match(red.out, /check-red-arms FAILED\./);

	// Record b's arm by running it broken and whole under the fake runner.
	const broken = join(mkdtempSync(join(tmpdir(), 'repo-gates-broken-')), 'title.ts');
	made.push(dirname(broken));
	writeFileSync(broken, "export const title = 'BROKEN';\n");
	write(dir, 'scripts/red-arms/b.manifest.json', JSON.stringify(manifestFor(broken), null, '\t'));
	commit(dir, 'manifest for b');
	const env = { ...process.env, PATH: `${fakeNpx()}:${process.env.PATH}` };
	const rec = run(dir, 'scripts/record-red-arm.mjs', ['scripts/red-arms/b.manifest.json'], env);
	assert.equal(rec.code, 0, rec.out);
	assert.match(rec.out, /wrote docs\/oracles\/b\.json/);
	assert.equal(readFileSync(join(dir, 'src/title.ts'), 'utf8'), "export const title = 'ok';\n", 'the live file was restored');
	const record = JSON.parse(readFileSync(join(dir, 'docs/oracles/b.json'), 'utf8'));
	assert.equal(record.source.kind, 'run');
	assert.match(record.red.output, /Error: title was empty/);
	assert.doesNotMatch(record.green.output, /title was empty/);

	// Written but not committed: the gate reads the index, so it is still red.
	assert.equal(run(dir, GATE).code, 1, 'an untracked record is invisible to the gate');
	commit(dir, 'record the arm for b');
	const green = run(dir, GATE);
	assert.equal(green.code, 0, green.out);
	assert.match(green.stdout, /ok {2}2 red-arm entr\(y\/ies\) over 2 of 2 tracked e2e spec\(s\)/);
	assert.doesNotMatch(green.stdout, /^SKIP:/m);
});

test('record-red-arm refuses an arm that never went red, and writes nothing', () => {
	const dir = fixture();
	const same = join(mkdtempSync(join(tmpdir(), 'repo-gates-broken-')), 'title.ts');
	made.push(dirname(same));
	// A "broken" copy without the marker: the fake runner passes both arms.
	writeFileSync(same, "export const title = 'different but fine';\n");
	write(dir, 'scripts/red-arms/b.manifest.json', JSON.stringify(manifestFor(same)));
	commit(dir, 'manifest');
	const env = { ...process.env, PATH: `${fakeNpx()}:${process.env.PATH}` };
	const r = run(dir, 'scripts/record-red-arm.mjs', ['scripts/red-arms/b.manifest.json'], env);
	assert.equal(r.code, 1);
	assert.match(r.out, /REFUSED to record an arm/);
	assert.match(r.out, /The broken arm PASSED/);
	assert.ok(!existsSync(join(dir, 'docs/oracles/b.json')));
	assert.equal(readFileSync(join(dir, 'src/title.ts'), 'utf8'), "export const title = 'ok';\n");
});

test('red-arms refuses a hand-made entry whose failure text its own green arm prints, and a restore naming git checkout', () => {
	const dir = fixture();
	write(
		dir,
		'docs/oracles/a.json',
		JSON.stringify(
			entry('a', 'tests/e2e/a.spec.ts', ASSERT_A, { green: { output: 'Error: title was empty', value: null }, mutation: { broke: 'x', restore: 'git checkout -- src/title.ts' } }),
			null,
			'\t',
		),
	);
	write(dir, 'docs/oracles/b.json', JSON.stringify(entry('b', 'tests/e2e/b.spec.ts', ASSERT_B), null, '\t'));
	commit(dir, 'two oracles');
	const red = run(dir, GATE);
	assert.equal(red.code, 1, red.out);
	assert.match(red.out, /appears in `green\.output` TOO/);
	assert.match(red.out, /names `git checkout`/);
	write(dir, 'docs/oracles/a.json', JSON.stringify(entry('a', 'tests/e2e/a.spec.ts', ASSERT_A), null, '\t'));
	commit(dir, 'fix a');
	assert.equal(run(dir, GATE).code, 0);
});

test('breakpoints skips the red-arm manifest directory, and still counts the same number anywhere else', () => {
	const dir = fixture();
	write(dir, 'app.css', '@media (min-width: 640px) {\n\tbody { margin: 0; }\n}\n');
	init(dir, '--with-drift', '--force');
	commit(dir, 'drift install');
	const seed = run(dir, 'scripts/check-breakpoints.mjs', ['--write', '--raise-baseline']);
	assert.equal(seed.code, 0, seed.out);
	commit(dir, 'seed');
	write(dir, 'scripts/red-arms/stored-broken.css', '@media (min-width: 640px) {\n\tbody { margin: 1px; }\n}\n');
	git(dir, 'add', '-A');
	assert.equal(run(dir, 'scripts/check-breakpoints.mjs').code, 0, 'a stored broken copy is not a second place');
	write(dir, 'elsewhere/copy.css', '@media (min-width: 640px) {\n\tbody { margin: 1px; }\n}\n');
	git(dir, 'add', '-A');
	const red = run(dir, 'scripts/check-breakpoints.mjs');
	assert.equal(red.code, 1);
	assert.match(red.out, /RATCHET BROKEN {2}min-width: 640px {2}1 allowed, 2 found/);
});
