// The dry-run blockers in the installer (B1 bun exec token, B3 the
// TypeScript compiler API, B4 node types, S1 app-identity types, S3 pipe readers).
import './lib/home.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { borrow } from './lib/borrow.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLI = join(ROOT, 'bin', 'repo-gates.js');
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' });
const install = (cwd, ...a) => {
	const r = spawnSync(process.execPath, [CLI, 'init', ...a], { cwd, encoding: 'utf8' });
	assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
	return `${r.stdout}${r.stderr}`;
};

/** A committed host. `files` are written beside package.json; `pkg` is merged into it. */
function host({ pkg = {}, files = {} } = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'rg-runner-'));
	writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'fx', version: '1.0.0', scripts: { test: 'echo ok' }, ...pkg }, null, 2));
	for (const [rel, text] of Object.entries(files)) {
		mkdirSync(dirname(join(dir, rel)), { recursive: true });
		writeFileSync(join(dir, rel), text);
	}
	git(dir, 'init', '-q', '-b', 'main');
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'init');
	return dir;
}
const read = (dir, rel) => readFileSync(join(dir, rel), 'utf8');

function walk(dir, out = []) {
	for (const e of readdirSync(dir)) {
		if (e === '.git' || e === 'node_modules') continue;
		const p = join(dir, e);
		if (statSync(p).isDirectory()) walk(p, out);
		else out.push(p);
	}
	return out;
}

test('B1: a bun host gets plain bunx in every derived command, never `bunx --bun`', () => {
	const dir = host({
		pkg: { devDependencies: { '@biomejs/biome': '^2', vitest: '^5', oxlint: '^1', '@oxlint/plugins': '^1', typescript: '^5', lefthook: '^2', '@playwright/test': '^1' } },
		files: { 'bun.lock': '', 'tsconfig.json': '{}\n', '.github/workflows/x.yml': '' },
	});
	const out = install(dir, '--all');
	const hits = walk(dir).filter((f) => /bunx --bun|\bbun --bun\b/.test(readFileSync(f, 'utf8')));
	assert.deepEqual(
		hits.map((f) => f.slice(dir.length)),
		[],
		'no installed file may force the Bun runtime',
	);
	assert.doesNotMatch(out, /--bun/);
	assert.match(read(dir, 'scripts/gates.sh'), /"bunx biome check"/);
	assert.match(read(dir, 'lefthook.yml'), /run: bunx vitest run --config tests\/drift-referents\.vitest\.config\.ts --silent/);
});

// ---------------------------------------------------------------- B3 ---------

const { maxMajorOf } = await import('../lib/plan.js');
const THREE = ['mirrors', 'test-clones', 'type-laundering'];
const THREE_FILES = [
	'scripts/lib/ts-decls.mjs',
	'scripts/check-mirrors.mjs',
	'scripts/check-test-clones.mjs',
	'scripts/check-type-laundering.mjs',
	'scripts/test-clone-allowlist.json',
	'scripts/type-laundering-allowlist.json',
];
const gateNames = (dir) => /^NAMES=\((.*)\)$/m.exec(read(dir, 'scripts/gates.sh'))[1].split(' ');
/** A package in node_modules that is only its package.json and an index: what detection reads, not what a gate can run. */
function fakePackage(dir, name, version, index = 'module.exports = {};\n') {
	const p = join(dir, 'node_modules', name);
	mkdirSync(p, { recursive: true });
	writeFileSync(join(p, 'package.json'), JSON.stringify({ name, version, main: 'index.js' }));
	writeFileSync(join(p, 'index.js'), index);
}
/** A TypeScript 7 as the native compiler ships it: the main entry has no JS compiler API (measured at 7.0.2: 2 keys). */
const TS7_INDEX = 'module.exports = { version: "7.0.2" };\n';
const tsHost = (devDependencies, installed = {}) => {
	const dir = host({ pkg: { devDependencies }, files: { 'tsconfig.json': '{}\n', '.gitignore': 'node_modules\n' } });
	for (const [name, version] of Object.entries(installed)) fakePackage(dir, name, version, name === 'typescript' && version.startsWith('7') ? TS7_INDEX : undefined);
	return dir;
};

