// Prettier, oxfmt and plain oxlint are detected and wired the way Biome and ESLint
// are: a gate row, a pre-commit fixer where the tool can write, a place in the
// pre-merge-commit hook. Two formatters over the same files is decided by a fixed
// order, never by installing both fixers.
//
// Every fact about a tool's command line, exit codes and config names is held against
// the REAL tool, borrowed from repo-gates' own node_modules (prettier 3.10.1, oxfmt
// 0.81.0, oxlint 1.82.0, biome 2.5.12, lefthook 2.1.12). Those are devDependencies
// of repo-gates for this reason: a skipped test measures nothing.
//
// The inversion tests follow reference/prove.md: the plant, the file and the red
// line are READ from the table there, so the document the skill hands an agent is the
// one that ran.
import './lib/home.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { test } from 'node:test';
import { borrow } from './lib/borrow.js';
import * as plan from '../lib/plan.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLI = join(ROOT, 'bin', 'repo-gates.js');
const PROVE = readFileSync(join(ROOT, 'skills', 'setup-gates', 'reference', 'prove.md'), 'utf8');

const NEEDS = ['.bin/prettier', '.bin/oxfmt', '.bin/oxlint', '.bin/biome', '.bin/lefthook'];
const { dir: UP, skip } = borrow(NEEDS);
const bin = (name) => join(UP ?? '', '.bin', name);

/** The child environment: the inherited one without git's repository pointers, which a hook run from a linked worktree exports. */
const scrubbed = (extra = {}) => {
	const env = { ...process.env, ...extra };
	for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete env[k];
	return env;
};
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: scrubbed() }).trim();
const quietGit = (cwd, ...args) => git(cwd, '-c', 'core.hooksPath=/dev/null', ...args);
const read = (dir, rel) => readFileSync(join(dir, rel), 'utf8');
const tmp = (what) => mkdtempSync(join(tmpdir(), `repo-gates-fmt-${what}-`));
/** The one way this file spawns a tool in a scratch host: text out, git's repository pointers dropped. */
const run = (cmd, args, cwd, extra = {}) => spawnSync(cmd, args, { cwd, encoding: 'utf8', env: scrubbed(extra) });
const exit = run;

/** A committed host on main with `devDependencies` and any extra `files` ({ rel: text }). */
function host(devDependencies = {}, files = {}) {
	const dir = tmp('host');
	writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'fx', version: '1.0.0', type: 'module', scripts: { test: 'echo ok' }, devDependencies }, null, 2));
	writeFileSync(join(dir, '.gitignore'), 'node_modules\n');
	mkdirSync(join(dir, 'src'));
	writeFileSync(join(dir, 'src/ok.ts'), 'export const answer: number = 42;\n');
	for (const [rel, body] of Object.entries(files)) writeFileSync(join(dir, rel), body);
	git(dir, 'init', '-q', '-b', 'main');
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	git(dir, 'add', '-A');
	quietGit(dir, 'commit', '-qm', 'init');
	return dir;
}
const init = (dir, ...args) => execFileSync(process.execPath, [CLI, 'init', ...args], { cwd: dir, encoding: 'utf8', env: scrubbed() });
const gateNames = (dir) =>
	read(dir, 'scripts/gates.sh')
		.match(/^NAMES=\((.*)\)$/m)[1]
		.split(' ');
const gateCmds = (dir) =>
	[
		...read(dir, 'scripts/gates.sh')
			.match(/^CMDS=\(\n([\s\S]*?)\n\)/m)[1]
			.matchAll(/"([^"]*)"/g),
	].map((m) => m[1]);
const yml = (dir) => read(dir, 'lefthook.yml');
/** The text of one top-level lefthook block. */
/** The jobs of a lefthook block: what follows `commands:`, past the explanatory comment. */
const jobsOf = (text) => text.slice(text.indexOf('  commands:'));
const block = (text, key) => new RegExp(`^${key}:\\n[\\s\\S]*?(?=\\n\\S|(?![\\s\\S]))`, 'm').exec(text)?.[0] ?? '';

/** Lend borrowed tools to a host, the way an install would have put them: `npx <tool>` resolves locally. */
function lend(dir, tools) {
	mkdirSync(join(dir, 'node_modules/.bin'), { recursive: true });
	const pkgs = { prettier: ['prettier'], oxfmt: ['oxfmt'], oxlint: ['oxlint'], biome: ['@biomejs/biome'], lefthook: ['lefthook'] };
	for (const t of tools) {
		for (const p of pkgs[t]) {
			mkdirSync(dirname(join(dir, 'node_modules', p)), { recursive: true });
			if (!existsSync(join(dir, 'node_modules', p))) symlinkSync(join(UP, p), join(dir, 'node_modules', p));
		}
		symlinkSync(readlinkSync(bin(t)), join(dir, 'node_modules/.bin', t));
	}
}
const gatesOf = (dir) => {
	const r = run('bash', ['scripts/gates.sh'], dir);
	// Prettier colors its `[warn]` lines where it detects CI (GITHUB_ACTIONS), and the gate log keeps the codes.
	// Read the text a person sees.
	return { ok: r.status === 0, out: stripVTControlCharacters(`${r.stdout}${r.stderr}`) };
};
const commitAll = (dir, msg) => {
	quietGit(dir, 'add', '-A');
	quietGit(dir, 'commit', '-qm', msg);
};

// ------------------------------------------------------------ detection ---

/** One config form: the file name and a body that sets `semi: false`. */
const body = (name) => {
	if (name === 'package.yaml') return 'name: x\nprettier:\n  semi: false\n';
	if (/\.toml$/.test(name)) return 'semi = false\n';
	if (/\.ya?ml$/.test(name)) return 'semi: false\n';
	if (/\.c[jt]s$/.test(name)) return 'module.exports = { semi: false };\n';
	if (/\.[mc]?[jt]s$/.test(name)) return 'export default { semi: false };\n';
	return '{"semi":false}\n';
};
// What prettier 3.10.1 reads (each is run against the real tool below), and near misses it does not.
const PRETTIER_READS = [
	'.prettierrc',
	'.prettierrc.json',
	'.prettierrc.yaml',
	'.prettierrc.yml',
	'.prettierrc.json5',
	'.prettierrc.js',
	'.prettierrc.cjs',
	'.prettierrc.mjs',
	'.prettierrc.ts',
	'.prettierrc.cts',
	'.prettierrc.mts',
	'.prettierrc.toml',
	'prettier.config.js',
	'prettier.config.cjs',
	'prettier.config.mjs',
	'prettier.config.ts',
	'prettier.config.cts',
	'prettier.config.mts',
];
const PRETTIER_IGNORES = ['.prettierrc.jsonc', 'prettier.config.json', 'prettier.config.yaml', '.prettier.json', 'prettier.json', '.prettierrc.txt'];
// oxfmt 0.81.0 reads these four by name; `-c` reads any path, which no detection can see.
const OXFMT_READS = ['.oxfmtrc.json', '.oxfmtrc.jsonc', 'oxfmt.config.ts', 'oxfmt.config.mts'];
const OXFMT_IGNORES = ['.oxfmtrc', 'oxfmt.json', 'oxfmt.jsonc', 'oxfmt.config.json', 'oxfmt.config.js', 'oxfmt.config.mjs', 'oxfmt.config.cjs', '.oxfmtrc.js'];

