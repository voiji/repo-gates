// The untagged-deferral scan of the parked-items gate reads a file path as a
// name, not as a sentence: the oxlint note's entries name the gate's own
// scripts, and a source file may be called after a deferral word.
import './lib/home.js';
import { bdSkip } from './lib/bd.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'repo-gates.js');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
const run = (cwd, cmd, args) => {
	const r = spawnSync(cmd, args, { cwd, encoding: 'utf8' });
	return { status: r.status, out: r.stdout + r.stderr };
};
const gate = (dir) => run(dir, process.execPath, ['scripts/check-parked-items.mjs']);
const commit = (dir, msg) => {
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', msg);
};

const GATE_SCRIPTS = ['scripts/check-parked-items.mjs', 'scripts/lib/parked-evaluate.mjs', 'scripts/lib/parked-selfcheck.mjs'];

/** One phrase per alternative of DEFERRAL_WORDS; the first test below fails if the script's list differs. */
const WORDS = ['expires', 'expiring', 'will expire', 'delete this when', 'remove it once', 'TODO', 'FIXME', 'for now, until', 'temporarily', 'follow-up', 'deferred', 'parked'];

/** A host with its own oxlint config and a `.beads/` dir, the board layer installed, and the note's entries pasted in. */
function installedHost() {
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-parkedpath-'));
	writeFileSync(
		join(dir, 'package.json'),
		JSON.stringify({ name: 'fx', version: '1.0.0', type: 'module', scripts: { test: 'echo ok' }, devDependencies: { oxlint: '1.82.0', '@oxlint/plugins': '1.82.0' } }, null, 2),
	);
	writeFileSync(join(dir, '.gitignore'), 'node_modules\n');
	writeFileSync(join(dir, '.oxlintrc.json'), '{ "rules": { "no-debugger": "error" } }\n');
	mkdirSync(join(dir, 'src'));
	writeFileSync(join(dir, 'src/ok.ts'), 'export const answer: number = 42;\n');
	mkdirSync(join(dir, '.beads'));
	git(dir, 'init', '-q', '-b', 'main');
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	commit(dir, 'before the install');
	const out = execFileSync(process.execPath, [CLI, 'init', '--with-drift', '--with-board'], { cwd: dir, encoding: 'utf8' });
	// The installer inserts the entries into the strict-JSON config itself.
	const entries = JSON.parse(readFileSync(join(dir, '.oxlintrc.json'), 'utf8')).ignorePatterns;
	assert.match(out, /^ {4}\.oxlintrc\.json: added `ignorePatterns` \+=/m);
	for (const s of GATE_SCRIPTS) assert.ok(entries.includes(s), `the installer adds ${s}`);
	const cfg = { ignorePatterns: entries, overrides: [{ files: GATE_SCRIPTS, rules: {} }], rules: { 'no-debugger': 'error' } };
	writeFileSync(join(dir, '.oxlintrc.json'), `${JSON.stringify(cfg, null, '\t')}\n`);
	commit(dir, 'install and paste the note');
	return dir;
}

const skip = { skip: bdSkip() };
const pasted = (dir) => readFileSync(join(dir, '.oxlintrc.json'), 'utf8');

test('the entries the installer adds to ignorePatterns, with the same paths in overrides[].files, leave parked-items green', skip, () => {
	const dir = installedHost();
	const text = pasted(dir);
	for (const s of GATE_SCRIPTS) assert.ok(text.split(`"${s}"`).length > 2, `${s} is in ignorePatterns and in overrides`);
	const g = gate(dir);
	assert.equal(g.status, 0, g.out);
	assert.doesNotMatch(g.out, /NO CONDITION/);
});

test('a tracked file named after each deferral word is not a deferral; the same name with no such file is', skip, () => {
	const dir = installedHost();
	const list = /const DEFERRAL_WORDS =\s*(\/.*\/i);/.exec(readFileSync(join(dir, 'scripts/check-parked-items.mjs'), 'utf8'))[1];
	assert.equal(list.split('|').length, 16, 'the script holds the alternatives this test names: add a word here when it adds one');
	const names = WORDS.map((w) => `src/${w}.ts`);
	const entries = names.map((n) => `\t\t"${n}",`).join('\n');
	const config = `{\n\t"ignorePatterns": [\n${entries}\n\t]\n}\n`;
	writeFileSync(join(dir, '.oxlintrc.json'), config);
	commit(dir, 'paths that do not exist');
	const red = gate(dir);
	assert.equal(red.status, 1, red.out);
	assert.equal([...red.out.matchAll(/NO CONDITION/g)].length, names.length, 'one failure per name that is not a file');
	for (const n of names) writeFileSync(join(dir, n), 'export const x = 1;\n');
	commit(dir, 'the files exist');
	const g = gate(dir);
	assert.equal(g.status, 0, g.out);
});

test('prose with a deferral word is still red, on its own line and on the line of a path entry; a key is still red', skip, () => {
	const dir = installedHost();
	const base = pasted(dir);
	const cases = [
		['on its own line', base.replace('{\n', '{\n\t"//": "parked until Q3",\n'), /"parked"/],
		['on the line of a path entry', base.replace('"scripts/check-parked-items.mjs",', '"scripts/check-parked-items.mjs", "TODO: later",'), /"TODO"/],
		['a path-shaped string that is no file', base.replace('{\n', '{\n\t"//": "src/parked-nothing.ts",\n'), /"parked"/],
		['the word as a key', base.replace('{\n', '{\n\t"parked": true,\n'), /"parked"/],
	];
	for (const [what, text, word] of cases) {
		assert.notEqual(text, base, `${what}: the edit applied`);
		writeFileSync(join(dir, '.oxlintrc.json'), text);
		commit(dir, what);
		const r = gate(dir);
		assert.equal(r.status, 1, `${what}: ${r.out}`);
		assert.match(r.out, /deferral with NO CONDITION/, what);
		assert.match(r.out, word, what);
	}
});

test('a deferral with a condition on the line of a path entry stays green', skip, () => {
	const dir = installedHost();
	writeFileSync(
		join(dir, '.oxlintrc.json'),
		pasted(dir).replace('"scripts/check-parked-items.mjs",', '"scripts/check-parked-items.mjs", "TODO PARKED[after:2099-01-01] a dated deferral",'),
	);
	commit(dir, 'a conditioned deferral');
	const g = gate(dir);
	assert.equal(g.status, 0, g.out);
});

test('self-check: a rule that drops every quoted string, or none, makes the gate BROKEN', skip, () => {
	const dir = installedHost();
	const script = join(dir, 'scripts/check-parked-items.mjs');
	const src = readFileSync(script, 'utf8');
	const keep = "(trackedFiles.has(path) ? '' : q)";
	assert.ok(src.includes(keep), 'the rule is where this test expects it');
	for (const [what, broken] of [
		['drops every quoted string', "''"],
		['drops no quoted string', 'q'],
	]) {
		writeFileSync(script, src.replace(keep, `(${broken})`));
		const red = gate(dir);
		assert.equal(red.status, 1, `${what}: ${red.out}`);
		assert.match(red.out, /check-parked-items is BROKEN — its own self-check failed/, what);
	}
	writeFileSync(script, src);
	assert.equal(gate(dir).status, 0);
});
