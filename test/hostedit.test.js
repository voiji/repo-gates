// One rule for the five host files repo-gates touches (package.json `gates`,
// .claude/settings.json, the oxlint config's ignorePatterns, biome.json's files.includes,
// tsconfig.json's exclude): the installer edits the file, or it prints a note. The rule is
// written once, in docs/REFERENCE.md; these tests hold each path to it.
//
//   - each path's edit-or-note choice, with a byte compare of the host file: an edit inserts
//     the entry and every other byte is the host's; a note writes nothing;
//   - the output shape: `<file>: added <entry>` / `<file>: WOULD add <entry>` / `<file>: NOT edited (<reason>). Add: <entry>`;
//   - the re-run: one `<file>: present (...)` line, no write;
//   - the real tool reads the entry the installer added (oxlint, biome, tsc borrowed from
//     repo-gates' own node_modules; Claude Code cannot run here, so the merge is proved by the
//     byte compare plus a re-parse).
import './lib/home.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { borrow } from './lib/borrow.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, '..', 'bin', 'repo-gates.js');
const PLUGIN = 'tools/oxlint/anti-slop';
const GATES = 'bash scripts/gates.sh';
const DEPS = { oxlint: '1.82.0', '@oxlint/plugins': '1.82.0', typescript: '5.9.3', '@biomejs/biome': '2.5.12' };
const q = JSON.stringify;

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
const read = (dir, rel) => readFileSync(join(dir, rel), 'utf8');
const exec = (dir, ...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: 'utf8' });
const run = (dir, ...args) => {
	const r = exec(dir, ...args);
	assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
	return r.stdout;
};

/** A scratch host: its own git repository, no core.hooksPath, files as given (strings). */
function host(files = {}, deps = DEPS) {
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-hostedit-'));
	const all = {
		'package.json': `${JSON.stringify({ name: 'fx', version: '1.0.0', type: 'module', scripts: { test: 'echo ok' }, devDependencies: deps }, null, 2)}\n`,
		'.gitignore': 'node_modules\n',
		'src/ok.ts': 'export const answer: number = 42;\n',
		...files,
	};
	for (const [rel, body] of Object.entries(all)) {
		if (body === null) continue;
		mkdirSync(dirname(join(dir, rel)), { recursive: true });
		writeFileSync(join(dir, rel), body);
	}
	git(dir, 'init', '-q');
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'init');
	return dir;
}

/**
 * What `after` inserted into `before`, or null when `after` is not `before` plus one insertion:
 * every host byte is kept, in order, with the new text in one place.
 */
function insertion(before, after) {
	let p = 0;
	while (p < before.length && p < after.length && before[p] === after[p]) p++;
	const tail = before.length - p;
	if (after.length < before.length || after.slice(after.length - tail) !== before.slice(p)) return null;
	return after.slice(p, after.length - tail);
}

/** The lines the report prints for one host file: the first line and the entry lines that follow it. */
function hostLine(out, file) {
	const lines = out.split('\n');
	const at = lines.findIndex((l) => l.startsWith(`    ${file}: `));
	if (at < 0) return null;
	let end = at + 1;
	while (end < lines.length && /^ {6,}\S/.test(lines[end])) end++;
	return lines.slice(at, end).join('\n');
}
const entriesIn = (block) => [...block.matchAll(/"([^"\n]+)"/g)].map((m) => m[1]);

function lend(dir, needs) {
	const b = borrow(needs);
	if (b.skip) throw new Error(b.skip);
	symlinkSync(b.dir, join(dir, 'node_modules'));
}
const tool = (dir, name, args) => spawnSync(join(dir, 'node_modules/.bin', name), args, { cwd: dir, encoding: 'utf8' });
// tsc is `typescript/bin/tsc` through node: `.bin/tsc` is whichever of `typescript` and the `typescript6` alias npm linked last.
const tsc = (dir, args) => spawnSync(process.execPath, [join(dir, 'node_modules/typescript/bin/tsc'), ...args], { cwd: dir, encoding: 'utf8' });