/** Does the real tool, run in a directory holding only `name`, apply `semi: false` to a file that is clean only with it? */
function reads(tool, name, packageJson = '{"name":"x"}') {
	const dir = tmp('reads');
	writeFileSync(join(dir, 'package.json'), name === 'package.yaml' ? '{}' : packageJson);
	writeFileSync(join(dir, 'a.js'), 'const a = { b: 1 }\n');
	if (name) writeFileSync(join(dir, name), body(name));
	const r = exit(bin(tool), ['--check', 'a.js'], dir);
	rmSync(dir, { recursive: true, force: true });
	return r.status === 0;
}

test('prettier: the config forms the installed prettier reads are the forms detection reads; near misses are not', { skip }, () => {
	for (const name of PRETTIER_READS) assert.ok(reads('prettier', name), `prettier 3.10.1 does not read ${name}`);
	assert.ok(reads('prettier', null, '{"name":"x","prettier":{"semi":false}}'), 'prettier does not read the package.json key');
	assert.ok(reads('prettier', 'package.yaml'), 'prettier does not read the package.yaml key');
	for (const name of PRETTIER_IGNORES) assert.ok(!reads('prettier', name), `prettier 3.10.1 reads ${name}`);

	for (const name of PRETTIER_READS) {
		const dir = tmp('pdet');
		writeFileSync(join(dir, 'package.json'), '{"name":"x"}');
		writeFileSync(join(dir, name), body(name));
		assert.equal(plan.detect(dir).prettier, true, `${name} is not detected`);
	}
	for (const [label, files] of [
		['the package.json key', { 'package.json': '{"name":"x","prettier":{"semi":false}}' }],
		['a package.json key naming a shared config', { 'package.json': '{"name":"x","prettier":"@x/prettier-config"}' }],
		['the package.yaml key', { 'package.json': '{"name":"x"}', 'package.yaml': 'name: x\nprettier:\n  semi: false\n' }],
		['the dependency', { 'package.json': '{"name":"x","devDependencies":{"prettier":"3.10.1"}}' }],
	]) {
		const dir = tmp('pdet');
		for (const [f, t] of Object.entries(files)) writeFileSync(join(dir, f), t);
		assert.equal(plan.detect(dir).prettier, true, `${label} is not detected`);
	}
	for (const name of PRETTIER_IGNORES) {
		const dir = tmp('pdet');
		writeFileSync(join(dir, 'package.json'), '{"name":"x"}');
		writeFileSync(join(dir, name), body(name));
		assert.equal(plan.detect(dir).prettier, false, `${name} is detected, and prettier does not read it`);
	}
	const none = tmp('pdet');
	writeFileSync(join(none, 'package.json'), '{"name":"x","scripts":{"prettier":"echo"},"description":"prettier"}');
	assert.equal(plan.detect(none).prettier, false, 'a script or a word named prettier is not prettier');
	const yaml = tmp('pdet');
	writeFileSync(join(yaml, 'package.json'), '{"name":"x"}');
	writeFileSync(join(yaml, 'package.yaml'), 'name: x\ndescription: not prettier: here\n  prettier: nested\n');
	assert.equal(plan.detect(yaml).prettier, false, 'a package.yaml with no top-level prettier key is not prettier');
});

test('oxfmt: the config names the installed oxfmt reads are the names detection reads; near misses are not', { skip }, () => {
	for (const name of OXFMT_READS) assert.ok(reads('oxfmt', name), `oxfmt 0.81.0 does not read ${name}`);
	for (const name of OXFMT_IGNORES) assert.ok(!reads('oxfmt', name), `oxfmt 0.81.0 reads ${name}`);
	for (const name of OXFMT_READS) {
		const dir = tmp('odet');
		writeFileSync(join(dir, 'package.json'), '{"name":"x"}');
		writeFileSync(join(dir, name), body(name));
		assert.equal(plan.detect(dir).oxfmt, true, `${name} is not detected`);
	}
	for (const name of OXFMT_IGNORES) {
		const dir = tmp('odet');
		writeFileSync(join(dir, 'package.json'), '{"name":"x"}');
		writeFileSync(join(dir, name), body(name));
		assert.equal(plan.detect(dir).oxfmt, false, `${name} is detected, and oxfmt does not read it`);
	}
	const dep = tmp('odet');
	writeFileSync(join(dep, 'package.json'), '{"name":"x","devDependencies":{"oxfmt":"0.81.0"}}');
	assert.equal(plan.detect(dep).oxfmt, true, 'the dependency is not detected');
	// oxfmt takes no package.json key: a key there is not read, so it is not detected.
	assert.ok(!reads('oxfmt', null, '{"name":"x","oxfmt":{"semi":false}}'), 'oxfmt now reads a package.json key: detect it');
	const key = tmp('odet');
	writeFileSync(join(key, 'package.json'), '{"name":"x","oxfmt":{"semi":false}}');
	assert.equal(plan.detect(key).oxfmt, false);
});

test("oxlint: the dependency or an .oxlintrc.json is the host's linter; the plugin-carrying flag stays the dependency", () => {
	const dep = tmp('oxdet');
	writeFileSync(join(dep, 'package.json'), '{"name":"x","devDependencies":{"oxlint":"1.82.0"}}');
	assert.deepEqual([plan.detect(dep).oxlint, plan.detect(dep).oxlintTool], [true, true]);
	const cfg = tmp('oxdet');
	writeFileSync(join(cfg, 'package.json'), '{"name":"x"}');
	writeFileSync(join(cfg, '.oxlintrc.json'), '{"rules":{}}');
	// d.oxlint is what the anti-slop plugin install keys on (it needs the dependency's version): unchanged.
	assert.deepEqual([plan.detect(cfg).oxlint, plan.detect(cfg).oxlintTool], [false, true]);
	const none = tmp('oxdet');
	writeFileSync(join(none, 'package.json'), '{"name":"x"}');
	assert.deepEqual([plan.detect(none).oxlint, plan.detect(none).oxlintTool], [false, false]);
});

// -------------------------------------- what each tool really does (measured) ---

const MISFORMATTED = 'export const planted  =   {a:1}\n';