test('B3: the largest major a typescript range can resolve to', () => {
	const rows = {
		'^5.9.3': 5,
		'~6.0': 6,
		'<7': 6,
		'>=5 <7': 6,
		'5.x': 5,
		'5.0 - 6.9': 6,
		'^5 || ^6': 6,
		'^7': 7,
		'7.0.2': 7,
		'^5 || ^7': 7,
		latest: Infinity,
		'*': Infinity,
		'>=5': Infinity,
		next: Infinity,
		'': Infinity,
		'npm:typescript@7': 7,
		'npm:@typescript/typescript6': 6,
	};
	for (const [range, want] of Object.entries(rows)) assert.equal(maxMajorOf(range), want, range);
});

const PIN = JSON.parse(read(ROOT, 'package.json')).devDependencies['oxc-parser'];
const { dir: OXC_MODULES, skip: NO_OXC } = borrow(['oxc-parser/package.json']);
for (const [name, devDependencies, installed, on] of [
	['typescript ^5.9.3, no oxc-parser', { typescript: '^5.9.3' }, {}, false],
	['typescript ^7, oxc-parser declared at the pin, nothing installed', { typescript: '^7', 'oxc-parser': PIN }, {}, true],
	['typescript ^7, oxc-parser declared ^ the pin, nothing installed', { typescript: '^7', 'oxc-parser': `^${PIN}` }, {}, true],
	['typescript 7.0.2 and oxc-parser at the pin installed', { typescript: '^7', 'oxc-parser': PIN }, { typescript: '7.0.2', 'oxc-parser': PIN }, true],
	['oxc-parser installed with nothing declared (hoisted)', { typescript: '^7' }, { 'oxc-parser': PIN }, true],
	['oxc-parser declared at the pin, another minor installed', { typescript: '^7', 'oxc-parser': PIN }, { 'oxc-parser': '0.150.0' }, false],
	['oxc-parser declared latest, nothing installed', { typescript: '^7', 'oxc-parser': 'latest' }, {}, false],
	['oxc-parser declared ^0.160.0, nothing installed', { typescript: '^7', 'oxc-parser': '^0.160.0' }, {}, false],
]) {
	test(`B3: ${name} -> the three parser gates are ${on ? 'installed' : 'left out, with one note'}`, () => {
		const dir = tsHost(devDependencies, installed);
		const out = install(dir, '--with-drift');
		const names = gateNames(dir);
		for (const g of THREE) assert.equal(names.includes(g), on, `${g} in ${names.join(' ')}`);
		assert.ok(names.includes('breakpoints'), 'breakpoints needs no parser and stays');
		for (const f of THREE_FILES) assert.equal(existsSync(join(dir, f)), on, f);
		const notes = out.split('\n').filter((l) => /mirrors \/ test-clones \/ type-laundering/.test(l));
		assert.equal(notes.length, on ? 0 : 1, out);
		if (!on) assert.match(out, new RegExp(`parse with\\n\\s+\`oxc-parser\` ${PIN.replaceAll('.', '\\.')}, the version they are measured against`));
		assert.doesNotMatch(out, /typescript@6|TypeScript 7|compiler API/);
	});
}

test('B3: ts-decls is measured against the oxc-parser version repo-gates pins', () => {
	assert.match(read(ROOT, 'payload/scripts/lib/ts-decls.mjs'), new RegExp(`^export const OXC_PARSER = '${PIN.replaceAll('.', '\\.')}';$`, 'm'));
	assert.match(PIN, /^\d+\.\d+\.\d+$/, 'an exact version, not a range');
});

test("B3: the Node floor of the parser gates is oxc-parser's own engines range, and a Node outside it gets one note", async () => {
	const { OXC_PARSER_NODE, nodeIn, parserNodeFor, parserNodeNote } = await import('../lib/plan.js');
	const { dir, skip } = borrow(['oxc-parser/package.json']);
	if (!skip) assert.equal(OXC_PARSER_NODE, JSON.parse(read(dir, 'oxc-parser/package.json')).engines.node);
	// An empty directory pins no Node, so the installer's Node (passed in) decides.
	const bare = mkdtempSync(join(tmpdir(), 'rg-nopin-'));
	const note = (v) => parserNodeNote(parserNodeFor(bare, {}, v));
	for (const [v, inRange] of [
		['18.20.4', false],
		['20.18.9', false],
		['20.19.0', true],
		['21.7.0', false],
		['22.11.0', false],
		['22.12.0', true],
		['24.22.1', true],
	]) {
		assert.equal(nodeIn(OXC_PARSER_NODE, v), inRange, v);
		assert.equal(note(v) === null, inRange, v);
	}
	assert.match(note('18.20.4'), /Node 18\.20\.4/);
	assert.ok(note('18.20.4').includes(OXC_PARSER_NODE));
	// The Node note says what Node it judged and nothing about the setup skill: the note on the left-out gates says that, once.
	assert.doesNotMatch(note('18.20.4'), /setup skill/);
	assert.match(read(ROOT, 'docs/REFERENCE.md'), new RegExp(`Node \`${OXC_PARSER_NODE.replace(/[|^.]/g, '\\$&')}\``), 'the reference states the floor');
});

