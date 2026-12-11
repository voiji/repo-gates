// The docledger layer (`--with-docledger`): a "Last step of a lane: docledger" section in LANES.md, and the
// docledger-step gate row that refuses a lane with no recorded step (test/docledger-step.test.js judges the gate).
// It needs the lane parts, which write LANES.md.
// Opt-in: never inferred, never added by --all, kept at a re-run once LANES.md holds the section. A host
// with the script of the old layer (a gate row that ran `docledger-check --verify-receipt`) keeps the layer
// and gets a note that names what to remove by hand.
import './lib/home.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { DOCLEDGER_MARKER, OLD_DOCLEDGER_SCRIPT } from '../lib/layers.js';
import { RECORD } from '../lib/installed.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLI = join(ROOT, 'bin', 'repo-gates.js');
const KEPT = `docledger: kept, found LANES.md (${DOCLEDGER_MARKER})`;
const NEEDS_LANES = 'its section goes in LANES.md, and the lane parts are not installed; add --with-lanes';
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
const commit = (dir, msg) => {
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', msg);
};
/** Run the installer; never throws. */
const init = (dir, ...flags) => {
	const r = spawnSync(process.execPath, [CLI, 'init', ...flags], { cwd: dir, encoding: 'utf8' });
	return { status: r.status, out: `${r.stdout}${r.stderr}`, stdout: r.stdout };
};
const planOf = (dir, ...flags) => JSON.parse(init(dir, '--plan-json', ...flags).stdout);

/** A scratch host with no linter and no Playwright, with `files` committed. Removed after the test. */
function host(t, files = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-docledger-'));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'fx', version: '1.0.0', scripts: { test: 'echo ok' } }, null, 2));
	for (const [rel, text] of Object.entries(files)) {
		mkdirSync(dirname(join(dir, rel)), { recursive: true });
		writeFileSync(join(dir, rel), text);
	}
	git(dir, 'init', '-q');
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	commit(dir, 'init');
	return dir;
}
/** A host installed with `flags`, committed. */
function installed(t, ...flags) {
	const dir = host(t);
	const r = init(dir, ...flags);
	assert.equal(r.status, 0, r.out);
	commit(dir, 'gates');
	return dir;
}
const lanesMd = (dir) => readFileSync(join(dir, 'LANES.md'), 'utf8');
const headings = (text) => text.split('\n').filter((l) => l === DOCLEDGER_MARKER).length;
const docledgerLine = (out) =>
	out
		.split('\n')
		.map((l) => l.trim())
		.find((l) => l.startsWith('docledger:')) ?? '';

test('the docledger-step row is there exactly when the layer is on; the old row never', (t) => {
	const dir = host(t);
	for (const [flags, on] of [
		[[], false],
		[['--with-docledger'], false],
		[['--with-lanes', '--with-docledger'], true],
		[['--all'], false],
		[['--all', '--with-docledger'], true],
		[['--with-lanes', '--with-ai', '--with-docledger'], true],
	]) {
		const json = planOf(dir, ...flags);
		assert.ok(!json.gates.some((g) => g.name === 'docledger'), `${flags}: no old row`);
		assert.equal(
			json.gates.some((g) => g.name === 'docledger-step'),
			on,
			`${flags}: docledger-step row ${on ? 'on' : 'off'}`,
		);
		const dry = init(dir, '--dry-run', ...flags);
		assert.equal(dry.status, 0, dry.out);
		assert.doesNotMatch(dry.out, /verify-receipt/, `${flags}: no receipt`);
	}
	const dir2 = installed(t, '--with-lanes', '--with-docledger');
	assert.equal(existsSync(join(dir2, OLD_DOCLEDGER_SCRIPT)), false);
	assert.ok(existsSync(join(dir2, 'scripts/check-docledger-step.mjs')));
	assert.match(readFileSync(join(dir2, 'scripts/gates.sh'), 'utf8'), /check-docledger-step\.mjs/);
	assert.match(readFileSync(join(dir2, 'lefthook.yml'), 'utf8'), /pre-merge-commit:[\s\S]*docledger-step:\n\s+run: node scripts\/check-docledger-step\.mjs/);
});

test('without --with-docledger: no section in LANES.md, and a line naming the flag; never inferred on', (t) => {
	const dir = installed(t, '--with-lanes');
	assert.equal(headings(lanesMd(dir)), 0);
	assert.doesNotMatch(lanesMd(dir), /docledger/);
	assert.equal(docledgerLine(init(dir, '--dry-run').out), 'docledger: not installed; add --with-docledger to install it');
	const json = planOf(dir);
	assert.equal(json.layers.docledger.on, false);
	assert.equal(json.layers.docledger.flag, '--with-docledger');
	assert.equal(json.inferred.docledger.on, false, 'opt-in: never inferred');
	assert.ok(!json.inferred.flags.includes('--with-docledger'));
});