test('measured: the exit codes the gate rows rely on, on a format error and on a clean file', { skip }, () => {
	const dir = tmp('exit');
	writeFileSync(join(dir, 'package.json'), '{"name":"x"}\n');
	writeFileSync(join(dir, 'bad.js'), MISFORMATTED);
	writeFileSync(join(dir, 'ok.js'), 'export const ok = { a: 1 };\n');
	writeFileSync(join(dir, 'note.zzz'), 'hello   world\n');
	mkdirSync(join(dir, 'node_modules/dep'), { recursive: true });
	writeFileSync(join(dir, 'node_modules/dep/x.js'), MISFORMATTED);
	const code = (tool, ...args) => exit(bin(tool), args, dir).status;
	assert.equal(code('prettier', '--check', 'bad.js'), 1);
	assert.equal(code('prettier', '--check', 'ok.js'), 0);
	assert.equal(code('prettier', '--check', '.'), 1, 'prettier --check . walks the tree');
	assert.equal(exit(bin('prettier'), ['--check', '.'], dir).stdout.includes('node_modules'), false, 'prettier skips node_modules by default');
	assert.equal(code('oxfmt', '--check', 'bad.js'), 1);
	assert.equal(code('oxfmt', '--check', 'ok.js'), 0);
	const ox = exit(bin('oxfmt'), ['--check', '.'], dir);
	assert.equal(ox.status, 1);
	assert.ok(!/node_modules/.test(ox.stdout), 'oxfmt skips node_modules by default');
	// Staged files of a type the tool does not know: prettier needs --ignore-unknown, oxfmt needs --no-error-on-unmatched-pattern.
	assert.equal(code('prettier', '--write', 'note.zzz'), 2);
	assert.equal(code('prettier', '--write', '--ignore-unknown', 'note.zzz'), 0);
	assert.equal(code('oxfmt', '--write', 'note.zzz'), 2);
	assert.equal(code('oxfmt', '--write', '--no-error-on-unmatched-pattern', 'note.zzz'), 0);
	assert.equal(read(dir, 'note.zzz'), 'hello   world\n', 'neither touched the unknown file');
	rmSync(dir, { recursive: true, force: true });
});

test('measured: oxlint with no config reports a debugger statement and exits 0 unless warnings fail; it fixes only the safe rules; it walks node_modules unless git ignores it', { skip }, () => {
	const dir = tmp('oxexit');
	git(dir, 'init', '-q');
	writeFileSync(join(dir, 'package.json'), '{"name":"x"}\n');
	writeFileSync(join(dir, 'err.js'), 'debugger;\nexport const a = 1;\n');
	writeFileSync(join(dir, 'ok.js'), 'export const a = 1;\n');
	writeFileSync(join(dir, 'note.zzz'), 'hello\n');
	mkdirSync(join(dir, 'node_modules/dep'), { recursive: true });
	writeFileSync(join(dir, 'node_modules/dep/x.js'), 'debugger;\n');
	const ox = (...args) => exit(bin('oxlint'), args, dir);
	const defaults = ox('err.js');
	assert.equal(defaults.status, 0, 'the default level of every rule is warn: the plain command can never go red');
	assert.match(defaults.stdout, /eslint\(no-debugger\)/, 'it does report it');
	assert.equal(ox('--deny-warnings', 'err.js').status, 1);
	assert.equal(ox('--deny-warnings', 'ok.js').status, 0);
	assert.equal(ox('--fix', 'note.zzz').status, 1, 'only unknown files staged: "No files found to lint" is an error');
	assert.equal(ox('--fix', '--no-error-on-unmatched-pattern', 'note.zzz').status, 0);
	assert.equal(ox('--deny-warnings', '.').stdout.includes('node_modules/dep/x.js'), true, 'oxlint walks node_modules when nothing ignores it');
	writeFileSync(join(dir, '.gitignore'), 'node_modules\n');
	assert.equal(ox('--deny-warnings', '.').stdout.includes('node_modules/dep/x.js'), false, 'the .gitignore every host has keeps it out');
	writeFileSync(join(dir, '.oxlintrc.json'), '{"rules":{"no-var":"error","prefer-const":"error","eqeqeq":"error"}}');
	writeFileSync(join(dir, 'fix.js'), 'var q = 1;\nlet y = 1;\nexport const e = y == 2;\nexport { q };\n');
	const fixed = ox('--fix', 'fix.js');
	assert.equal(fixed.status, 1, 'an unfixable finding (eqeqeq has only a suggestion) still fails');
	assert.equal(read(dir, 'fix.js'), 'const q = 1;\nconst y = 1;\nexport const e = y == 2;\nexport { q };\n', '--fix applies the safe fixes and leaves the suggestion alone');
	assert.equal(ox('--fix', 'fix.js').status, 1);
	assert.equal(read(dir, 'fix.js'), 'const q = 1;\nconst y = 1;\nexport const e = y == 2;\nexport { q };\n', 'a second --fix changes nothing');
	rmSync(dir, { recursive: true, force: true });
});

test('measured: two formatters over one file undo each other, except biome with its formatter turned off', { skip }, () => {
	const dir = tmp('pairs');
	writeFileSync(join(dir, 'package.json'), '{"name":"x"}\n');
	const SRC = 'const o = {a: 1, b: [1,2,3]}\nfunction f(x) { if (x) { return \'a\' } else { return "b" } }\nexport default [o, f]\n';
	const fix = {
		biome: (f) => exit(bin('biome'), ['check', '--write', f], dir),
		prettier: (f) => exit(bin('prettier'), ['--write', f], dir),
		oxfmt: (f) => exit(bin('oxfmt'), ['--write', f], dir),
	};
	const check = {
		biome: (f) => exit(bin('biome'), ['check', f], dir).status,
		prettier: (f) => exit(bin('prettier'), ['--check', f], dir).status,
		oxfmt: (f) => exit(bin('oxfmt'), ['--check', f], dir).status,
	};
	for (const [a, b] of [
		['biome', 'prettier'],
		['prettier', 'biome'],
		['biome', 'oxfmt'],
		['oxfmt', 'biome'],
	]) {
		writeFileSync(join(dir, 's.js'), SRC);
		assert.equal(fix[a]('s.js').status, 0);
		assert.equal(check[a]('s.js'), 0, `${a}'s own check is green after its own fixer`);
		assert.equal(check[b]('s.js'), 1, `${b} --check is red on ${a}'s output: two fixers would fight, and one gate row would sit red`);
	}
	// Prettier and oxfmt share defaults, so on default config they agree; one config key (semi: false) is enough to split them.
	writeFileSync(join(dir, 's.js'), SRC);
	fix.prettier('s.js');
	assert.equal(check.oxfmt('s.js'), 0, 'prettier and oxfmt agree on default options');
	writeFileSync(join(dir, '.prettierrc'), '{"semi":false}\n');
	writeFileSync(join(dir, 's.js'), SRC);
	fix.prettier('s.js');
	assert.equal(check.oxfmt('s.js'), 1, 'with one prettier option set, oxfmt (which does not read .prettierrc) disagrees');
	rmSync(join(dir, '.prettierrc'));
	// Biome with the formatter off lints and organises imports and leaves the layout alone: it does not fight.
	writeFileSync(join(dir, 'biome.json'), '{"formatter":{"enabled":false}}\n');
	writeFileSync(join(dir, 's.js'), SRC);
	assert.equal(fix.biome('s.js').status, 0);
	assert.equal(read(dir, 's.js'), SRC, 'biome with its formatter off does not touch the layout');
	fix.prettier('s.js');
	assert.equal(check.biome('s.js'), 0, 'biome (formatter off) stays green after prettier');
	assert.equal(check.prettier('s.js'), 0);
	rmSync(dir, { recursive: true, force: true });
});