test('the reference upgrade note says what the parity run compared and which files read differently', () => {
	const note = read(ROOT, 'docs/REFERENCE.md').replace(/\s+/g, ' ');
	assert.match(note, /compared, for each declaration, the printed body text and its hash/);
	for (const differs of ['an enum member with a numeric name', '`a?.b = 1`', 'a regular expression with a repeated flag', 'A legacy octal literal (`010`) stopped them before and is now read']) {
		assert.ok(note.includes(differs), differs);
	}
});

test('B3: ts-decls stops as BROKEN, with no stack trace, when oxc-parser is another minor or does not load', () => {
	const dir = tsHost({ typescript: '^7', 'oxc-parser': PIN }, { typescript: '7.0.2' });
	install(dir, '--with-drift');
	const run = (script) => spawnSync(process.execPath, [`scripts/${script}.mjs`], { cwd: dir, encoding: 'utf8' });
	fakePackage(dir, 'oxc-parser', '0.170.0');
	for (const script of ['check-mirrors', 'check-test-clones', 'check-type-laundering']) {
		const r = run(script);
		assert.equal(r.status, 1, `${script}: ${r.stdout}${r.stderr}`);
		assert.match(r.stderr, /BROKEN {2}the installed `oxc-parser` is 0\.170\.0/, script);
		assert.doesNotMatch(r.stderr, /TypeError|at file:/, script);
	}
	fakePackage(dir, 'oxc-parser', PIN, 'throw new Error("no native binding for this platform");\n');
	writeFileSync(join(dir, 'node_modules/oxc-parser/package.json'), JSON.stringify({ name: 'oxc-parser', version: PIN, main: 'index.js', exports: { '.': './index.js', './*': './*' } }));
	for (const script of ['check-mirrors', 'check-test-clones', 'check-type-laundering']) {
		const r = run(script);
		assert.equal(r.status, 1, `${script}: ${r.stdout}${r.stderr}`);
		assert.match(r.stderr, /BROKEN {2}the `oxc-parser` package does not load \(no native binding for this platform\)/, script);
	}
});

test('B3: a re-run without oxc-parser keeps the rows of the parser gates an earlier install left on disk', () => {
	const dir = tsHost({ typescript: '^5.9.3', 'oxc-parser': PIN });
	install(dir, '--with-drift');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'install');
	// The parser goes (or the host upgrades from a payload that parsed with typescript), and gates.sh is rewritten.
	const pkg = JSON.parse(read(dir, 'package.json'));
	delete pkg.devDependencies['oxc-parser'];
	writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg, null, 2));
	rmSync(join(dir, 'scripts/check-type-laundering.mjs'));
	git(dir, 'commit', '-qam', 'drop the parser and one gate');
	const out = install(dir, '--with-drift', '--force');
	const names = gateNames(dir);
	assert.deepEqual(
		THREE.filter((g) => names.includes(g)),
		['mirrors', 'test-clones'],
		names.join(' '),
	);
	assert.match(out, /mirrors \/ test-clones: kept from an earlier install, with their gate rows/);
	assert.match(out, /type-laundering were NOT installed: they parse with/);
	const r = spawnSync(process.execPath, ['scripts/check-ci-skips.mjs'], { cwd: dir, encoding: 'utf8' });
	assert.equal(r.status, 0, `a kept check-*.mjs with no row is what ci-skips refuses: ${r.stdout}${r.stderr}`);
});

