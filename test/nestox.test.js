// A host's oxlint config in a directory that holds installed files. oxlint reads
// `.oxlintrc.json`, `.oxlintrc.jsonc` and `oxlint.config.{ts,mts,js,mjs}` BELOW the root, and a file
// is governed by the closest config only: the root's `ignorePatterns` no longer keeps the installed
// files in that directory out of the lint (measured on oxlint 1.82.0, the version repo-gates borrows).
// So the nested config is one more host file under the one rule (docs/REFERENCE.md, "The one rule for host
// files"): entries relative to its OWN directory (nested `ignorePatterns` are relative to the config's
// directory, not the root's), inserted into strict JSON, a note anywhere else, one `host files:` line each.
//
// Every row runs the real oxlint over the installed files: before the entry is there (the nested
// config's own bytes, with the root edited), and after (the nested config as the installer left it, or
// as a host who followed the note left it). A run that lints nothing is not a pass: the host's own
// source file under src/ has to stay in the report, and a config oxlint cannot parse throws.
import './lib/home.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { borrow } from './lib/borrow.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, '..', 'bin', 'repo-gates.js');
const PAYLOAD = join(HERE, '..', 'payload');
// vitest is named so that --with-drift installs tests/drift-referents.test.ts (it is detected, never run).
const DEPS = { oxlint: '1.82.0', '@oxlint/plugins': '1.82.0', vitest: '3.2.4' };
const OX = borrow(['.bin/oxlint']);
const q = JSON.stringify;

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
const read = (dir, rel) => readFileSync(join(dir, rel), 'utf8');
const run = (dir, ...args) => {
	const r = spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: 'utf8' });
	assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
	return r.stdout;
};
const walk = (dir) =>
	readdirSync(dir).flatMap((n) => {
		const p = join(dir, n);
		return statSync(p).isDirectory() ? walk(p) : [p];
	});

/** A host config noisy enough that every installed script is flagged when this config governs it. */
const NOISY = '"categories": { "correctness": "warn", "pedantic": "warn", "style": "warn" },\n  "rules": { "no-debugger": "error" }';
const ROOT = `{\n  ${NOISY}\n}\n`;
const NESTED = ROOT;

/** A scratch host: its own git repository, oxlint lent, files as given. */
function host(files) {
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-nestox-'));
	const all = {
		'package.json': `${JSON.stringify({ name: 'fx', version: '1.0.0', type: 'module', scripts: { test: 'echo ok' }, devDependencies: DEPS }, null, 2)}\n`,
		'.gitignore': 'node_modules\n',
		'src/ok.ts': 'export const answer: number = 42;\n',
		'.oxlintrc.json': ROOT,
		...files,
	};
	for (const [rel, body] of Object.entries(all)) {
		mkdirSync(dirname(join(dir, rel)), { recursive: true });
		writeFileSync(join(dir, rel), body);
	}
	symlinkSync(OX.dir, join(dir, 'node_modules'));
	git(dir, 'init', '-q');
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'init');
	return dir;
}

/** oxlint's diagnostics per file, over the whole host. Throws when oxlint did not lint (a config it could not read). */
function lint(dir) {
	const r = spawnSync(join(dir, 'node_modules/.bin/oxlint'), ['-f', 'json'], { cwd: dir, encoding: 'utf8' });
	let json;
	try {
		json = JSON.parse(r.stdout);
	} catch {
		throw new Error(`oxlint did not print a report:\n${r.stdout}${r.stderr}`);
	}
	const by = {};
	for (const d of json.diagnostics) by[d.filename] = (by[d.filename] ?? 0) + 1;
	assert.ok(by['src/ok.ts'] > 0, `oxlint has to keep linting the host's own file, or "no diagnostics" proves nothing: ${q(by)}`);
	return by;
}
/** The diagnostics in the files the installer wrote: every report line that is not the host's own src/. */
const inInstalled = (by) => Object.entries(by).filter(([f]) => !f.startsWith('src/'));
const count = (by, under) =>
	Object.entries(by)
		.filter(([f]) => f.startsWith(under))
		.reduce((n, [, c]) => n + c, 0);