// ----------------------------------------------- gate rows, fixers, merge ---

test('prettier: a prettier-check row, a staged fixer that stages what it rewrites, a merge-time format job that does not write', () => {
	const dir = host({ prettier: '3.10.1' });
	const out = init(dir);
	assert.match(out, /detected\s+.*prettier/);
	assert.match(out, /prettier-check\s+npx prettier --check \./);
	assert.deepEqual(gateNames(dir), ['prettier-check', 'ci-skips', 'test']);
	assert.ok(gateCmds(dir).includes('npx prettier --check .'));
	const pre = block(yml(dir), 'pre-commit');
	assert.match(pre, /^ {2}parallel: false$/m);
	assert.match(pre, /^ {4}prettier:\n {6}run: npx prettier --write --ignore-unknown \{staged_files\}\n {6}stage_fixed: true$/m);
	const merge = block(yml(dir), 'pre-merge-commit');
	assert.match(merge, /^ {4}format:\n {6}run: npx prettier --check \.$/m);
	assert.doesNotMatch(jobsOf(merge), /--write|--fix/, 'a merge job never writes');
	assert.doesNotMatch(merge, /^ {4}lint:/m, 'prettier is not a linter');
});

test('oxfmt: an oxfmt-check row, a staged fixer, a merge-time format job', () => {
	const dir = host({ oxfmt: '0.81.0' });
	const out = init(dir);
	assert.match(out, /detected\s+.*oxfmt/);
	assert.match(out, /oxfmt-check\s+npx oxfmt --check \./);
	assert.deepEqual(gateNames(dir), ['oxfmt-check', 'ci-skips', 'test']);
	const pre = block(yml(dir), 'pre-commit');
	assert.match(pre, /^ {2}parallel: false$/m);
	assert.match(pre, /^ {4}oxfmt:\n {6}run: npx oxfmt --write --no-error-on-unmatched-pattern \{staged_files\}\n {6}stage_fixed: true$/m);
	const merge = block(yml(dir), 'pre-merge-commit');
	assert.match(merge, /^ {4}format:\n {6}run: npx oxfmt --check \.$/m);
	assert.doesNotMatch(jobsOf(merge), /--write|--fix/, 'a merge job never writes');
});

test("plain oxlint: an oxlint-check row that fails on warnings, a --fix fixer, and it is the merge hook's lint job when nothing else lints", () => {
	const dir = host({ oxlint: '1.82.0' });
	const out = init(dir);
	assert.match(out, /oxlint-check\s+npx oxlint --deny-warnings/);
	assert.deepEqual(gateNames(dir), ['oxlint-check', 'ci-skips', 'test']);
	assert.ok(!existsSync(join(dir, 'tools/oxlint')), 'no plugin without @oxlint/plugins');
	const pre = block(yml(dir), 'pre-commit');
	assert.match(pre, /^ {4}oxlint:\n {6}run: npx oxlint --fix --no-error-on-unmatched-pattern \{staged_files\}\n {6}stage_fixed: true$/m);
	const merge = block(yml(dir), 'pre-merge-commit');
	assert.match(merge, /^ {4}lint:\n {6}run: npx oxlint --deny-warnings$/m);
	assert.doesNotMatch(out, /No linter detected|No biome or eslint detected/, 'a merge hook that lints is not the "lints NOTHING" case');
});

test('oxlint seen only by its .oxlintrc.json, with no dependency: still a lint row', () => {
	const dir = host({}, { '.oxlintrc.json': '{"rules":{"no-debugger":"error"}}\n' });
	init(dir);
	assert.deepEqual(gateNames(dir), ['oxlint-check', 'ci-skips', 'test']);
	assert.match(block(yml(dir), 'pre-merge-commit'), /^ {4}lint:\n {6}run: npx oxlint --deny-warnings$/m);
});

test('the anti-slop setup gets slop-check, plus plain oxlint where nothing else lints; an oxlint config that does not load the plugin is a plain host', () => {
	// `slop-check` is bare `oxlint`, which exits 0 on every default rule, and no merge job runs it: alone, nothing lints that can go red.
	const slop = host({ oxlint: '1.82.0', '@oxlint/plugins': '1.82.0' });
	const out = init(slop);
	assert.deepEqual(gateNames(slop), ['slop-check', 'oxlint-check', 'ci-skips', 'test']);
	assert.match(yml(slop), /^ {4}slop:\n {6}run: npx oxlint$/m, 'the slop command is byte for byte what it was');
	assert.match(yml(slop), /^ {4}oxlint:\n {6}run: npx oxlint --fix /m, 'the plain fixer beside it');
	assert.match(block(yml(slop), 'pre-merge-commit'), /^ {4}lint:\n {6}run: npx oxlint --deny-warnings$/m, 'the merge hook lints');
	assert.doesNotMatch(out, /No (biome or eslint|linter) detected/);
	// Beside eslint, eslint is the linter: no second oxlint row next to slop-check.
	const withEslint = host({ oxlint: '1.82.0', '@oxlint/plugins': '1.82.0', eslint: '9.0.0' });
	init(withEslint);
	assert.deepEqual(gateNames(withEslint), ['slop-check', 'lint-check', 'ci-skips', 'test']);
	assert.ok(!gateCmds(withEslint).some((c) => /--deny-warnings/.test(c)));

	const mine = host({ oxlint: '1.82.0', '@oxlint/plugins': '1.82.0' }, { '.oxlintrc.json': '{"rules":{"no-debugger":"error"}}\n' });
	init(mine);
	assert.deepEqual(gateNames(mine), ['oxlint-check', 'ci-skips', 'test'], 'a host config without the plugin: slop-check withheld, its own oxlint judged');
	// The config is edited only to add the ignorePatterns entries, textually: every host byte stays.
	const edited = read(mine, '.oxlintrc.json');
	assert.ok(/^\{"rules":\{"no-debugger":"error"\}\n?\}?/.test(edited) || edited.startsWith('{"rules":{"no-debugger":"error"}'), "the host config's own bytes stay");
	assert.deepEqual(Object.keys(JSON.parse(edited)), ['rules', 'ignorePatterns']);
	assert.deepEqual(JSON.parse(edited).rules, { 'no-debugger': 'error' });
});