// The drift files of the last payload whose three parser gates imported `typescript`, verbatim: what an upgrade finds.
const OLD_DRIFT = join(ROOT, 'test/fixtures/drift-typescript');
const OLD_DRIFT_FILES = ['check-mirrors', 'check-test-clones', 'check-type-laundering', 'lib/ts-decls'];
function oldDrift(dir, files = OLD_DRIFT_FILES) {
	for (const f of files) {
		mkdirSync(dirname(join(dir, 'scripts', `${f}.mjs`)), { recursive: true });
		writeFileSync(join(dir, 'scripts', `${f}.mjs`), read(OLD_DRIFT, `${f}.mjs`));
	}
}
const planOf = (cwd, ...a) => JSON.parse(spawnSync(process.execPath, [CLI, 'init', '--plan-json', ...a], { cwd, encoding: 'utf8' }).stdout);

test('B3: on a TypeScript 7 host without oxc-parser, kept typescript-based gates are named as failing now, with the fix, and the parser row leaves them', () => {
	const dir = tsHost({ typescript: '^7' }, { typescript: '7.0.2' });
	oldDrift(dir);
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'an install from the payload before the parser');
	const row = planOf(dir, '--with-drift').missingPackages.find((m) => m.id === 'oxc-parser');
	assert.deepEqual(row.leaves, THREE);
	const out = install(dir, '--with-drift');
	const note = /mirrors \/ test-clones \/ type-laundering: kept from an earlier install[\s\S]*?(?=\n\S|\n {2}\S|$)/.exec(out)?.[0];
	assert.ok(note, out);
	assert.match(note, /fail now/);
	assert.match(note, /no JS compiler API/);
	assert.ok(note.includes(row.command), `the fix names the row's command: ${note}`);
	assert.match(note, /--refresh scripts\/lib\/ts-decls\.mjs/);
});

test('B3: on a TypeScript 6 host the same kept typescript-based gates still run: the note does not say they fail, and the row leaves none of them', () => {
	const dir = tsHost({ typescript: '^5.9.3' }, { typescript: '5.9.3' });
	oldDrift(dir);
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'an install from the payload before the parser');
	assert.deepEqual(planOf(dir, '--with-drift').missingPackages.find((m) => m.id === 'oxc-parser').leaves, []);
	const out = install(dir, '--with-drift');
	assert.match(out, /mirrors \/ test-clones \/ type-laundering: kept from an earlier install/);
	assert.doesNotMatch(out, /fail now/);
});

const PARSER_UNIT = ['scripts/lib/ts-decls.mjs', 'scripts/check-mirrors.mjs', 'scripts/check-test-clones.mjs', 'scripts/check-type-laundering.mjs'];
const RECORD_FILE = 'scripts/repo-gates-files.json';

test('B3: ts-decls and the three parser checks are one unit: the stale note names one command, and --refresh of one refreshes all four', () => {
	const dir = tsHost({ typescript: '^5.9.3', 'oxc-parser': PIN });
	install(dir, '--with-drift');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'install');
	oldDrift(dir);
	const rec = JSON.parse(read(dir, RECORD_FILE));
	for (const f of PARSER_UNIT) rec.files[f] = '000000000000';
	writeFileSync(join(dir, RECORD_FILE), JSON.stringify(rec, null, '\t'));
	git(dir, 'commit', '-qam', 'an install from the payload before the parser');
	const out = install(dir, '--with-drift');
	for (const f of PARSER_UNIT) assert.ok(out.includes(`      ${f}\n`), `${f} named as older:\n${out}`);
	assert.match(out, /one unit[\s\S]*?`--refresh scripts\/lib\/ts-decls\.mjs`/);
	install(dir, '--with-drift', '--refresh', 'scripts/check-mirrors.mjs');
	for (const f of PARSER_UNIT) assert.equal(read(dir, f), read(ROOT, `payload/${f}`), `${f} refreshed with the one asked for`);
	assert.doesNotMatch(install(dir, '--with-drift'), /older than this repo-gates payload/);
});

