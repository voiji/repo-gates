// Mirrors, test-clones and type-laundering read .tsx/.jsx/.mts/.cts/.cjs, each in the language
// its extension needs. Each claim by inversion in a scratch git host with the payload scripts copied in and
// `oxc-parser` lent from repo-gates' own node_modules; SKIPS when it is not installed (a skip is not a pass).
import './lib/home.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { borrow } from './lib/borrow.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const { dir: MODULES, skip: SKIP } = borrow(['oxc-parser/package.json']);
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' });

/** A scratch host: the drift scripts installed as they would be, plus `files`, committed. */
function host(files) {
	const dir = mkdtempSync(join(tmpdir(), 'rg-parse-'));
	writeFileSync(join(dir, 'package.json'), '{"name":"fx","version":"1.0.0"}\n');
	mkdirSync(join(dir, 'scripts'));
	cpSync(join(ROOT, 'payload/scripts/lib'), join(dir, 'scripts/lib'), { recursive: true });
	for (const f of [
		'check-mirrors.mjs',
		'check-test-clones.mjs',
		'check-type-laundering.mjs',
		'test-clone-allowlist.json',
		'type-laundering-allowlist.json',
	]) {
		cpSync(join(ROOT, 'payload/scripts', f), join(dir, 'scripts', f));
	}
	symlinkSync(MODULES, join(dir, 'node_modules'));
	for (const [p, body] of Object.entries(files)) {
		mkdirSync(dirname(join(dir, p)), { recursive: true });
		writeFileSync(join(dir, p), body);
	}
	git(dir, 'init', '-q');
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'init');
	return dir;
}
const gate = (dir, name) => {
	const r = spawnSync(process.execPath, [`scripts/check-${name}.mjs`], { cwd: dir, encoding: 'utf8' });
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
};

// Built by join so the guard that reads this file's own comments does not take a fixture for a claim.
const mirrors = (target) => ['/**', '@mirrors', target, '*/'].join(' ');
const JSX_BODY = (tag) =>
	`export function Panel(props: { items: string[] }) {\n\tconst rows = props.items.map((item, index) => <li key={index} className="row-${tag}">{item}</li>);\n\treturn <section className="panel"><h2>Items in this panel</h2><ul>{rows}</ul><footer>{props.items.length} entries shown here</footer></section>;\n}\n`;
const TWIN = `export class FakeStore {\n\tprivate rows: string[] = [];\n\tadd(row: string) { this.rows.push(row); return this.rows.length; }\n\tremove(row: string) { this.rows = this.rows.filter((r) => r !== row); return this.rows.length; }\n\tlist() { return [...this.rows]; }\n\tclear() { this.rows = []; }\n\tasync flush() { const out = [...this.rows]; this.rows = []; return out; }\n}\n`;

test('type-laundering counts an `as unknown as <local type>` in a .test.tsx', { skip: SKIP }, () => {
	const dir = host({
		'src/client.ts': 'export type Client = { get(): string };\n',
		'src/a.test.tsx': `import type { Client } from './client';\nconst el = <div>hi</div>;\nexport const c = {} as unknown as Client;\nexport { el };\n`,
	});
	const r = gate(dir, 'type-laundering');
	assert.doesNotMatch(r.out, /ZERO|BROKEN|syntax error/, r.out);
	assert.match(r.out, /src\/a\.test\.tsx/, r.out);
});

test('type-laundering reads .test.mts and .test.cts', { skip: SKIP }, () => {
	const cast = (n) => `import type { Client } from './client';\nexport const c${n} = {} as unknown as Client;\n`;
	const dir = host({
		'src/client.ts': 'export type Client = { get(): string };\n',
		'src/a.test.mts': cast(1),
		'src/b.test.cts': cast(2),
	});
	const r = gate(dir, 'type-laundering');
	assert.match(r.out, /src\/a\.test\.mts/, r.out);
	assert.match(r.out, /src\/b\.test\.cts/, r.out);
});

