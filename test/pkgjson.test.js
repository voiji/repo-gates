// Adding the `gates` script changes only what it must in the host's package.json:
// indentation, line endings, key order and the trailing newline stay as the host wrote them.
import './lib/home.js';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'repo-gates.js');
const CMD = 'bash scripts/gates.sh';

function scratch(pkg) {
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-pkgjson-'));
	writeFileSync(join(dir, 'package.json'), pkg);
	writeFileSync(join(dir, 'bun.lock'), '');
	writeFileSync(join(dir, 'eslint.config.js'), 'export default [];\n');
	execFileSync('git', ['init', '-q'], { cwd: dir });
	return dir;
}
const init = (dir, ...args) => execFileSync(process.execPath, [CLI, 'init', ...args], { cwd: dir, encoding: 'utf8' });
const after = (dir) => readFileSync(join(dir, 'package.json'), 'utf8');
const run = (pkg, ...args) => {
	const dir = scratch(pkg);
	const out = init(dir, ...args);
	return { out, text: after(dir) };
};
const obj = { name: 'fx', scripts: { test: 'echo ok', build: 'tsc' }, devDependencies: { x: '1' } };
const indented = (unit) => `${JSON.stringify(obj, null, unit)}\n`;

for (const [name, unit] of [
	['two-space', 2],
	['four-space', 4],
	['tab', '\t'],
]) {
	test(`a ${name} package.json gets one line and one comma, byte for byte`, () => {
		const before = indented(unit);
		const u = unit === '\t' ? '\t' : ' '.repeat(unit);
		const want = before.replace(`"build": "tsc"\n`, `"build": "tsc",\n${u}${u}"gates": "${CMD}"\n`);
		assert.notEqual(want, before);
		const { text } = run(before);
		assert.equal(text, want);
		assert.equal(JSON.parse(text).scripts.gates, CMD);
	});
}

test('a package.json with no trailing newline keeps none', () => {
	const before = JSON.stringify(obj, null, 2);
	const { text } = run(before);
	assert.ok(!text.endsWith('\n'));
	assert.equal(text, before.replace('"tsc"', `"tsc",\n    "gates": "${CMD}"`));
});

test('a CRLF package.json stays CRLF on every line', () => {
	const before = indented(2).replaceAll('\n', '\r\n');
	const { text } = run(before);
	assert.equal(text, before.replace('"tsc"', `"tsc",\r\n    "gates": "${CMD}"`));
	assert.ok(!/[^\r]\n/.test(text));
});

test("no `scripts` key: the block is added after the last key, in the file's indentation", () => {
	const before = `${JSON.stringify({ name: 'fx', version: '1.0.0' }, null, 4)}\n`;
	const { text } = run(before);
	assert.equal(text, before.replace('"1.0.0"', `"1.0.0",\n    "scripts": {\n        "gates": "${CMD}"\n    }`));
});

test('an empty `scripts` block gets the entry and keeps its place', () => {
	const before = '{\n  "name": "fx",\n  "scripts": {},\n  "license": "MIT"\n}\n';
	const { text } = run(before);
	assert.equal(text, `{\n  "name": "fx",\n  "scripts": {\n    "gates": "${CMD}"\n  },\n  "license": "MIT"\n}\n`);
});

test("a different existing `gates` script is the host's: a note, and --force leaves it too", () => {
	const before = `${JSON.stringify({ name: 'fx', scripts: { gates: 'mine', test: 'x' } }, null, 2)}\n`;
	for (const args of [[], ['--force']]) {
		const r = run(before, ...args);
		assert.equal(r.text, before, args.join(' '));
		assert.match(r.out, /^ {4}package\.json: NOT edited \(.*different "gates" script.*\)\. Add: `scripts\.gates` = "bash scripts\/gates\.sh"$/m, args.join(' '));
	}
});

test('the same `gates` script is not rewritten, even with --force', () => {
	const before = `{\n\t"scripts": { "gates": "${CMD}" }\n}\n`;
	assert.equal(run(before, '--force').text, before);
});

test('a one-line `scripts` block cannot take the line in place: a note, and the file keeps every byte', () => {
	const before = '{\n  "name": "fx",\n  "scripts": { "test": "x" }\n}';
	const { text, out } = run(before);
	assert.equal(text, before);
	assert.match(out, /^ {4}package\.json: NOT edited \(its `scripts` block is not one entry per line\)\. Add: `scripts\.gates` = "bash scripts\/gates\.sh"$/m);
});

test('--dry-run writes nothing and prints the line the real run prints, with WOULD add for added', () => {
	const before = indented(2);
	const dir = scratch(before);
	const dry = init(dir, '--dry-run');
	assert.equal(after(dir), before);
	const real = init(scratch(before));
	const line = (s) => /^.*package\.json: (?:added|WOULD add) .*$/m.exec(s)?.[0];
	assert.ok(line(dry));
	assert.equal(line(dry), line(real).replace(': added ', ': WOULD add '));
});

// Measured: pnpm 10.33 and 12.27 refuse `add --exact` and take `--save-exact`; npm takes `--save-exact`; bun,
// yarn 1 and yarn berry take `--exact`. The oxc-parser pin sends every drift host through this command.
test('addCommand pins an exact version with the flag each package manager accepts', async () => {
	const { addCommand } = await import('../lib/pkg-json.js');
	const { PMS } = await import('../lib/plan.js');
	const want = {
		bun: 'bun add -D --exact oxc-parser@1.2.3',
		pnpm: 'pnpm add -D --save-exact oxc-parser@1.2.3',
		yarn: 'yarn add -D --exact oxc-parser@1.2.3',
		npm: 'npm i -D --save-exact oxc-parser@1.2.3',
	};
	assert.deepEqual(PMS.map((p) => p.name).sort(), Object.keys(want).sort());
	for (const pm of PMS) {
		assert.equal(addCommand(pm, ['oxc-parser@1.2.3'], { exact: true }), want[pm.name], pm.name);
		assert.equal(addCommand(pm, ['a', 'b']), pm.name === 'npm' ? 'npm i -D a b' : `${pm.name} add -D a b`, pm.name);
	}
});