// Each check of one version with the library of the other: never a pass, never a raw stack, always the fix.
for (const g of THREE) {
	for (const [which, old] of [
		[`a new check-${g} with the old ts-decls`, ['lib/ts-decls']],
		[`the old check-${g} with the new ts-decls`, [`check-${g}`]],
	]) {
		test(`B3: ${which} stops as BROKEN and names the refresh`, { skip: NO_OXC }, () => {
			const dir = tsHost({ typescript: '^5.9.3', 'oxc-parser': PIN });
			mkdirSync(join(dir, 'node_modules'), { recursive: true });
			for (const name of ['oxc-parser', 'typescript']) symlinkSync(join(OXC_MODULES, name), join(dir, 'node_modules', name));
			mkdirSync(join(dir, 'src'));
			writeFileSync(join(dir, 'src/client.ts'), 'export type Client = { get(): string };\n');
			writeFileSync(join(dir, 'src/a.test.ts'), "import type { Client } from './client';\nexport const c = {} as unknown as Client;\n");
			install(dir, '--with-drift');
			oldDrift(dir, old);
			git(dir, 'add', '-A');
			git(dir, 'commit', '-qm', 'a partial refresh');
			const r = spawnSync(process.execPath, [`scripts/check-${g}.mjs`], { cwd: dir, encoding: 'utf8' });
			const out = `${r.stdout}${r.stderr}`;
			assert.equal(r.status, 1, out);
			assert.match(out, /BROKEN/, out);
			assert.match(out, /--refresh scripts\/lib\/ts-decls\.mjs/, out);
			assert.doesNotMatch(out, /SyntaxError|TypeError|\n\s+at /, out);
		});
	}
}

test('B3: the three checks load ts-decls with one function, byte for byte the same in each', () => {
	const fn = (g) => /\nasync function loadTsDecls\(\) \{\n[\s\S]*?\n\}\n/.exec(read(ROOT, `payload/scripts/check-${g}.mjs`))?.[0];
	assert.ok(fn('mirrors'), 'check-mirrors has loadTsDecls');
	for (const g of THREE) assert.equal(fn(g), fn('mirrors'), g);
	const version = /^export const TS_DECLS_VERSION = (\d+);$/m.exec(read(ROOT, 'payload/scripts/lib/ts-decls.mjs'))?.[1];
	assert.ok(version, 'ts-decls exports its version');
	assert.ok(fn('mirrors').includes(`!== ${version})`), 'the checks ask for that version');
});

test('B3: a TypeScript 7 host that adds oxc-parser gets the three on a plain re-run, rows added to the kept gates.sh', () => {
	const dir = tsHost({ typescript: '^7' }, { typescript: '7.0.2' });
	install(dir, '--with-drift');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'install');
	const pkg = JSON.parse(read(dir, 'package.json'));
	pkg.devDependencies['oxc-parser'] = PIN;
	writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg, null, 2));
	git(dir, 'commit', '-qam', 'add the parser');
	install(dir, '--with-drift');
	const names = gateNames(dir);
	for (const g of THREE) assert.ok(names.includes(g), `${g} in ${names.join(' ')}`);
	for (const f of THREE_FILES) assert.ok(existsSync(join(dir, f)), f);
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'the parser gates');
	const r = spawnSync(process.execPath, ['scripts/check-ci-skips.mjs'], { cwd: dir, encoding: 'utf8' });
	assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
});

test('B3: on a TypeScript 7 host the three gates run, with oxc-parser and no compiler API', { skip: NO_OXC }, () => {
	const dir = tsHost({ typescript: '^7', 'oxc-parser': PIN }, { typescript: '7.0.2' });
	symlinkSync(join(OXC_MODULES, 'oxc-parser'), join(dir, 'node_modules', 'oxc-parser'));
	const body = 'export function total(rows: number[]): number {\n\tlet sum = 0;\n\tfor (const row of rows) sum += row * 2 + 1;\n\treturn sum;\n}\n';
	// Built by join so the guard that reads this file's own comments does not take a fixture for a claim.
	const tag = ['/**', '@mirrors', 'src/a.ts#total', '*/'].join(' ');
	mkdirSync(join(dir, 'src'));
	writeFileSync(join(dir, 'src/a.ts'), body);
	writeFileSync(join(dir, 'src/b.ts'), `${tag}\n${body}`);
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'sources');
	const out = install(dir, '--with-drift');
	assert.doesNotMatch(out, /mirrors \/ test-clones \/ type-laundering were NOT installed/, out);
	for (const f of THREE_FILES.filter((f) => f.endsWith('.mjs'))) assert.doesNotMatch(read(dir, f), /from 'typescript'/, f);
	for (const g of THREE) {
		const r = spawnSync(process.execPath, [`scripts/check-${g}.mjs`], { cwd: dir, encoding: 'utf8' });
		assert.equal(r.status, 0, `${g}: ${r.stdout}${r.stderr}`);
		assert.doesNotMatch(`${r.stdout}${r.stderr}`, /BROKEN/, g);
		if (g === 'mirrors') assert.match(r.stdout, /1 annotation\(s\), 1 holding, 0 broken/, r.stdout);
	}
	// And the same annotation goes red when the copy drifts.
	writeFileSync(join(dir, 'src/b.ts'), `${tag}\n${body.replace('* 2', '* 3')}`);
	git(dir, 'commit', '-qam', 'drift');
	const r = spawnSync(process.execPath, ['scripts/check-mirrors.mjs'], { cwd: dir, encoding: 'utf8' });
	assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
	assert.match(`${r.stdout}${r.stderr}`, /MIRROR BROKEN {2}src\/b\.ts:1 {2}total/);
});