/** The lines the report prints for one host file: the first line and the entry lines that follow it. */
function hostLine(out, file) {
	const lines = out.split('\n');
	const at = lines.findIndex((l) => l.startsWith(`    ${file}: `));
	if (at < 0) return null;
	let end = at + 1;
	while (end < lines.length && /^ {6,}\S/.test(lines[end])) end++;
	return lines.slice(at, end).join('\n');
}
const entriesIn = (block) => [...block.slice(block.indexOf('`ignorePatterns` +=') + 1).matchAll(/"([^"\n]+)"/g)].map((m) => m[1]);
/** Every `host files:` line's file, in the order printed. */
const hostFiles = (out) => {
	const block = /^ {2}host files:\n((?: {4}.*\n| {6,}.*\n)*)/m.exec(out)?.[1] ?? '';
	return [...block.matchAll(/^ {4}(\S+): (?:added|WOULD add|NOT edited|present) /gm)].map((m) => m[1]);
};
/** What `after` inserted into `before`, or null when `after` is not `before` plus one insertion. */
function insertion(before, after) {
	let p = 0;
	while (p < before.length && p < after.length && before[p] === after[p]) p++;
	const tail = before.length - p;
	if (after.length < before.length || after.slice(after.length - tail) !== before.slice(p)) return null;
	return after.slice(p, after.length - tail);
}
/** The payload's lintable files under `dir/` (the installer's own paths), relative to `dir`. */
const payloadUnder = (dir) =>
	walk(PAYLOAD)
		.map((p) => relative(PAYLOAD, p).split('\\').join('/'))
		.filter((f) => f.startsWith(`${dir}/`) && /\.[cm]?[jt]sx?$/.test(f))
		.map((f) => f.slice(dir.length + 1))
		.sort();

const opts = { skip: OX.skip };

test(
	'nested config, row 1: tests/.oxlintrc.json in strict JSON gets the entry relative to tests/, every other byte stays, the root edit is the one it was, and the real oxlint stops flagging the installed test',
	opts,
	() => {
		const dir = host({ 'tests/.oxlintrc.json': NESTED });
		const out = run(dir, 'init', '--with-drift');
		const after = read(dir, 'tests/.oxlintrc.json');

		const block = hostLine(out, 'tests/.oxlintrc.json');
		assert.match(block ?? '', /^ {4}tests\/\.oxlintrc\.json: added `ignorePatterns` \+=\s+"drift-referents\.test\.ts"/, `the nested config has its own host files line:\n${out}`);
		assert.deepEqual(entriesIn(block), payloadUnder('tests'), 'every installer path below tests/, relative to tests/, not to the root');
		assert.equal(insertion(NESTED, after), `,\n  "ignorePatterns": [\n    ${payloadUnder('tests').map(q).join(',\n    ')}\n  ]`, "only the new key is the installer's");
		assert.deepEqual(JSON.parse(after).ignorePatterns, payloadUnder('tests'));

		// The root's own line is what it is for a host without the nested config.
		const bare = host({});
		const bareOut = run(bare, 'init', '--with-drift');
		assert.equal(hostLine(out, '.oxlintrc.json'), hostLine(bareOut, '.oxlintrc.json'), 'the root config line does not change');
		assert.equal(read(dir, '.oxlintrc.json'), read(bare, '.oxlintrc.json'), 'nor do its bytes');

		// oxlint: with the nested config as it was, the installed test is linted (the root entry does not reach it).
		const edited = after;
		writeFileSync(join(dir, 'tests/.oxlintrc.json'), NESTED);
		const before = lint(dir);
		assert.ok(count(before, 'tests/') > 0, `baseline: the nested config defeats the root's entry: ${q(before)}`);
		writeFileSync(join(dir, 'tests/.oxlintrc.json'), edited);
		assert.deepEqual(inInstalled(lint(dir)), [], 'with the entry, nothing the installer wrote is linted');
	},
);

test('nested config, row 2: a nested .oxlintrc.jsonc with a comment is a note that leaves every byte; following the note makes the real oxlint stop flagging the installed test', opts, () => {
	const text = `{\n  // mine\n  ${NOISY}\n}\n`;
	const dir = host({ 'tests/.oxlintrc.jsonc': text });
	const out = run(dir, 'init', '--with-drift');
	const block = hostLine(out, 'tests/.oxlintrc.jsonc');
	assert.match(
		block ?? '',
		/^ {4}tests\/\.oxlintrc\.jsonc: NOT edited \(tests\/\.oxlintrc\.jsonc is JSONC, which repo-gates does not rewrite\)\. Add: `ignorePatterns` \+=\s+"drift-referents\.test\.ts"/,
		out,
	);
	assert.deepEqual(entriesIn(block), payloadUnder('tests'));
	assert.equal(read(dir, 'tests/.oxlintrc.jsonc'), text, 'a note writes nothing');
	assert.ok(count(lint(dir), 'tests/') > 0, 'baseline: the nested config defeats the root entry');
	writeFileSync(join(dir, 'tests/.oxlintrc.jsonc'), text.replace(/\n}\n$/, `,\n  "ignorePatterns": ${q(entriesIn(block))}\n}\n`));
	assert.deepEqual(inInstalled(lint(dir)), [], 'the entry the note printed is the one oxlint reads');
});