test('--with-lanes --with-docledger: the section is in LANES.md once, after the teardown and before the lane table, with no marker left', (t) => {
	const dir = installed(t, '--with-lanes', '--with-ai', '--with-docledger');
	const text = lanesMd(dir);
	assert.equal(headings(text), 1);
	assert.doesNotMatch(text, /repo-gates:/, 'the layer markers are resolved away');
	assert.ok(text.indexOf('## Lane teardown') < text.indexOf(DOCLEDGER_MARKER));
	assert.ok(text.indexOf(DOCLEDGER_MARKER) < text.indexOf('## Lanes'));
	assert.match(text, /Follow `node_modules\/docledger\/skills\/docledger\/SKILL\.md`/);
	assert.match(text, /Any\nagent can do the step/, 'no agent is named as the one that runs it');
	assert.match(text, /not that the review ran or what it found\.\n\n## Lanes/);
	// The process section points at it, and holds no copy of the steps.
	const doc = readFileSync(join(dir, 'CLAUDE.md'), 'utf8');
	assert.match(doc, /^5\. \*\*Run the last step of a lane\*\*, "Last step of a lane: docledger" in `LANES\.md`\.$/m);
	assert.doesNotMatch(doc, /SKILL\.md/);
	const json = planOf(dir, '--with-docledger');
	assert.equal(json.layers.docledger.on, true);
	assert.equal(json.layers.docledger.line, 'docledger: installed');
	assert.equal(json.layers.docledger.prerequisites.met, true);
});

test('the docledger package is a missing-package row of the layer, offered like any other, and gone once it is a devDependency', (t) => {
	const dir = installed(t, '--with-lanes');
	assert.ok(!planOf(dir).missingPackages.some((m) => m.id === 'docledger'), 'no layer, no row');

	const row = planOf(dir, '--with-docledger').missingPackages.find((m) => m.id === 'docledger');
	assert.ok(row, 'the layer offers the package');
	assert.deepEqual(row.layers, ['docledger']);
	assert.equal(row.part, 'docledger');
	assert.equal(row.command, 'npm i -D docledger');
	assert.match(row.needs, /Bun 1\.4\.4 or later/);
	const plan = planOf(dir, '--with-docledger');
	assert.equal(plan.inferred.packages.find((p) => p.id === 'docledger').answer, 'skip', 'inferred mode installs no package but oxc-parser');

	const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
	pkg.devDependencies = { ...pkg.devDependencies, docledger: '^0.3.0' };
	writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg));
	assert.ok(!planOf(dir, '--with-docledger').missingPackages.some((m) => m.id === 'docledger'), 'declared: no row');
});

test('without the flag the process section has no pointer to the docledger step', (t) => {
	const dir = installed(t, '--with-lanes', '--with-ai');
	assert.doesNotMatch(readFileSync(join(dir, 'CLAUDE.md'), 'utf8'), /docledger/);
});

test('a re-run without the flag keeps it: LANES.md holds the heading, also under --force', (t) => {
	const dir = installed(t, '--with-lanes', '--with-docledger');
	const again = init(dir);
	assert.equal(again.status, 0, again.out);
	assert.equal(docledgerLine(again.out), KEPT);
	const json = planOf(dir);
	assert.equal(json.layers.docledger.on, true);
	assert.equal(json.layers.docledger.removable, false, 'the installer never removes it');
	assert.deepEqual(json.layers.docledger.onDisk, { found: true, marker: `LANES.md (${DOCLEDGER_MARKER})` });
	assert.deepEqual(json.inferred.docledger, { on: true, evidence: `LANES.md (${DOCLEDGER_MARKER})` });
	const forced = init(dir, '--force');
	assert.equal(forced.status, 0, forced.out);
	assert.equal(headings(lanesMd(dir)), 1, 'a rewritten LANES.md still holds the section');
});

test('--all does not add it', (t) => {
	const dir = host(t);
	const r = init(dir, '--all', '--dry-run');
	assert.equal(r.status, 0, r.out);
	assert.equal(docledgerLine(r.out), 'docledger: not installed; add --with-docledger to install it');
	const all = installed(t, '--all');
	assert.equal(headings(lanesMd(all)), 0);
});

test('a .repo-gates.json answer of on turns it on where lanes is on, and its flags install the section', (t) => {
	const dir = host(t, { '.repo-gates.json': JSON.stringify({ layers: { lanes: 'on', docledger: 'on' } }) });
	const json = planOf(dir);
	assert.deepEqual(json.inferred.docledger, { on: true, evidence: '.repo-gates.json' });
	assert.deepEqual(json.inferred.flags, ['--with-lanes', '--with-docledger']);
	const r = init(dir, ...json.inferred.flags);
	assert.equal(r.status, 0, r.out);
	assert.equal(docledgerLine(r.out), 'docledger: installed');
	assert.equal(headings(lanesMd(dir)), 1);
});