// ---------------------------------------------------------------- B4 ---------

const NODE_TS = ['tests/e2e/lease-check.ts', 'tests/e2e/temp-dir.ts', 'tests/helpers/temp-dir.ts'];
const NODE_NOTE = /Add `@types\/node` as a dev dependency/;
const nodeHost = (devDependencies, files = {}) =>
	host({ pkg: { devDependencies: { vitest: '^5', '@playwright/test': '^1', typescript: '^5.9.3', ...devDependencies } }, files: { 'tsconfig.json': '{}\n', ...files } });

test('B4: a TypeScript host with no node types gets one note naming the package and the files that need it', () => {
	const dir = nodeHost({});
	const out = install(dir, '--with-lanes');
	const note = /Add `@types\/node`[\s\S]*?installs no package\./.exec(out)?.[0];
	assert.ok(note, out);
	for (const f of NODE_TS) assert.ok(note.includes(f), `${f} not named in: ${note}`);
	assert.match(note, /bun-types[\s\S]*@types\/bun/);
});

for (const [name, mk] of [
	['@types/node declared', () => nodeHost({ '@types/node': '^22' })],
	['bun-types declared', () => nodeHost({ 'bun-types': '^1' })],
	['@types/bun declared', () => nodeHost({ '@types/bun': '^1' })],
	[
		'@types/node installed, not declared',
		() => {
			const d = nodeHost({}, { '.gitignore': 'node_modules\n' });
			mkdirSync(join(d, 'node_modules/@types/node'), { recursive: true });
			writeFileSync(join(d, 'node_modules/@types/node/package.json'), '{"name":"@types/node","version":"22.0.0"}');
			return d;
		},
	],
	['no typescript at all', () => host({ pkg: { devDependencies: { vitest: '^5' } } })],
]) {
	test(`B4: no node-types note when ${name}`, () => {
		assert.doesNotMatch(install(mk(), '--with-lanes'), NODE_NOTE);
	});
}

const BORROWED = ['typescript', 'vitest', '@playwright/test', '@types/node', '@oxlint/plugins'];
// `typescript/bin/tsc`, run through node: `.bin/tsc` is whichever of `typescript` and the `typescript6` alias npm linked last.
const { dir: MODULES, skip: NO_TSC } = borrow([...BORROWED.map((p) => `${p}/package.json`), 'typescript/bin/tsc']);