test('no tool detected: no formatter or oxlint row, fixer or merge job; oxlint and oxfmt are recommended, not installed', () => {
	const dir = host({});
	const out = init(dir);
	assert.deepEqual(gateNames(dir), ['ci-skips', 'test']);
	assert.doesNotMatch(yml(dir), /prettier|oxfmt|oxlint|^ {4}format:/m);
	assert.doesNotMatch(out, /prettier|oxlint-check|oxfmt-check/);
	assert.match(out, /No linter detected, so the oxlint gate/);
	assert.match(out, /repo-gates recommends oxlint\. Add it, run `npx oxlint --fix`/);
	assert.match(out, /No formatter detected, so the format gate/);
	assert.match(out, /repo-gates recommends oxfmt\. Add it, run `npx oxfmt --write \.`/);
});

test('every linter the host has is judged at merge: one lint job, plus oxlint beside biome or eslint, plus the format job', () => {
	const both = host({ eslint: '9.0.0', oxlint: '1.82.0', prettier: '3.10.1' });
	init(both);
	assert.deepEqual(gateNames(both), ['prettier-check', 'oxlint-check', 'lint-check', 'ci-skips', 'test']);
	const merge = block(yml(both), 'pre-merge-commit');
	assert.match(merge, /^ {4}lint:\n {6}run: npx eslint \.$/m, 'eslint keeps the lint job, as before');
	assert.match(merge, /^ {4}oxlint:\n {6}run: npx oxlint --deny-warnings$/m);
	assert.match(merge, /^ {4}format:\n {6}run: npx prettier --check \.$/m);
	assert.ok(merge.indexOf('    lint:') < merge.indexOf('    oxlint:') && merge.indexOf('    oxlint:') < merge.indexOf('    format:'));
	const pre = block(yml(both), 'pre-commit');
	// Lint fixers first, the formatter last: a formatter that runs before a fixer is overwritten by it.
	assert.ok(pre.indexOf('    eslint:') < pre.indexOf('    oxlint:') && pre.indexOf('    oxlint:') < pre.indexOf('    prettier:'), pre);
	const bio = host({ '@biomejs/biome': '2.5.12', oxlint: '1.82.0' });
	init(bio);
	const bm = block(yml(bio), 'pre-merge-commit');
	assert.match(bm, /^ {4}lint:\n {6}run: npx biome check --no-errors-on-unmatched --files-ignore-unknown=true \.$/m, 'biome keeps the lint job, byte for byte');
	assert.match(bm, /^ {4}oxlint:\n {6}run: npx oxlint --deny-warnings$/m);
	assert.doesNotMatch(bm, /^ {4}format:/m, 'biome check already checks the format');
});

// ------------------------------------------------ two formatters, one winner ---

const names = (dir) => gateNames(dir);
const fixerKeys = (dir) => [...block(yml(dir), 'pre-commit').matchAll(/^ {4}([\w-]+):$/gm)].map((m) => m[1]);
const FORMATTING_FIXERS = ['biome', 'prettier', 'oxfmt'];

test('two formatters: biome beats oxfmt beats prettier, the loser has no row and no fixer, and the note names it', () => {
	const rows = [
		['biome + prettier', { '@biomejs/biome': '2.5.12', prettier: '3.10.1' }, {}, 'biome', ['prettier']],
		['biome + oxfmt', { '@biomejs/biome': '2.5.12', oxfmt: '0.81.0' }, {}, 'biome', ['oxfmt']],
		['prettier + oxfmt', { prettier: '3.10.1', oxfmt: '0.81.0' }, {}, 'oxfmt', ['prettier']],
		['all three', { '@biomejs/biome': '2.5.12', prettier: '3.10.1', oxfmt: '0.81.0' }, {}, 'biome', ['oxfmt', 'prettier']],
		['a biome.json and a .prettierrc, no dependency of either', {}, { 'biome.json': '{}\n', '.prettierrc': '{}\n' }, 'biome', ['prettier']],
	];
	for (const [label, deps, files, winner, losers] of rows) {
		const dir = host(deps, files);
		const out = init(dir);
		const fixers = fixerKeys(dir).filter((k) => FORMATTING_FIXERS.includes(k));
		assert.deepEqual(fixers, [winner], `${label}: exactly one fixer that formats, ${winner}`);
		const gateRows = names(dir).filter((n) => ['biome-check', 'prettier-check', 'oxfmt-check'].includes(n));
		assert.deepEqual(gateRows, [`${winner}-check`], `${label}: one formatting gate row`);
		const mergeFormat = /^ {4}format:/m.test(block(yml(dir), 'pre-merge-commit'));
		assert.equal(mergeFormat, winner !== 'biome', `${label}: the merge format job is the winner's, and biome's check is the lint job`);
		for (const loser of losers) {
			assert.match(out, new RegExp(`^ {4}! formatters: [^\\n]*\\b${loser}\\b`, 'm'), `${label}: the note names ${loser}`);
			assert.doesNotMatch(yml(dir), new RegExp(`^ {4}${loser}:`, 'm'));
			assert.ok(!names(dir).includes(`${loser}-check`));
			assert.doesNotMatch(read(dir, 'scripts/gates.sh'), new RegExp(`${loser} --check`));
		}
		assert.match(out, new RegExp(`^ {4}! formatters: [^\\n]*\\b${winner}\\b`, 'm'), `${label}: and the winner`);
	}
	const single = host({ prettier: '3.10.1' });
	assert.doesNotMatch(init(single), /! formatters:/, 'one formatter: nothing to say');
});

test('two formatters: biome with its formatter turned off is a linter beside the real formatter, and both are wired', () => {
	for (const [label, file, text] of [
		['biome.json', 'biome.json', '{ "formatter": { "enabled": false } }\n'],
		['biome.jsonc, with a comment and a trailing comma', 'biome.jsonc', '// lint only\n{\n  "formatter": { "enabled": false, },\n}\n'],
	]) {
		const dir = host({ '@biomejs/biome': '2.5.12', prettier: '3.10.1' }, { [file]: text });
		const out = init(dir);
		assert.deepEqual(
			names(dir).filter((n) => /-check$/.test(n)),
			['biome-check', 'prettier-check'],
			label,
		);
		assert.deepEqual(
			fixerKeys(dir).filter((k) => FORMATTING_FIXERS.includes(k)),
			['biome', 'prettier'],
			`${label}: biome lints first, prettier formats last`,
		);
		assert.doesNotMatch(out, /! formatters:/, label);
	}
	// A config this code cannot read is not a licence to install two fixers: assume biome formats.
	for (const [label, text] of [
		['unparseable', '{ "formatter": '],
		['formatter on', '{ "formatter": { "enabled": true } }'],
		['a language-level key only', '{ "javascript": { "formatter": { "enabled": false } } }'],
	]) {
		const dir = host({ '@biomejs/biome': '2.5.12', prettier: '3.10.1' }, { 'biome.json': `${text}\n` });
		const out = init(dir);
		assert.deepEqual(
			fixerKeys(dir).filter((k) => FORMATTING_FIXERS.includes(k)),
			['biome'],
			label,
		);
		assert.match(out, /! formatters: [^\n]*\bprettier\b/, label);
	}
});