test('nested config, row 3: a nested config in scripts/lib/ gets the entries relative to scripts/lib/, and the real oxlint stops flagging the installed helpers', opts, () => {
	const dir = host({ 'scripts/lib/.oxlintrc.json': NESTED });
	const out = run(dir, 'init');
	const block = hostLine(out, 'scripts/lib/.oxlintrc.json');
	assert.match(block ?? '', /^ {4}scripts\/lib\/\.oxlintrc\.json: added `ignorePatterns` \+=\n/, out);
	const entries = entriesIn(block);
	assert.deepEqual(entries, payloadUnder('scripts/lib'), 'every installer helper below scripts/lib, relative to it, and nothing else');
	assert.ok(entries.includes('git-env.mjs') && entries.includes('ratchet.mjs') && !entries.some((e) => e.includes('/')), `entries: ${entries}`);
	assert.deepEqual(JSON.parse(read(dir, 'scripts/lib/.oxlintrc.json')).ignorePatterns, entries);
	assert.ok(existsSync(join(dir, 'scripts/lib/git-env.mjs')), 'the helpers landed');

	const after = read(dir, 'scripts/lib/.oxlintrc.json');
	writeFileSync(join(dir, 'scripts/lib/.oxlintrc.json'), NESTED);
	const before = lint(dir);
	assert.ok(count(before, 'scripts/lib/') > 0, `baseline: ${q(before)}`);
	writeFileSync(join(dir, 'scripts/lib/.oxlintrc.json'), after);
	assert.deepEqual(inInstalled(lint(dir)), []);
});

test('nested config, row 4: a nested config in a directory that holds no installed file is never read or written, and prints no line', opts, () => {
	const files = {
		'src/.oxlintrc.json': NESTED,
		'scripts/vendor/.oxlintrc.json': NESTED,
		'docs/.oxlintrc.jsonc': `{ // mine\n}\n`,
		[['tools', 'other', 'oxlint.config.mjs'].join('/')]: 'export default {};\n',
	};
	const dir = host(files);
	const out = run(dir, 'init', '--with-drift');
	for (const [rel, text] of Object.entries(files)) assert.equal(read(dir, rel), text, `${rel} keeps every byte`);
	assert.deepEqual(
		hostFiles(out).filter((f) => f !== '.oxlintrc.json' && !/^(package|tsconfig)\.json$/.test(f)),
		[],
		`no line for them:\n${out}`,
	);
	assert.doesNotMatch(out, /src\/\.oxlintrc|vendor\/\.oxlintrc|docs\/\.oxlintrc|other\/oxlint\.config/);
	// The installer's own writes are the only change under git: none of the four configs is among them.
	assert.deepEqual(git(dir, 'status', '--porcelain', '--', ...Object.keys(files)), '');
});

test('nested config, row 5: the re-run finds the entries in the nested config and prints one present line, writing nothing; a partial list gets only what is missing', opts, () => {
	const dir = host({ 'tests/.oxlintrc.json': NESTED, 'scripts/lib/.oxlintrc.json': NESTED });
	run(dir, 'init', '--with-drift');
	const tests = read(dir, 'tests/.oxlintrc.json');
	const lib = read(dir, 'scripts/lib/.oxlintrc.json');
	const again = run(dir, 'init', '--with-drift');
	assert.match(hostLine(again, 'tests/.oxlintrc.json') ?? '', /^ {4}tests\/\.oxlintrc\.json: present \(\d+ installer paths already in ignorePatterns\)$/, again);
	assert.match(hostLine(again, 'scripts/lib/.oxlintrc.json') ?? '', /^ {4}scripts\/lib\/\.oxlintrc\.json: present \(\d+ installer paths already in ignorePatterns\)$/, again);
	assert.equal(read(dir, 'tests/.oxlintrc.json'), tests, 'no write on the re-run');
	assert.equal(read(dir, 'scripts/lib/.oxlintrc.json'), lib, 'no write on the re-run');

	// One entry the host already had, another missing: only the missing one is added, after the host's own.
	const partial = host({ 'scripts/lib/.oxlintrc.json': `{\n  ${NOISY},\n  "ignorePatterns": [\n    "ratchet.mjs"\n  ]\n}\n` });
	const out = run(partial, 'init');
	const added = entriesIn(hostLine(out, 'scripts/lib/.oxlintrc.json'));
	assert.deepEqual(
		added,
		payloadUnder('scripts/lib').filter((e) => e !== 'ratchet.mjs'),
	);
	assert.deepEqual(JSON.parse(read(partial, 'scripts/lib/.oxlintrc.json')).ignorePatterns, ['ratchet.mjs', ...added]);
});