test('a .repo-gates.json answer of on with lanes off is not inferred on, and the evidence says why', (t) => {
	const dir = host(t, { '.repo-gates.json': JSON.stringify({ layers: { docledger: 'on' } }) });
	const json = planOf(dir);
	assert.equal(json.inferred.docledger.on, false);
	assert.equal(json.inferred.docledger.evidence, '.repo-gates.json turns it on, but the lanes layer is off, and its section goes in LANES.md');
	assert.ok(!json.inferred.flags.includes('--with-docledger'));
});

test('--with-docledger without the lane parts installs nothing of it, and the line names --with-lanes (no refusal)', (t) => {
	const dir = host(t);
	const r = init(dir, '--with-docledger');
	assert.equal(r.status, 0, r.out);
	assert.equal(docledgerLine(r.out), `docledger: not installed: ${NEEDS_LANES}`);
	assert.equal(existsSync(join(dir, 'LANES.md')), false);
	const json = planOf(dir, '--with-docledger');
	assert.equal(json.layers.docledger.on, false);
	assert.deepEqual(json.layers.docledger.prerequisites, { met: false, reason: 'the lane parts are not installed: the section goes in LANES.md' });
});

test('--with-docledger on a host whose LANES.md exists: the section is appended once, and --dry-run writes nothing', (t) => {
	const dir = installed(t, '--with-lanes');
	const before = lanesMd(dir);
	const dry = init(dir, '--with-docledger', '--dry-run');
	assert.match(dry.out, /LANES\.md \(docledger section appended\)/);
	assert.equal(lanesMd(dir), before, 'the dry run wrote nothing');
	const r = init(dir, '--with-docledger');
	assert.equal(r.status, 0, r.out);
	assert.match(r.out, /LANES\.md \(docledger section appended\)/);
	const text = lanesMd(dir);
	assert.ok(text.startsWith(before), 'the host text is kept as it was');
	assert.equal(headings(text), 1);
	assert.doesNotMatch(text, /repo-gates:/);
	const again = init(dir, '--with-docledger');
	assert.equal(again.status, 0, again.out);
	assert.doesNotMatch(again.out, /docledger section appended/);
	assert.equal(lanesMd(dir), text, 'a second run does not append it again');
});

test('a host with the script of the old layer: kept, the section reaches LANES.md, and a note names what to remove; the script is not deleted', (t) => {
	const dir = installed(t, '--with-lanes');
	writeFileSync(join(dir, OLD_DOCLEDGER_SCRIPT), '// the old docledger gate\n');
	const record = JSON.parse(readFileSync(join(dir, RECORD), 'utf8'));
	record.files[OLD_DOCLEDGER_SCRIPT] = '000000000000';
	writeFileSync(join(dir, RECORD), `${JSON.stringify(record, null, '\t')}\n`);
	commit(dir, 'the old docledger layer');

	const r = init(dir);
	assert.equal(r.status, 0, r.out);
	assert.equal(docledgerLine(r.out), `docledger: kept, found ${OLD_DOCLEDGER_SCRIPT}`);
	assert.match(r.out, /docledger: scripts\/check-docledger\.mjs is the gate row of an older repo-gates\. docledger no longer has\n\s+`--verify-receipt`, so that row fails with exit 2/);
	assert.match(r.out, /Remove these by hand:\n\s+scripts\/check-docledger\.mjs\n/);
	assert.match(r.out, /`docledger` in NAMES and its command in CMDS/);
	assert.match(r.out, /`docledger` in CI_SKIP_NAMES and its reason in CI_SKIP_WHY/);
	assert.ok(existsSync(join(dir, OLD_DOCLEDGER_SCRIPT)), 'the installer never deletes a host file');
	assert.equal(headings(lanesMd(dir)), 1, 'the section reaches the kept LANES.md');
	commit(dir, 're-run');

	// The owner removes the old script: the layer stays on, found by its heading, and the note and the record entry go.
	rmSync(join(dir, OLD_DOCLEDGER_SCRIPT));
	commit(dir, 'remove the old docledger gate');
	const after = init(dir);
	assert.equal(after.status, 0, after.out);
	assert.equal(docledgerLine(after.out), KEPT);
	assert.doesNotMatch(after.out, /gate row of an older repo-gates/);
	assert.ok(!(OLD_DOCLEDGER_SCRIPT in JSON.parse(readFileSync(join(dir, RECORD), 'utf8')).files));
});