// A host with all five files as a host would have them, every one a strict-JSON edit.
const OXLINT_RC = '{\n  "rules": { "no-var": "error" },\n  "ignorePatterns": [\n    "dist"\n  ]\n}\n';
const BIOME = '{\n  "files": { "includes": ["**", "!dist"] }\n}\n';
const TSCONFIG = '{\n  "compilerOptions": { "strict": true, "outDir": "dist" },\n  "include": ["src"]\n}\n';
const SETTINGS = '{\n  "env": { "A": "1" },\n  "hooks": { "Stop": [] }\n}\n';
const FIVE = () => ({ '.oxlintrc.json': OXLINT_RC, 'biome.json': BIOME, 'tsconfig.json': TSCONFIG, '.claude/settings.json': SETTINGS, '.beads/.keep': '' });

// ------------------------------------------------------- package.json ---

test("package.json: the gates script is a textual edit; a block it cannot edit in place, and a host's own different script (also with --force), are notes that leave every byte", () => {
	const before = `${JSON.stringify({ name: 'fx', scripts: { test: 'echo ok', build: 'tsc' }, devDependencies: { x: '1' } }, null, 2)}\n`;
	const edited = host({ 'package.json': before });
	const out = run(edited, 'init');
	assert.equal(insertion(before, read(edited, 'package.json')), `,\n    "gates": ${q(GATES)}`, "only the new line (and the comma before it) is the installer's");
	assert.match(hostLine(out, 'package.json'), /^ {4}package\.json: added `scripts\.gates` = "bash scripts\/gates\.sh"$/);

	// A one-line `scripts` block cannot take the line in place: it used to be re-serialised, now it is a note.
	const oneLine = '{\n  "name": "fx",\n  "scripts": { "test": "x" },\n  "devDependencies": { "oxlint": "1.82.0" }\n}\n';
	const flat = host({ 'package.json': oneLine });
	const note = hostLine(run(flat, 'init'), 'package.json');
	assert.equal(read(flat, 'package.json'), oneLine, 'a note writes nothing');
	assert.match(note, /^ {4}package\.json: NOT edited \(.*one entry per line.*\)\. Add: `scripts\.gates` = "bash scripts\/gates\.sh"$/);

	// The host's own different `gates` script is the host's: a note, and --force does not turn it into an edit.
	const own = `${JSON.stringify({ name: 'fx', scripts: { gates: 'make gates' } }, null, 2)}\n`;
	const mine = host({ 'package.json': own });
	for (const args of [['init'], ['init', '--force']]) {
		const n = hostLine(run(mine, ...args), 'package.json');
		assert.equal(read(mine, 'package.json'), own, args.join(' '));
		assert.match(n, /^ {4}package\.json: NOT edited \(.*"gates" script.*\)\. Add: `scripts\.gates` = "bash scripts\/gates\.sh"$/, args.join(' '));
	}
});

// ----------------------------------------------- .claude/settings.json ---