// ------------------------------------------ real tools: the fixers and the jobs ---

/** `lefthook run <hook>` in a host whose tools are lent. */
function lefthook(dir, hook) {
	return run(bin('lefthook'), ['run', hook], dir, { NO_COLOR: '1', PATH: `${join(dir, 'node_modules/.bin')}${delimiter}${process.env.PATH}` });
}

test('the prettier fixer formats and re-stages what it is given, ignores a type it does not know, and a commit of only unknown files passes', { skip, timeout: 120_000 }, () => {
	const dir = host({ prettier: '3.10.1' });
	lend(dir, ['prettier']);
	init(dir);
	commitAll(dir, 'install');
	writeFileSync(join(dir, 'src/a.ts'), 'export  const a =  {b:1}\n');
	writeFileSync(join(dir, 'x.zzz'), 'hello   world\n');
	quietGit(dir, 'add', '-A');
	const r = lefthook(dir, 'pre-commit');
	assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
	assert.equal(read(dir, 'src/a.ts'), 'export const a = { b: 1 };\n');
	assert.equal(read(dir, 'x.zzz'), 'hello   world\n');
	assert.equal(git(dir, 'diff', '--name-only'), '', 'the rewrite was staged: stage_fixed did its job');
	commitAll(dir, 'a');
	writeFileSync(join(dir, 'y.zzz'), 'more   words\n');
	quietGit(dir, 'add', '-A');
	const only = lefthook(dir, 'pre-commit');
	assert.equal(only.status, 0, `only an unknown file staged:\n${only.stdout}${only.stderr}`);
});

test('the oxfmt fixer formats and re-stages what it is given, and a commit of only unknown files passes', { skip, timeout: 120_000 }, () => {
	const dir = host({ oxfmt: '0.81.0' });
	lend(dir, ['oxfmt']);
	init(dir);
	commitAll(dir, 'install');
	writeFileSync(join(dir, 'src/a.ts'), 'export  const a =  {b:1}\n');
	writeFileSync(join(dir, 'x.zzz'), 'hello   world\n');
	quietGit(dir, 'add', '-A');
	const r = lefthook(dir, 'pre-commit');
	assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
	assert.equal(read(dir, 'src/a.ts'), 'export const a = { b: 1 };\n');
	assert.equal(read(dir, 'x.zzz'), 'hello   world\n');
	assert.equal(git(dir, 'diff', '--name-only'), '');
	commitAll(dir, 'a');
	writeFileSync(join(dir, 'y.zzz'), 'more   words\n');
	quietGit(dir, 'add', '-A');
	const only = lefthook(dir, 'pre-commit');
	assert.equal(only.status, 0, `only an unknown file staged:\n${only.stdout}${only.stderr}`);
});

test('the oxlint fixer applies safe fixes to staged files and stages them, fails on what it cannot fix, passes with only unknown files staged', { skip, timeout: 120_000 }, () => {
	const dir = host({ oxlint: '1.82.0' }, { '.oxlintrc.json': '{"rules":{"no-var":"error","prefer-const":"error","no-debugger":"error"}}\n' });
	lend(dir, ['oxlint']);
	init(dir);
	commitAll(dir, 'install');
	writeFileSync(join(dir, 'src/v.js'), 'var q = 1;\nexport { q };\n');
	writeFileSync(join(dir, 'x.zzz'), 'hello\n');
	quietGit(dir, 'add', '-A');
	const r = lefthook(dir, 'pre-commit');
	assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
	assert.equal(read(dir, 'src/v.js'), 'const q = 1;\nexport { q };\n');
	assert.equal(git(dir, 'diff', '--name-only'), '', 'the fix was staged');
	commitAll(dir, 'v');
	writeFileSync(join(dir, 'src/d.js'), 'debugger;\nexport const d = 1;\n');
	quietGit(dir, 'add', '-A');
	assert.notEqual(lefthook(dir, 'pre-commit').status, 0, 'a debugger statement has no safe fix: the commit is refused');
	rmSync(join(dir, 'src/d.js'));
	quietGit(dir, 'add', '-A');
	writeFileSync(join(dir, 'y.zzz'), 'more\n');
	quietGit(dir, 'add', '-A');
	const only = lefthook(dir, 'pre-commit');
	assert.equal(only.status, 0, `only an unknown file staged:\n${only.stdout}${only.stderr}`);
});

test('the merge-time jobs are red on a planted defect, leave the tree as they found it, and are green on a clean tree', { skip, timeout: 180_000 }, () => {
	for (const [tool, plant, file, job] of [
		['prettier', MISFORMATTED, 'src/planted.ts', 'format'],
		['oxfmt', MISFORMATTED, 'src/planted.ts', 'format'],
		['oxlint', 'debugger;\nexport const planted = 1;\n', 'src/planted.ts', 'lint'],
	]) {
		const dir = host({ [tool]: '1' });
		lend(dir, [tool]);
		init(dir);
		// The host's own files, and the install's, formatted once: the job judges the tree it is given.
		if (tool !== 'oxlint') {
			const bad = tool === 'prettier' ? exit(bin(tool), ['--write', '--ignore-unknown', '.'], dir) : exit(bin(tool), ['--write'], dir);
			assert.equal(bad.status, 0, `${bad.stdout}${bad.stderr}`);
		}
		commitAll(dir, 'install');
		const clean = lefthook(dir, 'pre-merge-commit');
		assert.equal(clean.status, 0, `${tool}: ${clean.stdout}${clean.stderr}`);
		assert.match(clean.stdout, new RegExp(`${job}`), `${tool}: the ${job} job ran`);
		writeFileSync(join(dir, file), plant);
		commitAll(dir, 'plant');
		const before = git(dir, 'status', '--porcelain');
		const red = lefthook(dir, 'pre-merge-commit');
		assert.notEqual(red.status, 0, `${tool}: the merge job passed a planted defect`);
		assert.equal(read(dir, file), plant, `${tool}: a merge job never writes`);
		assert.equal(git(dir, 'status', '--porcelain'), before);
	}
});

// ----------------------------------------------- inversion, as prove.md says ---