// Code the TypeScript parser read and oxc refuses: oxc gives an empty program for it (one error, no statements), so a
// gate that walked that program would find no cast where the old one found one.
for (const [name, broken] of [
	['an enum member with a numeric name', 'enum E { 1 = 2 }\n'],
	['an assignment to an optional chain', 'declare const a: { b?: number };\na?.b = 1;\n'],
	['a regular expression with a repeated flag', 'export const r = /x/gg;\n'],
]) {
	test(`type-laundering refuses a file the parser cannot read, as BROKEN, not as a file with no casts: ${name}`, { skip: SKIP }, () => {
		const dir = host({
			'src/client.ts': 'export type Client = { get(): string };\n',
			'src/a.test.ts': `import type { Client } from './client';\nexport const c = {} as unknown as Client;\n${broken}`,
		});
		const r = gate(dir, 'type-laundering');
		assert.equal(r.status, 1, r.out);
		assert.match(r.out, /ts-decls is BROKEN on src\/a\.test\.ts: the parser reported/, r.out);
		assert.match(r.out, /zero reads as clean/, r.out);
		assert.doesNotMatch(r.out, /0 chain|SKIP/, r.out);
	});
}

test('test-clones finds identical test doubles when one lives in a .tsx file', { skip: SKIP }, () => {
	const dir = host({ 'src/a.test.ts': TWIN, 'src/b.test.tsx': `${TWIN}export const el = <p>x</p>;\n` });
	const r = gate(dir, 'test-clones');
	assert.doesNotMatch(r.out, /BROKEN|syntax error/, r.out);
	assert.match(r.out, /FakeStore/, r.out);
	assert.match(r.out, /b\.test\.tsx/, r.out);
});

test('test-clones reads a .test.mts and a .test.cts', { skip: SKIP }, () => {
	const dir = host({ 'src/a.test.mts': TWIN, 'src/b.test.cts': TWIN });
	const r = gate(dir, 'test-clones');
	assert.match(r.out, /a\.test\.mts/, r.out);
	assert.match(r.out, /b\.test\.cts/, r.out);
});

test('mirrors reads an annotation documented in a JSDoc (in backticks, beside a {@link}) as text, as the TypeScript parser did, and still checks a real one', { skip: SKIP }, () => {
	// Built by join, as `mirrors` above: the form a host's own docs show, with a path that does not exist.
	const shown = ['@mirrors', './nowhere#gone'].join(' ');
	const body = 'export function total(rows: number[]): number {\n\tlet sum = 0;\n\tfor (const row of rows) sum += row * 2 + 1;\n\treturn sum;\n}\n';
	const dir = host({
		'src/a.ts': body,
		'src/docs.ts': [
			`/**\n * Mark a copy with \`${shown}\` on its JSDoc.\n */\nexport function first() { return 1; }\n`,
			`/** See {@link first} for the form (${shown}). */\nexport function second() { return 2; }\n`,
			`/**\n * Copy of {@link total}, \`${shown}\` style.\n * ${['@mirrors', ['.', 'a.ts#total'].join('/')].join(' ')}\n */\n${body.replace('total', 'copy')}`,
		].join('\n'),
	});
	const r = gate(dir, 'mirrors');
	assert.equal(r.status, 0, r.out);
	assert.match(r.out, /1 annotation\(s\), 1 holding, 0 broken/, r.out);
	assert.match(r.out, /occurrence\(s\) in code, not comments/, r.out);
	assert.doesNotMatch(r.out, /UNRESOLVED/, r.out);
});