/** Every `.ts` the install put in a host (tests/, tools/), type-checked by the borrowed tsc under `strict`. The plugin imports its siblings with a `.ts` extension, which needs allowImportingTsExtensions. */
function tscStrict(dir, { nodeTypes = true, extra = {} } = {}) {
	for (const p of BORROWED.filter((p) => nodeTypes || p !== '@types/node')) {
		mkdirSync(dirname(join(dir, 'node_modules', p)), { recursive: true });
		symlinkSync(join(MODULES, p), join(dir, 'node_modules', p));
	}
	writeFileSync(
		join(dir, 'tsconfig.check.json'),
		JSON.stringify({
			compilerOptions: { strict: true, target: 'ES2022', module: 'ESNext', moduleResolution: 'bundler', noEmit: true, skipLibCheck: true, allowImportingTsExtensions: true, ...extra },
			include: ['tests/**/*.ts', 'tools/**/*.ts', '*.ts'],
		}),
	);
	const r = spawnSync(process.execPath, [join(MODULES, 'typescript/bin/tsc'), '-p', 'tsconfig.check.json'], { cwd: dir, encoding: 'utf8' });
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

test('B4: every installed .ts file of an all-layers install type-checks under strict with node types', { skip: NO_TSC }, () => {
	const dir = nodeHost({ oxlint: '^1', '@oxlint/plugins': '^1' }, { '.gitignore': 'node_modules\n', 'bun.lock': '' });
	install(dir, '--with-lanes', '--with-drift');
	const ts = walk(dir)
		.map((f) => f.slice(dir.length + 1))
		.filter((f) => f.endsWith('.ts'));
	assert.deepEqual(
		ts.filter((f) => f.startsWith('tests/')).sort(),
		['tests/drift-referents.test.ts', 'tests/drift-referents.vitest.config.ts', ...NODE_TS].sort(),
		'the installed test .ts set changed: say here whether each type-checks',
	);
	assert.ok(
		ts.some((f) => f === 'tools/oxlint/anti-slop/index.ts'),
		'the anti-slop plugin was not installed',
	);
	const r = tscStrict(dir);
	assert.equal(r.status, 0, r.out);
});

test('B4: without node types the same install is red, which is what the note warns of', { skip: NO_TSC }, () => {
	const dir = nodeHost({}, { '.gitignore': 'node_modules\n' });
	install(dir, '--with-lanes');
	const r = tscStrict(dir, { nodeTypes: false });
	assert.notEqual(r.status, 0);
	assert.match(r.out, /TS2307|TS2591/);
});

// ---------------------------------------------------------------- S1 ---------

test('S1: a TypeScript file can import scripts/app-identity.mjs with no allowJs, and not without its declaration', { skip: NO_TSC }, () => {
	const dir = nodeHost({}, { '.gitignore': 'node_modules\n' });
	install(dir, '--with-lanes');
	assert.ok(existsSync(join(dir, 'scripts/app-identity.d.mts')), 'the declaration is installed beside the module');
	writeFileSync(
		join(dir, 'playwright.config.ts'),
		"import { APP_MARKERS, APP_NAME, DEFAULT_PORT, isAppResponseBody } from './scripts/app-identity.mjs';\nexport const port: string = DEFAULT_PORT;\nexport const name: string = APP_NAME;\nexport const markers: string[] = APP_MARKERS;\nexport const ok: boolean | null = isAppResponseBody('x');\n",
	);
	const green = tscStrict(dir);
	assert.equal(green.status, 0, green.out);
	rmSync(join(dir, 'scripts/app-identity.d.mts'));
	const red = spawnSync(process.execPath, [join(MODULES, 'typescript/bin/tsc'), '-p', 'tsconfig.check.json'], { cwd: dir, encoding: 'utf8' });
	assert.match(`${red.stdout}${red.stderr}`, /TS7016/);
});

// ---------------------------------------------------------------- S3 ---------

const HAS_LSOF = spawnSync('lsof', ['-v']).error === undefined;
const NO_E2E = HAS_LSOF ? false : 'no lsof: e2e-environment and the lease read the port with it';
const sleepNow = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const freePort = async () => {
	const { createServer } = await import('node:net');
	return new Promise((resolve) => {
		const s = createServer();
		s.listen(0, '127.0.0.1', () => {
			const { port } = s.address();
			s.close(() => resolve(port));
		});
	});
};
/** Pids whose command line contains `needle`, polled for up to `waitMs` for them to go. */
function survivors(needle, waitMs = 3000) {
	for (let t = 0; ; t += 100) {
		const r = spawnSync('pgrep', ['-f', '--', needle], { encoding: 'utf8' });
		const pids = r.stdout.split('\n').filter(Boolean);
		if (pids.length === 0 || t >= waitMs) return pids;
		sleepNow(100);
	}
}

/** A committed host with the lanes layer and Playwright, and a fake `npx` that
 *  writes the JSON report a sweep would (and, with FAKE_DIRTY, an untracked
 *  test-results/ file) and exits 0. The fake lives outside the host. */
function sweepHost() {
	const dir = host({ pkg: { devDependencies: { '@playwright/test': '^1' } } });
	install(dir, '--with-lanes');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'install');
	const bin = mkdtempSync(join(tmpdir(), 'rg-runner-bin-'));
	writeFileSync(
		join(bin, 'npx'),
		`#!/bin/sh
printf '{"stats":{"startTime":"%s","duration":1,"expected":1,"unexpected":0,"skipped":0,"flaky":0},"suites":[],"errors":[]}\\n' "$(date -u +%Y-%m-%dT%H:%M:%S.000Z)" > "$PLAYWRIGHT_JSON_OUTPUT_NAME"
if [ -n "$FAKE_DIRTY" ]; then mkdir -p test-results && echo x > test-results/a.txt && echo x > test-results/b.txt; fi
echo "fake playwright ran"
`,
		{ mode: 0o755 },
	);
	return { dir, bin };
}

