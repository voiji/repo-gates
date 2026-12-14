// A re-run keeps every installed file, but a gate the plan derives since the
// first run (a linter added later, say) must still reach scripts/gates.sh: the
// installer adds the missing rows and removes nothing. An existing lefthook block
// is never edited; the jobs it lacks are printed as exact YAML.
//
// Found on a real host: oxlint and oxfmt were added after the install, and the
// re-run wrote the plugin and the lefthook blocks but left gates.sh with its old
// rows, saying nothing about it.
import './lib/home.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { addGateRows, missingLefthookJobs } from '../lib/plan.js';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'repo-gates.js');

const SH = (names, cmds) => `#!/usr/bin/env bash\nset -e\n${names}\n${cmds}\n\necho done\n`;
const row = (name, cmd = `run ${name}`) => ({ name, cmd });

test('addGateRows: a missing row goes after its nearest earlier plan neighbour; host rows stay where they are', () => {
	const text = SH('NAMES=(a c mine)', 'CMDS=(\n\t"run a"\n\t"run c"\n\t"echo mine"\n)');
	const r = addGateRows(text, [row('first'), row('a'), row('b'), row('c'), row('last')]);
	assert.deepEqual(r.added, ['first', 'b', 'last']);
	assert.match(r.text, /^NAMES=\(first a b c last mine\)$/m);
	assert.match(r.text, /^CMDS=\(\n\t"run first"\n\t"run a"\n\t"run b"\n\t"run c"\n\t"run last"\n\t"echo mine"\n\)$/m);
	assert.match(r.text, /\necho done\n$/);
});

test('addGateRows: nothing missing returns the text unchanged; a row with a CI skip or the background mark is held, not added', () => {
	const text = SH('NAMES=(a)', 'CMDS=(\n\t"run a"\n)');
	assert.deepEqual(addGateRows(text, [row('a')]), { text, added: [], held: [], runs: ['run a'] });
	const r = addGateRows(text, [row('a'), { ...row('e2e'), ciSkip: 'no browser' }, { ...row('slow'), bg: true }]);
	assert.equal(r.text, text);
	assert.deepEqual(r.held, ['e2e', 'slow']);
});

test('addGateRows: a file it cannot read unambiguously is refused and left as it is', () => {
	const uneven = SH('NAMES=(a b)', 'CMDS=(\n\t"run a"\n)');
	const r = addGateRows(uneven, [row('a'), row('b'), row('c')]);
	assert.equal(r.text, uneven);
	assert.match(r.refused, /NAMES has 2 entries and CMDS has 1/);
	assert.deepEqual(r.runs, [], 'a refused file runs nothing');
	assert.match(addGateRows('echo nothing\n', [row('a')]).refused, /no one-line NAMES/);
});

test('addGateRows: a plan row whose command a host row already runs under another name is present, whatever the indentation', () => {
	// Two-space indentation, as shfmt -i 2 or an editor writes it. The plant: `drift` names the plan's command.
	const text = SH('NAMES=(a drift)', 'CMDS=(\n  "run a"\n  "run drift-referents"\n)');
	const r = addGateRows(text, [row('a'), row('drift-referents')]);
	assert.deepEqual(r.added, [], 'the command runs once');
	assert.equal(r.text, text);
	assert.deepEqual(r.runs, ['run a', 'run drift-referents']);
	// Control: under another command it is missing, and `runs` includes it once added.
	const other = addGateRows(text, [row('a'), row('drift-referents', 'run other')]);
	assert.deepEqual(other.added, ['drift-referents']);
	assert.ok(other.runs.includes('run other'));
});

test("missingLefthookJobs: a job in repo-gates' block and not in the host's block of the same hook, with its YAML", () => {
	const host = 'pre-merge-commit:\n  commands:\n    mine:\n      run: echo hi\n    lint:\n      run: my-lint\npre-push:\n  commands:\n    x:\n      run: y\n';
	const blocks = {
		'pre-merge-commit': 'pre-merge-commit:\n  # a comment\n  commands:\n    lint:\n      run: bunx oxlint\n    format:\n      run: bunx oxfmt --check .\n      glob: "*.ts"\n',
		'pre-commit': 'pre-commit:\n  commands:\n    oxlint:\n      run: z\n',
	};
	assert.deepEqual(missingLefthookJobs(host, blocks), [{ hook: 'pre-merge-commit', name: 'format', yaml: '    format:\n      run: bunx oxfmt --check .\n      glob: "*.ts"' }]);
});

test('a re-run after oxlint, its plugins and oxfmt are added: gates.sh gains their rows and keeps a hand-added one; the lefthook note names the missing jobs', () => {
	const dir = mkdtempSync(join(tmpdir(), 'rg-rerun-rows-'));
	const git = (...a) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...a], { cwd: dir, encoding: 'utf8' });
	const pkg = { name: 'h', private: true, type: 'module', scripts: { typecheck: 'tsc --noEmit' }, devDependencies: { typescript: '6.0.3', lefthook: '2.2.2' } };
	git('init', '-q');
	git('config', 'user.email', 'test');
	git('config', 'user.name', 't');
	writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg));
	writeFileSync(join(dir, 'tsconfig.json'), '{"compilerOptions":{"strict":true,"noEmit":true}}');
	writeFileSync(join(dir, 'bun.lock'), '');
	writeFileSync(join(dir, 'lefthook.yml'), 'pre-merge-commit:\n  commands:\n    mine:\n      run: echo hi\n');
	git('add', '-A');
	git('commit', '-qm', 'base');
	const init = () => spawnSync(process.execPath, [CLI, 'init', '--no-ai'], { cwd: dir, encoding: 'utf8' });
	assert.equal(init().status, 0);
	const sh = join(dir, 'scripts', 'gates.sh');
	const first = readFileSync(sh, 'utf8');
	assert.doesNotMatch(first, /oxlint/);
	writeFileSync(sh, first.replace(/^NAMES=\((.*)\)$/m, 'NAMES=($1 mine)').replace(/^CMDS=\(\n([\s\S]*?)\n\)$/m, 'CMDS=(\n$1\n\t"echo mine"\n)'));
	git('add', '-A');
	git('commit', '-qm', 'install');
	pkg.devDependencies = { ...pkg.devDependencies, oxlint: '1.96.0', '@oxlint/plugins': '1.96.0', oxfmt: '0.81.0' };
	writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg));
	git('commit', '-qam', 'tools');

	const again = init();
	assert.equal(again.status, 0, again.stderr);
	const out = again.stdout + again.stderr;
	const after = readFileSync(sh, 'utf8');
	assert.match(after, /^NAMES=\(dedupe-check oxfmt-check slop-check oxlint-check ci-skips hook-receipts type-check mine\)$/m);
	assert.match(after, /\t"bunx oxlint --deny-warnings"\n/);
	assert.match(after, /\t"echo mine"\n\)$/m);
	assert.match(out, /scripts\/gates\.sh \(\+ oxfmt-check, slop-check, oxlint-check\)/);
	assert.match(out, /lefthook\.yml lacks these jobs[^\n]*\n[^\n]*\n {4}under `pre-merge-commit:`:\n {4}lint:\n {6}run: bunx oxlint --deny-warnings\n {4}format:\n {6}run: bunx oxfmt --check \./);
	assert.equal(spawnSync('bash', ['-n', sh]).status, 0);

	git('commit', '-qam', 'rerun');
	const third = init();
	assert.doesNotMatch(third.stdout + third.stderr, /scripts\/gates\.sh \(\+/);
	assert.equal(readFileSync(sh, 'utf8'), after);
});
