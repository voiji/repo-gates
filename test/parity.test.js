// The drift gates moved from the `typescript` compiler API to oxc-parser, and
// their results must not move with them. test/parity/compare.mjs runs the old code
// (test/parity/ts6-oracle.mjs, on the typescript6 alias) beside the new
// (payload/scripts/lib/ts-decls.mjs) and lists every difference in what a gate reads:
// the parse verdict, each declaration's name, start, line, leading-trivia start and
// normalised body, and what check-mirrors does with each `@mirrors`. Run here on the
// hand-written fixtures (rare syntax: decorators, overloads, mapped types, JSX, a
// .svelte script block, line breaks the old printer kept) and on every file of this
// repository a gate would scan. Wider runs (other repositories, node_modules) are a
// command, not a test: `node test/parity/compare.mjs <dir>...`.
// SKIPS when typescript6 or oxc-parser is not installed (a skip is not a pass).
import './lib/home.js';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { borrow } from './lib/borrow.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const { skip } = borrow(['typescript6/package.json', 'oxc-parser/package.json']);
const FIXTURES = join(ROOT, 'test/parity/fixtures');

/** Differences that change what a gate does (the `info:` kinds do not). */
async function differences(dir, files) {
	const { compareText } = await import('./parity/compare.mjs');
	return files.flatMap((rel) => compareText(rel, readFileSync(join(dir, rel), 'utf8'))).filter((d) => !d.kind.startsWith('info'));
}

test('the fixtures read the same, old parser against new', { skip }, async () => {
	const files = readdirSync(FIXTURES);
	assert.ok(files.length >= 8, files.join(', '));
	assert.deepEqual(await differences(FIXTURES, files), []);
});

test('every file of this repository a gate would scan reads the same, old parser against new', { skip }, async () => {
	const { SCANNED } = await import('../payload/scripts/lib/ts-decls.mjs');
	const files = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' })
		.split('\n')
		.filter((f) => SCANNED.test(f) && !f.startsWith('test/parity/fixtures/'));
	assert.ok(files.length > 50, `${files.length} files`);
	assert.deepEqual(await differences(ROOT, files), []);
});

test('the harness is aimed: a changed body and a flipped parse verdict are reported', { skip }, async () => {
	const { compareText } = await import('./parity/compare.mjs');
	const kinds = (rel, text, opts) => compareText(rel, text, opts).map((d) => d.kind);
	const text = 'export function f(a) { return a + 1; }\n';
	assert.deepEqual(kinds('a.ts', text), []);
	// One character more in a new body is a reported difference.
	assert.deepEqual(kinds('a.ts', text, { tamper: (b) => `${b} ` }), ['body']);
	// The two parsers disagree on this one: TypeScript leaves mixing `??` and `||`
	// to the type checker, oxc refuses it while parsing.
	assert.deepEqual(kinds('a.ts', 'let x = a ?? b || c;\n'), ['verdict']);
});

test('a template literal prints its expressions as the old printer did: `${x+1}` reads `${x + 1}`', { skip }, async () => {
	const { bodyText, declarationsOf, parseText } = await import('../payload/scripts/lib/ts-decls.mjs');
	const text = 'export function spaced(x: number) { return `a${x+1}b${ g(x,2) }c`; }\n';
	const sf = parseText('t.ts', text);
	const [{ node }] = declarationsOf(sf);
	assert.match(bodyText(node, sf), /`a\$\{x \+ 1\}b\$\{g\(x, 2\)\}c`/);
	const { compareText } = await import('./parity/compare.mjs');
	assert.deepEqual(compareText('t.ts', text), []);
});