test('S3: e2e-full.sh read through a pipe returns promptly, and nothing it started outlives the run', { skip: NO_E2E }, async () => {
	const { dir, bin } = sweepHost();
	const bound = String(3600 + (process.pid % 1000));
	const env = {
		...process.env,
		PATH: `${bin}:${process.env.PATH}`,
		E2E_PORT: String(await freePort()),
		E2E_LEASE_WATCHDOG_S: bound,
		TMPDIR: mkdtempSync(join(tmpdir(), 'rg-runner-tmp-')),
	};
	const t0 = Date.now();
	const r = spawnSync('bash', ['-c', 'bash scripts/e2e-full.sh 2>&1 | cat'], { cwd: dir, encoding: 'utf8', env, timeout: 30000 });
	const ms = Date.now() - t0;
	const left = [...survivors(`sleep ${bound}`), ...survivors(`${dir}/.git/e2e-full.log`)];
	for (const pid of left) spawnSync('kill', ['-9', pid]);
	assert.notEqual(r.error?.code, 'ETIMEDOUT', `the pipe reader hung for ${ms}ms on a sweep that took a second`);
	assert.match(r.stdout, /e2e stamped [0-9a-f]{12} — 1 passed, 0 failed, 0 skipped/);
	assert.ok(ms < 20000, `took ${ms}ms`);
	assert.deepEqual(left, [], 'a sleep or tee of the run outlived it');
});

test('S3: a fast command under the lease leaves no watchdog sleep behind, over many runs', { skip: NO_E2E }, () => {
	const dir = host();
	install(dir, '--with-lanes');
	const bound = String(4600 + (process.pid % 1000));
	const tmp = mkdtempSync(join(tmpdir(), 'rg-runner-tmp-'));
	for (let i = 0; i < 12; i++) {
		const r = spawnSync('bash', ['-c', 'bash scripts/e2e-lease.sh with probe -- true > >(cat) 2>&1'], {
			cwd: dir,
			encoding: 'utf8',
			env: { ...process.env, TMPDIR: tmp, E2E_LEASE_WATCHDOG_S: bound, E2E_PORT: '' },
			timeout: 15000,
		});
		assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
	}
	const left = survivors(`sleep ${bound}`);
	for (const pid of left) spawnSync('kill', ['-9', pid]);
	assert.deepEqual(left, [], 'a watchdog sleep outlived its run');
});

test('S3: the watchdog still kills a run that outlives the bound', { skip: NO_E2E }, () => {
	const dir = host();
	install(dir, '--with-lanes');
	const r = spawnSync('bash', ['scripts/e2e-lease.sh', 'with', 'probe', '--', 'sleep', '30'], {
		cwd: dir,
		encoding: 'utf8',
		timeout: 15000,
		env: { ...process.env, TMPDIR: mkdtempSync(join(tmpdir(), 'rg-runner-tmp-')), E2E_LEASE_WATCHDOG_S: '1', E2E_PORT: '' },
	});
	assert.equal(r.status, 137);
	assert.match(r.stderr, /e2e-lease: WATCHDOG fired after 1s/);
});

test('the stamp refusal for a dirty tree names the dirty paths', { skip: NO_E2E }, async () => {
	const { dir, bin } = sweepHost();
	const r = spawnSync('bash', ['-c', 'bash scripts/e2e-full.sh 2>&1 | cat'], {
		cwd: dir,
		encoding: 'utf8',
		timeout: 30000,
		env: {
			...process.env,
			PATH: `${bin}:${process.env.PATH}`,
			FAKE_DIRTY: '1',
			E2E_PORT: String(await freePort()),
			E2E_LEASE_WATCHDOG_S: '600',
			TMPDIR: mkdtempSync(join(tmpdir(), 'rg-runner-tmp-')),
		},
	});
	assert.match(r.stdout, /NO STAMP WRITTEN — the tree is dirty — the run was not against a commit\. Dirty: test-results\/\. An untracked path counts/);
});