/** The table rows of prove.md's formatter-and-linter section: gate -> { file, plant, expectRed }. */
function proveRows() {
	const rows = {};
	for (const line of PROVE.split('\n')) {
		const cells = line
			.trim()
			.split(/ \| /)
			.map((c) => c.replace(/^\| /, '').replace(/ \|$/, '').trim());
		const gate = /^`(prettier-check|oxfmt-check|oxlint-check)`$/.exec(cells[0])?.[1];
		if (!gate) continue;
		const tick = (c) => /^`(.*)`$/.exec(c)?.[1];
		rows[gate] = { file: tick(cells[1]), plant: tick(cells[2]), expectRed: tick(cells[3]) };
	}
	return rows;
}

test('prove.md has a plant and an expected red line for prettier-check, oxfmt-check and oxlint-check', () => {
	const rows = proveRows();
	assert.deepEqual(Object.keys(rows).sort(), ['oxfmt-check', 'oxlint-check', 'prettier-check']);
	for (const [gate, r] of Object.entries(rows)) assert.ok(r.file && r.plant && r.expectRed, `${gate}: incomplete row ${JSON.stringify(r)}`);
});

for (const [gate, tool] of [
	['prettier-check', 'prettier'],
	['oxfmt-check', 'oxfmt'],
	['oxlint-check', 'oxlint'],
]) {
	test(
		`${gate} inversion, hooks on: a hooked commit of the plant leaves the gate green; the staged plant is RED with the line prove.md names; git rm -f makes it green`,
		{ skip, timeout: 180_000 },
		() => {
			const r = proveRows()[gate];
			assert.ok(r, `prove.md has no row for ${gate}`);
			assert.match(PROVE, /stage it with `git add`/, 'prove.md says to stage the plant');
			assert.match(PROVE, /Do NOT commit the plant/, 'prove.md says not to commit the plant');
			assert.match(PROVE, /Reset with `git rm -f <plant file>`/, 'prove.md names the reset');
			const file = r.file.replace('<file>', 'planted');
			const dir = host({ [tool]: '1' });
			lend(dir, [tool, 'lefthook']);
			init(dir);
			// The tailored host: what the install wrote is formatted, as step 3 leaves it.
			if (tool === 'prettier') exit(bin(tool), ['--write', '--ignore-unknown', '.'], dir);
			if (tool === 'oxfmt') exit(bin(tool), ['--write'], dir);
			commitAll(dir, 'gates');
			// The hooks are ON, in this scratch host's own git directory (never in the lane tree).
			const installed = exit(bin('lefthook'), ['install'], dir);
			assert.equal(installed.status, 0, `${installed.stdout}${installed.stderr}`);
			assert.ok(existsSync(join(dir, '.git/hooks/pre-commit')), 'lefthook wrote the pre-commit hook into the host');
			const clean = gatesOf(dir);
			assert.ok(clean.ok, clean.out);
			assert.match(clean.out, new RegExp(`${gate}\\s+ok`));
			const hooked = (msg) => exit('git', ['commit', '-qm', msg], dir);

			// Why the recipe stages: a COMMITTED plant is fixed by the pre-commit job, so the formatter gates stay green.
			writeFileSync(join(dir, file), `${r.plant}\n`);
			quietGit(dir, 'add', file);
			const c = hooked('plant');
			assert.equal(c.status, 0, `${c.stdout}${c.stderr}`);
			const committed = git(dir, 'show', `HEAD:${file}`);
			const afterCommit = gatesOf(dir);
			if (tool === 'oxlint') {
				// Measured: `oxlint --fix` does not remove `debugger;`, so this plant survives the hook and is red either way.
				assert.equal(committed, r.plant, 'oxlint --fix left debugger; alone');
				assert.ok(!afterCommit.ok, 'the oxlint plant survives a hooked commit');
			} else {
				assert.notEqual(committed, r.plant, 'the pre-commit fixer rewrote the committed plant');
				assert.ok(afterCommit.ok, `a hooked commit of the plant left the gate RED, so the recipe would not need to stage:\n${afterCommit.out}`);
				assert.match(afterCommit.out, new RegExp(`${gate}\\s+ok`));
			}
			quietGit(dir, 'rm', '-qf', file);
			commitAll(dir, 'unplant');
			assert.equal(git(dir, 'status', '--short'), '');
			assert.ok(gatesOf(dir).ok);

			// The recipe: stage the plant, do not commit it. The gate reads the working tree.
			writeFileSync(join(dir, file), `${r.plant}\n`);
			quietGit(dir, 'add', file);
			const red = gatesOf(dir);
			assert.ok(!red.ok, `the gate set passed with the plant staged in ${file}`);
			assert.match(red.out, new RegExp(`gates FAILED at '${gate}'`));
			assert.ok(red.out.includes(r.expectRed.replace('<file>', 'planted')), `no "${r.expectRed}" in:\n${red.out}`);

			// The reset: index and tree are clean again, and the gate reads ok.
			quietGit(dir, 'rm', '-qf', file);
			assert.equal(git(dir, 'status', '--short'), '', 'git rm -f left the index or the tree dirty');
			const green = gatesOf(dir);
			assert.ok(green.ok, green.out);
			assert.match(green.out, new RegExp(`${gate}\\s+ok`));
			rmSync(dir, { recursive: true, force: true });
		},
	);
}