// oxc ends a `//` comment after its trailing spaces and tabs; the TypeScript parser read that comment as the
// declaration's leading trivia all the same. A wrong path must stay UNRESOLVED PATH, not turn UNATTACHED.
for (const [ws, wsName] of [[' ', 'a trailing space'], ['\t', 'a trailing tab'], [' \t ', 'spaces and a tab']]) {
	for (const [eol, eolName] of [['\n', 'LF'], ['\r\n', 'CRLF']]) {
		test(`mirrors attaches a // annotation with ${wsName} after it (${eolName})`, { skip: SKIP }, () => {
			const fn = 'export function original(x: number) { return x + 1; }';
			const line = (target) => ['//', '@mirrors', `${target}${ws}`].join(' ');
			const ok = host({ 'src/other.ts': `${fn}${eol}`, 'src/b.ts': `${line('src/other.ts#original')}${eol}${fn}${eol}` });
			const r = gate(ok, 'mirrors');
			assert.equal(r.status, 0, r.out);
			assert.match(r.out, /1 annotation\(s\), 1 holding, 0 broken/, r.out);
			assert.match(r.out, /src\/b\.ts:1 original == src\/other\.ts#original/, r.out);
			const bad = host({ 'src/other.ts': `${fn}${eol}`, 'src/b.ts': `${line('src/nowhere.ts#original')}${eol}${fn}${eol}` });
			const b = gate(bad, 'mirrors');
			assert.equal(b.status, 1, b.out);
			assert.match(b.out, /UNRESOLVED PATH/, b.out);
			assert.doesNotMatch(b.out, /UNATTACHED/, b.out);
		});
	}
}

test('mirrors holds a .tsx mirror and refuses a broken one', { skip: SKIP }, () => {
	const dir = host({
		'src/a.tsx': JSX_BODY('a'),
		'src/b.tsx': `${mirrors('./a.tsx#Panel')}\n${JSX_BODY('a')}`,
	});
	const ok = gate(dir, 'mirrors');
	assert.equal(ok.status, 0, ok.out);
	const bad = host({
		'src/a.tsx': JSX_BODY('a'),
		'src/b.tsx': `${mirrors('./a.tsx#Panel')}\n${JSX_BODY('b')}`,
	});
	const red = gate(bad, 'mirrors');
	assert.equal(red.status, 1, red.out);
	assert.match(red.out, /MIRROR BROKEN {2}src\/b\.tsx/, red.out);
	assert.doesNotMatch(red.out, /UNSCANNABLE|syntax error/, red.out);
});

test('mirrors names the real extension list when an annotation sits in a file it does not parse', { skip: SKIP }, () => {
	const dir = host({
		'src/a.tsx': JSX_BODY('a'),
		'src/b.tsx': `${mirrors('./a.tsx#Panel')}\n${JSX_BODY('a')}`,
		'notes.md': `<!-- ${['@mirrors', ['.', 'src', 'a.tsx#Panel'].join('/')].join(' ')} -->\n`,
	});
	const r = gate(dir, 'mirrors');
	assert.equal(r.status, 1, r.out);
	assert.match(r.out, /parses \.ts\/\.tsx\/\.mts\/\.cts\/\.js\/\.jsx\/\.mjs\/\.cjs\/\.svelte only/, r.out);
});

test('a .ts file holding an angle-bracket cast still parses', { skip: SKIP }, () => {
	const dir = host({
		'src/a.ts': 'export const n = <number>(<unknown>1);\n',
		'src/b.ts': `${mirrors('./a.ts#n')}\nexport const n = <number>(<unknown>1);\n`,
	});
	const r = gate(dir, 'mirrors');
	assert.equal(r.status, 0, r.out);
});

test('a .tsx holding JSX parses with no parse diagnostic, and a .jsx too', { skip: SKIP }, () => {
	const jsx = 'export const Hi = () => <b className="x">hi</b>;\n';
	const dir = host({
		'src/a.tsx': jsx,
		'src/b.jsx': `${mirrors('./a.tsx#Hi')}\n${jsx}`,
	});
	const r = gate(dir, 'mirrors');
	assert.equal(r.status, 0, r.out);
	assert.doesNotMatch(r.out, /BROKEN|syntax error/, r.out);
});

test('a .cjs file is read: its @mirrors claim is checked', { skip: SKIP }, () => {
	const dir = host({
		'src/a.cjs': 'exports.f = function f(x) { return x + 1; };\nfunction g(x) { return x + 1; }\n',
		'src/b.cjs': `${mirrors('./a.cjs#g')}\nfunction g(x) { return x + 2; }\n`,
	});
	const r = gate(dir, 'mirrors');
	assert.equal(r.status, 1, r.out);
	assert.match(r.out, /MIRROR BROKEN {2}src\/b\.cjs/, r.out);
	assert.doesNotMatch(r.out, /UNSCANNABLE/, r.out);
});

// The `.js` family is read as JSX, so a React host that keeps JSX in `.js` is not stopped as BROKEN.
const PLAIN_JSX = (n) =>
	`export function Panel${n}(props) {\n\tconst rows = props.items.map((item, index) => <li key={index} className="row">{item}</li>);\n\treturn <section className="panel">{rows.length < 2 ? <em>few</em> : <ul>{rows}</ul>}</section>;\n}\n`;

for (const ext of ['js', 'mjs', 'cjs']) {
	test(`mirrors and test-clones read a .${ext} file holding JSX, with no BROKEN line`, { skip: SKIP }, () => {
		const dir = host({
			[`src/a.${ext}`]: PLAIN_JSX(''),
			[`src/b.${ext}`]: `${mirrors(`./a.${ext}#Panel`)}\n${PLAIN_JSX('')}`,
			[`test/view.test.${ext}`]: PLAIN_JSX('T'),
		});
		for (const name of ['mirrors', 'test-clones']) {
			const r = gate(dir, name);
			assert.equal(r.status, 0, `${name}: ${r.out}`);
			assert.doesNotMatch(r.out, /BROKEN|syntax error/, `${name}: ${r.out}`);
		}
	});
}

test('a .js file of functions, a class and an @mirrors annotation gives the same declarations as before', { skip: SKIP }, () => {
	// Before that the `.js` family was parsed as TS, as `.ts` still is: the same source in `.ts` is the earlier reading.
	// (scriptKindOf cannot be driven both ways without editing ts-decls.mjs.)
	const fn = 'export function add(a, b) { return a < b ? b - a : a + b; }\n';
	const cls = (n) => `export class Box {\n\tconstructor(v) { this.v = v; }\n\tget() { return this.v + ${n}; }\n}\nexport const re = /a+b/g;\n`;
	const files = (ext) => ({
		[`src/a.${ext}`]: fn + cls(1),
		[`src/b.${ext}`]: `${mirrors(`./a.${ext}#add`)}\n${fn}`,
		[`src/c.${ext}`]: `${mirrors(`./a.${ext}#Box`)}\n${cls(1)}`,
		[`src/d.${ext}`]: `${mirrors(`./a.${ext}#Box`)}\n${cls(2)}`,
	});
	const run = (ext) => gate(host(files(ext)), 'mirrors').out.replaceAll(`.${ext}`, '.X');
	const before = run('ts');
	const now = run('js');
	assert.match(now, /MIRROR BROKEN {2}src\/d\.X/, now);
	assert.doesNotMatch(now, /BROKEN {2}src\/(?:b|c)\.X|UNSCANNABLE/, now);
	assert.equal(now, before);
});

test('a .js file holding a generic arrow `<T>(x) => x` is BROKEN, as the cast `<T>x` is', { skip: SKIP }, () => {
	const dir = host({
		'src/a.js': 'export const f = <T>(x) => x;\n',
		'src/b.js': `${mirrors('./a.js#f')}\nexport const f = <T>(x) => x;\n`,
	});
	const r = gate(dir, 'mirrors');
	assert.equal(r.status, 1, r.out);
	assert.match(r.out, /ts-decls is BROKEN on src\/[ab]\.js/, r.out);
});

test('check-temp-dirs lists the same extensions as ts-decls (it cannot import it: that needs oxc-parser)', { skip: SKIP }, () => {
	const dir = host({});
	const decls = spawnSync(
		process.execPath,
		['--input-type=module', '-e', "import('./scripts/lib/ts-decls.mjs').then((m) => console.log(JSON.stringify({ s: m.SCANNED.source, n: m.SCANNED_NAMES })))"],
		{ cwd: dir, encoding: 'utf8' },
	);
	assert.equal(decls.status, 0, decls.stderr);
	const { s, n } = JSON.parse(decls.stdout);
	const mine = n.split('/').filter((e) => e !== '.svelte');
	const src = readFileSync(join(ROOT, 'payload/scripts/check-temp-dirs.mjs'), 'utf8');
	const sentence = src.match(/const SCANNED = '[^']*ending ([^']+)'/)?.[1];
	assert.deepEqual(sentence?.split('/').sort(), [...mine].sort(), 'the SCANNED sentence');
	const re = new RegExp(src.match(/const SCANNED_EXT = \/(.+)\/;/)[1]);
	const decl = new RegExp(s);
	for (const e of mine) assert.equal(re.test(`a${e}`), decl.test(`a${e}`), `SCANNED_EXT on ${e}`);
	assert.equal(re.test('a.svelte'), false);
	assert.equal(re.test('a.json'), false);
});