test('settings.json: a strict-JSON file takes the hook entries as an insertion and keeps every other byte; one that is not strict JSON is a note that stops the install and writes nothing', () => {
	const dir = host({ '.claude/settings.json': SETTINGS });
	const out = run(dir, 'init', '--with-ai');
	const after = read(dir, '.claude/settings.json');
	const inserted = insertion(SETTINGS, after);
	assert.ok(inserted?.includes('block-owed-verification.sh'), `not a pure insertion:\n${after}`);
	assert.deepEqual(JSON.parse(after).env, { A: '1' });
	assert.equal(JSON.parse(after).hooks.PreToolUse[0].hooks[0].type, 'command');
	assert.match(hostLine(out, '.claude/settings.json'), /^ {4}\.claude\/settings\.json: added `hooks\.PreToolUse` \+=\s+\{"matcher":"Bash"/);

	const bad = '{\n  // a comment is not JSON\n  "hooks": {}\n}\n';
	const refused = host({ '.claude/settings.json': bad });
	const r = exec(refused, 'init', '--with-ai');
	assert.equal(r.status, 1, r.stdout);
	assert.equal(read(refused, '.claude/settings.json'), bad);
	assert.match(r.stderr, /^\.claude\/settings\.json: NOT edited \(it is not strict JSON \(.*\)\)\. Add: `hooks\.PreToolUse` \+=\s+\{"matcher":"Bash"/m);
	assert.match(r.stderr, /did not touch it and wrote nothing/);
	assert.equal(git(refused, 'status', '--porcelain'), '', 'the host is as committed: nothing of the install was written');
});

// ------------------------------------------------------ oxlint config ---

test('oxlint config: ignorePatterns entries are inserted into strict JSON and the real oxlint reads them; a config with comments, or code, is a note; --force changes neither', () => {
	const planted = { [`${PLUGIN}/planted.ts`]: 'var planted = 1;\nexport default planted;\n' };
	const dir = host({ ...planted, '.oxlintrc.json': OXLINT_RC });
	lend(dir, ['.bin/oxlint']);
	assert.match(tool(dir, 'oxlint', [PLUGIN]).stdout, /planted\.ts/, 'baseline: oxlint flags the file before the entry is there');
	const out = run(dir, 'init');
	const block = hostLine(out, '.oxlintrc.json');
	assert.match(block, /^ {4}\.oxlintrc\.json: added `ignorePatterns` \+=\n/);
	const entries = entriesIn(block);
	assert.ok(entries.includes(`${PLUGIN}/**`) && entries.length > 5, `entries: ${entries.length}`);
	const after = read(dir, '.oxlintrc.json');
	assert.equal(insertion(OXLINT_RC, after), `,\n    ${entries.map(q).join(',\n    ')}`, "the entries go after the host's own, one per line, indentation copied");
	assert.deepEqual(JSON.parse(after).ignorePatterns, ['dist', ...entries]);
	const lint = tool(dir, 'oxlint', [PLUGIN]);
	assert.doesNotMatch(lint.stdout, /planted\.ts/, `oxlint still reads ${PLUGIN}/planted.ts:\n${lint.stdout}`);
	assert.match(lint.stdout, /No files found to lint/, 'the entry took the whole directory out');

	// No ignorePatterns key, config on one line: the key is added on that line.
	const flatText = '{ "rules": { "no-var": "error" } }\n';
	const flat = host({ '.oxlintrc.json': flatText });
	run(flat, 'init');
	const flatAfter = read(flat, '.oxlintrc.json');
	assert.match(insertion(flatText, flatAfter), /^, "ignorePatterns": \["[^\n]*"\]$/);

	// A config the installer cannot edit keeps every byte, with and without --force.
	for (const [name, text, why] of [
		['.oxlintrc.json', '{\n  // mine\n  "rules": {}\n}\n', /not strict JSON/],
		['.oxlintrc.jsonc', '{ "rules": {} }\n', /JSONC/],
		['oxlint.config.ts', 'export default { rules: {} };\n', /code/],
	]) {
		const h = host({ [name]: text });
		for (const args of [['init'], ['init', '--force']]) {
			const n = hostLine(run(h, ...args), name);
			assert.equal(read(h, name), text, `${name} ${args.join(' ')}`);
			assert.match(n, new RegExp(`^ {4}${name.replace('.', '\\.')}: NOT edited \\(.*${why.source}.*\\)\\. Add: \`ignorePatterns\` \\+=\\n`), `${name}: ${n}`);
			assert.ok(entriesIn(n).includes(`${PLUGIN}/**`), name);
		}
	}
});

// ---------------------------------------------------------- biome.json ---

test("biome.json: bd's files and the plugin directory are inserted into files.includes behind a positive pattern and the real biome reads them; biome.jsonc, a list that starts with `!`, and `extends` are notes", () => {
	const planted = { '.beads/planted.js': 'debugger;\n' };
	const dir = host({ ...planted, 'biome.json': BIOME });
	lend(dir, ['.bin/biome', '@biomejs/biome/package.json']);
	const check = () => tool(dir, 'biome', ['check', '--no-errors-on-unmatched', '.beads/planted.js']);
	assert.notEqual(check().status, 0, "baseline: biome flags bd's file before the entry is there");
	const out = run(dir, 'init');
	const block = hostLine(out, 'biome.json');
	assert.match(block, /^ {4}biome\.json: added `files\.includes` \+= "!\.beads", "!tools\/oxlint\/anti-slop"$/);
	const after = read(dir, 'biome.json');
	assert.equal(insertion(BIOME, after), ', "!.beads", "!tools/oxlint/anti-slop"');
	assert.deepEqual(JSON.parse(after).files.includes, ['**', '!dist', '!.beads', '!tools/oxlint/anti-slop']);
	const again = check();
	assert.equal(again.status, 0, `biome still reads .beads:\n${again.stdout}${again.stderr}`);

	// No files.includes at all: the key is created, starting with the positive pattern biome needs.
	const bare = '{\n  "linter": { "enabled": true }\n}\n';
	const created = host({ '.beads/.keep': '', 'biome.json': bare });
	run(created, 'init');
	assert.deepEqual(JSON.parse(read(created, 'biome.json')).files.includes.slice(0, 2), ['**', '!.beads']);
	assert.ok(insertion(bare, read(created, 'biome.json')), 'every host byte is kept');

	for (const [name, text, why] of [
		['biome.jsonc', '{ "files": { "includes": ["**"] } }\n', /JSONC/],
		['biome.json', '{ "files": { "includes": ["!dist", "**"] } }\n', /does not start with a positive pattern/],
		['biome.json', '{ "extends": ["./base.json"], "files": { "includes": ["**"] } }\n', /extends/],
	]) {
		const h = host({ '.beads/.keep': '', [name]: text });
		for (const args of [['init'], ['init', '--force']]) {
			const n = hostLine(run(h, ...args), name);
			assert.equal(read(h, name), text, `${name} ${args.join(' ')}`);
			assert.match(n, new RegExp(`^ {4}${name.replace('.', '\\.')}: NOT edited \\(.*${why.source}.*\\)\\. Add: \`files\\.includes\` \\+= "!\\.beads"`), `${name}: ${n}`);
		}
	}
});

// ------------------------------------------------------- tsconfig.json ---

test("tsconfig.json: exclude is inserted textually in the host's layout and tsc reads it; comments and `extends` are notes", () => {
	const planted = { [`${PLUGIN}/planted.ts`]: 'export const n: number = "no";\n' };
	const tsconfig = '{\n  "compilerOptions": { "strict": true, "noEmit": true, "module": "nodenext", "target": "es2022", "types": [] },\n  "include": ["**/*.ts"]\n}\n';
	const dir = host({ ...planted, 'tsconfig.json': tsconfig });
	lend(dir, ['typescript/bin/tsc']);
	assert.notEqual(tsc(dir, ['-p', '.']).status, 0, 'baseline: tsc walks the plugin directory');
	const out = run(dir, 'init');
	const after = read(dir, 'tsconfig.json');
	assert.equal(insertion(tsconfig, after), `,\n  "exclude": [\n    "node_modules",\n    "bower_components",\n    "jspm_packages",\n    "${PLUGIN}"\n  ]`);
	assert.match(hostLine(out, 'tsconfig.json'), /^ {4}tsconfig\.json: added `exclude` \+= "node_modules", "bower_components", "jspm_packages", "tools\/oxlint\/anti-slop"$/);
	const r = tsc(dir, ['-p', '.']);
	assert.equal(r.status, 0, `tsc still walks the plugin:\n${r.stdout}`);

	// An exclude that exists takes only the plugin directory, after the host's own.
	const own = '{\n  "exclude": [\n    "dist"\n  ]\n}\n';
	const h = host({ 'tsconfig.json': own });
	run(h, 'init');
	assert.equal(insertion(own, read(h, 'tsconfig.json')), `,\n    "${PLUGIN}"`);

	for (const [text, why] of [
		['{\n  // keep me\n  "compilerOptions": {}\n}\n', /not strict JSON/],
		['{\n  "extends": "@tsconfig/base"\n}\n', /extends/],
	]) {
		const n = host({ 'tsconfig.json': text });
		for (const args of [['init'], ['init', '--force']]) {
			const block = hostLine(run(n, ...args), 'tsconfig.json');
			assert.equal(read(n, 'tsconfig.json'), text, args.join(' '));
			assert.match(block, new RegExp(`^ {4}tsconfig\\.json: NOT edited \\(.*${why.source}.*\\)\\. Add: \`exclude\` \\+=.*"${PLUGIN}"`), block);
		}
	}
});

// ------------------------------------------------------- output shapes ---

test('output shape of an edit: `<file>: added <entry>`, and with --dry-run `<file>: WOULD add <entry>` with nothing written', () => {
	const files = ['package.json', '.oxlintrc.json', 'biome.json', 'tsconfig.json', '.claude/settings.json'];
	const dir = host(FIVE());
	const before = Object.fromEntries(files.map((f) => [f, read(dir, f)]));
	const dry = run(dir, 'init', '--with-ai', '--dry-run');
	for (const f of files) {
		assert.equal(read(dir, f), before[f], `--dry-run wrote ${f}`);
		assert.match(hostLine(dry, f), new RegExp(`^ {4}${f.replace('.', '\\.')}: WOULD add \``), `${f}: ${hostLine(dry, f)}`);
	}
	const real = run(dir, 'init', '--with-ai');
	for (const f of files) {
		assert.notEqual(read(dir, f), before[f], `${f} was not edited`);
		const line = hostLine(real, f);
		assert.match(line, new RegExp(`^ {4}${f.replace('.', '\\.')}: added \``), line);
		// the entry the dry run promised is the entry the real run printed
		assert.equal(line.replace(': added ', ': WOULD add '), hostLine(dry, f), f);
	}
});

test('output shape of a note: `<file>: NOT edited (<reason>). Add: <entry>`, the same four paths, and the file is as committed', () => {
	const notes = {
		'package.json':
			'{\n  "name": "fx",\n  "scripts": { "test": "x" },\n  "devDependencies": { "oxlint": "1.82.0", "@oxlint/plugins": "1.82.0", "typescript": "5.9.3", "@biomejs/biome": "2.5.12" }\n}\n',
		'.oxlintrc.json': '{\n  // c\n  "rules": {}\n}\n',
		'biome.json': '{ "files": { "includes": ["!dist"] } }\n',
		'tsconfig.json': '{\n  "extends": "./base.json"\n}\n',
		'.beads/.keep': '',
	};
	const dir = host(notes);
	const out = run(dir, 'init');
	for (const f of ['package.json', '.oxlintrc.json', 'biome.json', 'tsconfig.json']) {
		assert.equal(read(dir, f), notes[f], `${f} was written though the rule says to note`);
		const line = hostLine(out, f);
		assert.match(line, new RegExp(`^ {4}${f.replace('.', '\\.')}: NOT edited \\(.+\\)\\. Add: \``), `${f}: ${line}`);
	}
});

// -------------------------------------------------------------- re-run ---

test('re-run: with every entry already there each of the five paths prints one `<file>: present (...)` line, writes nothing, and says neither added nor NOT edited', () => {
	const files = ['package.json', '.oxlintrc.json', 'biome.json', 'tsconfig.json', '.claude/settings.json'];
	const dir = host(FIVE());
	run(dir, 'init', '--with-ai');
	const once = Object.fromEntries(files.map((f) => [f, read(dir, f)]));
	for (const args of [['init'], ['init', '--force'], ['init', '--with-ai']]) {
		const out = run(dir, ...args);
		for (const f of files) {
			assert.equal(read(dir, f), once[f], `${f} changed on a re-run (${args.join(' ')})`);
			const line = hostLine(out, f);
			assert.match(line, new RegExp(`^ {4}${f.replace('.', '\\.')}: present \\(.+\\)$`), `${f}: ${line}`);
			assert.ok(!line.includes('\n'), `${f}: present is one line`);
		}
		assert.doesNotMatch(out, /: added `|: NOT edited|WOULD add/);
	}
});

// ------------------------------------------------------------ the rule ---

test("the rule is written once, in docs/REFERENCE.md, in at most five sentences, and the paths' notes point at it", () => {
	const readme = readFileSync(join(HERE, '..', 'docs', 'REFERENCE.md'), 'utf8');
	const heading = /^#{2,4} The one rule for host files\n+([\s\S]*?)(?=\n#{1,4} |\n\n\|)/m.exec(readme);
	assert.ok(heading, 'docs/REFERENCE.md has no "The one rule for host files" section');
	const sentences = heading[1]
		.replace(/`[^`]*`/g, 'X')
		.split(/(?<=[.!?])\s+(?=[A-Z`])/)
		.filter(Boolean);
	assert.ok(sentences.length >= 2 && sentences.length <= 5, `${sentences.length} sentences: ${sentences.join(' | ')}`);
	for (const word of ['edit', 'note', 'textual']) assert.match(heading[1], new RegExp(word, 'i'), word);
	assert.equal(readme.split('The one rule for host files').length - 1, 1, 'the rule is stated in one place');
});