test('every scratch-host spawn in this file goes through run() or scrubbed(): none inherits a leaked GIT_DIR', () => {
	const src = readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n');
	const raw = src.map((l, i) => [i + 1, l]).filter(([, l]) => /\b(spawnSync|execFileSync|execSync)\(/.test(l) && !/^\s*(\/\/|\*)/.test(l) && !/^import /.test(l) && !/const guard/.test(l));
	const bad = raw.filter(([, l]) => !/scrubbed\(/.test(l) && !/^const run = /.test(l)).map(([n, l]) => `${n}: ${l.trim().slice(0, 80)}`);
	assert.deepEqual(bad, [], 'a spawn without scrubbed(): use run()');
});

/** The formatter and linter note of prove.md, whitespace folded: from its first bullet to the next bullet. */
function proveNote() {
	const a = PROVE.indexOf('- `prettier-check`, `oxfmt-check` and `oxlint-check` run');
	const b = PROVE.indexOf('- `hooks/block-owed-verification.sh`');
	assert.ok(a > 0 && b > a, 'the formatter and linter note moved: this test must find it');
	return PROVE.slice(a, b).replace(/\s+/g, ' ');
}

/** The only uses of a commit word the note may have: a ban, a description of the clean clone, noun uses, and the sentence that says why a committed plant proves nothing. */
const COMMIT_ALLOWED = {
	ban: /Do NOT commit the plant, in any of the three rows/g,
	cleanClone: /\(committed, the install already formatted by step 3, so the clean reading is `ok`\)/g,
	nounHook: /pre-commit hooks?\b/g,
	nounFixer: /pre-commit fixer\b/g,
	whyItProvesNothing: /so a committed plant of those two rows is already formatted, and the gate stays `ok`: that proves nothing/g,
};
/** What is left of the note once the allowed phrases are cut out, when it still holds a commit word, `git ci` or an alias. */
const commitUsesLeft = (note) => {
	let left = note;
	for (const re of Object.values(COMMIT_ALLOWED)) left = left.replace(re, ' ');
	return [...left.matchAll(/.{0,30}(commit|\bci\b|\balias).{0,30}/gi)].map((m) => m[0]);
};

test('the formatter and linter note gives no step that commits the plant: every commit word in it matches a named allowed phrase', () => {
	const note = proveNote();
	assert.deepEqual(commitUsesLeft(note), []);
	for (const [name, re] of Object.entries(COMMIT_ALLOWED).filter(([name]) => name !== 'nounFixer'))
		assert.ok(new RegExp(re.source).test(note), `the allowed phrase "${name}" no longer appears in the note: drop it from the list`);
	assert.ok(note.indexOf('`git add`') > 0 && note.indexOf('`git add`') < note.indexOf('Do NOT commit the plant'), 'the note stages first, then bans the commit');
});

test('the allow list rejects wordings that commit the plant: "pre-commit it", "git ci", "git ci -m plant", "then make a committed plant", and a plain commit', () => {
	const note = proveNote();
	const base = 'and stage it with `git add`, run';
	assert.ok(note.includes(base), 'the recipe sentence moved: this test must find it');
	for (const bad of [
		'and pre-commit it, run',
		'and save it into history with git ci, run',
		'and stage it with `git add`, then run git ci -m plant, run',
		'and stage it with `git add`, then make a committed plant, run',
		'and stage it with `git add` and git commit -m x, run',
	]) {
		assert.notDeepEqual(commitUsesLeft(note.replace(base, bad)), [], `an allowed wording that commits: ${bad}`);
	}
});

test('the commit rule lists the prettier, oxfmt and oxlint plants as kept staged', () => {
	const flat = PROVE.replace(/\s+/g, ' ');
	const rule = flat.slice(flat.indexOf('Every other plant is committed with the hooks on'), flat.indexOf('If they are not there, no commit is hooked'));
	assert.ok(rule.length > 40, 'the commit rule moved: this test must find it');
	assert.match(rule, /the prettier, oxfmt and oxlint plants stay staged too/);
});

test('the inversion tests build their scratch hosts without a leaked GIT_DIR: a decoy repository stays untouched', { skip, timeout: 180_000 }, () => {
	const decoy = tmp('decoy');
	git(decoy, 'init', '-q', '-b', 'main');
	const had = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE'].map((k) => [k, process.env[k]]);
	process.env.GIT_DIR = join(decoy, '.git');
	try {
		const dir = host({ prettier: '1' });
		lend(dir, ['prettier', 'lefthook']);
		init(dir);
		commitAll(dir, 'gates');
		const installed = exit(bin('lefthook'), ['install'], dir);
		assert.equal(installed.status, 0, `${installed.stdout}${installed.stderr}`);
		assert.ok(existsSync(join(dir, '.git/hooks/pre-commit')), 'the hooks went into the scratch host');
		assert.ok(!existsSync(join(decoy, '.git/hooks/pre-commit')), 'lefthook wrote its hooks into the decoy repository the leaked GIT_DIR names');
		const commits = run('git', ['rev-list', '--all', '--count'], decoy).stdout.trim();
		assert.equal(commits, '0', 'a scratch host commit landed in the decoy repository');
	} finally {
		for (const [k, v] of had) {
			if (v === undefined) delete process.env[k];
			else process.env[k] = v;
		}
		rmSync(decoy, { recursive: true, force: true });
	}
});

// ----------------------------------------- the format-once note, run for real ---

for (const tool of ['prettier', 'oxfmt']) {
	test(`the ${tool} note: its command formats what the install wrote, and the tree is then clean`, { skip, timeout: 180_000 }, () => {
		const dir = host({ [tool]: '1' });
		lend(dir, [tool]);
		const out = init(dir);
		const note = new RegExp(`^ {4}! ${tool}: every file installed[\\s\\S]*?(?=\\n {4}! |\\n\\n {2}from now on)`, 'm').exec(out)?.[0];
		assert.ok(note, `no ${tool} note in:\n${out.slice(-2500)}`);
		const command = /^ {6}(git ls-files .*)$/m.exec(note)?.[1];
		assert.ok(command, 'the note prints the format command');
		const check = () => exit(bin(tool), ['--check', '.'], dir);
		assert.equal(check().status, 1, 'the install left the tree unformatted: this test would measure nothing');
		const r = run('sh', ['-c', command.replace(/\bnpx (prettier|oxfmt)\b/, `'${bin(tool)}'`)], dir);
		assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
		const after = check();
		assert.equal(after.status, 0, after.stdout.slice(-2000));
		// The installed gates read the files the formatter just rewrote: they still pass.
		const ci = run(process.execPath, ['scripts/check-ci-skips.mjs'], dir);
		assert.equal(ci.status, 0, `${ci.stdout}${ci.stderr}`);
		assert.doesNotMatch(note, /\.prettierignore/, 'no bd directory here: no ignore entry to print');
	});

	test(`the ${tool} note prints the ignore entry for bd's files, and writes no ignore file itself`, () => {
		const dir = host({ [tool]: '1' });
		mkdirSync(join(dir, '.beads'));
		writeFileSync(join(dir, '.beads/metadata.json'), '{}\n');
		writeFileSync(join(dir, 'AGENTS.md'), '# agents\n');
		commitAll(dir, 'bd');
		const out = init(dir, '--dry-run');
		assert.match(out, /NOT yours to format: \.beads\/, AGENTS\.md/);
		assert.match(out, /\.prettierignore/, 'both tools read .prettierignore');
		init(dir);
		assert.ok(!existsSync(join(dir, '.prettierignore')), 'repo-gates does not edit or create the ignore file');
	});
}

test('the prettier and oxfmt notes are not printed on a host that has neither', () => {
	const out = init(host({}), '--dry-run');
	assert.doesNotMatch(out, /! prettier: every file installed|! oxfmt: every file installed/);
});

// ----------------------------------------------- the pieces they stand on ---

test('a real two-fixer run: with biome and prettier both present, the commit leaves the file biome-clean, and no prettier row asks for the opposite', { skip, timeout: 120_000 }, () => {
	const dir = host({ '@biomejs/biome': '2.5.12', prettier: '3.10.1' });
	lend(dir, ['biome', 'prettier']);
	init(dir);
	commitAll(dir, 'install');
	writeFileSync(join(dir, 'src/a.ts'), 'export  const a =  {b:1}\n');
	quietGit(dir, 'add', '-A');
	const r = lefthook(dir, 'pre-commit');
	assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
	assert.equal(exit(bin('biome'), ['check', 'src/a.ts'], dir).status, 0, "the winner's check is green on what its fixer left");
	assert.equal(git(dir, 'diff', '--name-only'), '');
	assert.ok(!names(dir).includes('prettier-check'));
});