test(
	'nested config, row 6: a nested oxlint.config.ts is code, so a note with the entries relative to its directory; following the note makes the real oxlint stop flagging the installed test',
	opts,
	() => {
		const ts = `export default {\n  categories: { correctness: 'warn', pedantic: 'warn', style: 'warn' },\n};\n`;
		const dir = host({ 'tests/oxlint.config.ts': ts });
		const out = run(dir, 'init', '--with-drift');
		assert.match(
			hostLine(out, 'tests/oxlint.config.ts') ?? '',
			/^ {4}tests\/oxlint\.config\.ts: NOT edited \(tests\/oxlint\.config\.ts is code, which repo-gates cannot read or edit\)\. Add: `ignorePatterns` \+=\s+"drift-referents\.test\.ts"/,
			out,
		);
		assert.deepEqual(entriesIn(hostLine(out, 'tests/oxlint.config.ts')), payloadUnder('tests'));
		assert.equal(read(dir, 'tests/oxlint.config.ts'), ts);
		assert.ok(count(lint(dir), 'tests/') > 0, 'baseline: oxlint reads the nested code config and it defeats the root entry');
		writeFileSync(join(dir, 'tests/oxlint.config.ts'), ts.replace('};\n', `  ignorePatterns: ${q(payloadUnder('tests'))},\n};\n`));
		assert.deepEqual(inInstalled(lint(dir)), []);
	},
);

test(
	'nested config, row 7: a config in scripts/ and another in scripts/lib/ each get the entries of the files it governs, relative to itself; the closest config governs, so the outer one is not asked for lib/ entries',
	opts,
	() => {
		const dir = host({ 'scripts/.oxlintrc.json': NESTED, 'scripts/lib/.oxlintrc.json': NESTED });
		const out = run(dir, 'init');
		const outer = entriesIn(hostLine(out, 'scripts/.oxlintrc.json'));
		const inner = entriesIn(hostLine(out, 'scripts/lib/.oxlintrc.json'));
		assert.deepEqual(inner, payloadUnder('scripts/lib'));
		assert.ok(outer.length > 5 && outer.every((e) => !e.startsWith('lib/') && !e.startsWith('scripts/')), `outer: ${outer}`);
		assert.deepEqual(
			outer,
			payloadUnder('scripts').filter((e) => !e.startsWith('lib/')),
		);
		assert.deepEqual(inInstalled(lint(dir)), [], 'the real oxlint reads both');
	},
);

test('nested config, row 8: a nested config above the plugin directory gets the plugin entry relative to itself; --dry-run says WOULD add and writes nothing', opts, () => {
	for (const [rel, entry] of [
		['tools/oxlint/.oxlintrc.json', 'anti-slop/**'],
		['tools/.oxlintrc.json', 'oxlint/anti-slop/**'],
	]) {
		const dir = host({ [rel]: NESTED });
		const dry = run(dir, 'init', '--dry-run');
		assert.match(hostLine(dry, rel) ?? '', new RegExp(`^ {4}${rel.replace(/[./]/g, '\\$&')}: WOULD add \`ignorePatterns\` \\+= ${q(entry).replace(/[*/]/g, '\\$&')}$`), dry);
		assert.equal(read(dir, rel), NESTED, 'a dry run writes nothing');
		const out = run(dir, 'init');
		assert.deepEqual(JSON.parse(read(dir, rel)).ignorePatterns, [entry]);
		assert.match(hostLine(out, rel) ?? '', /: added `ignorePatterns` \+= /);
		const after = read(dir, rel);
		writeFileSync(join(dir, rel), NESTED);
		assert.ok(count(lint(dir), 'tools/') > 0, `${rel} baseline: the nested config defeats the root's plugin entry`);
		writeFileSync(join(dir, rel), after);
		assert.deepEqual(inInstalled(lint(dir)), [], rel);
	}
});
