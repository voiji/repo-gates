// e2e-integrity.sh, by inversion in a scratch repo. `npx playwright` is a stub
// on PATH that prints a canned listing (E2E_STUB_OUT), so no browser is needed.
import './lib/home.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASH = existsSync('/bin/bash') ? '/bin/bash' : 'bash';

function scratch(config, specs) {
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-e2efix-'));
	execFileSync('git', ['init', '-q'], { cwd: dir });
	mkdirSync(join(dir, 'tests/e2e'), { recursive: true });
	mkdirSync(join(dir, 'bin'));
	for (const s of specs) writeFileSync(join(dir, 'tests/e2e', s), '');
	writeFileSync(join(dir, 'playwright.config.ts'), config);
	writeFileSync(join(dir, 'bin/npx'), '#!/bin/sh\nprintf "%s\\n" "$E2E_STUB_OUT"\n');
	chmodSync(join(dir, 'bin/npx'), 0o755);
	mkdirSync(join(dir, 'scripts'));
	copyFileSync(join(ROOT, 'payload/scripts/e2e-integrity.sh'), join(dir, 'scripts/e2e-integrity.sh'));
	return dir;
}
const run = (dir, listing) => {
	const r = spawnSync(BASH, ['scripts/e2e-integrity.sh'], {
		cwd: dir,
		encoding: 'utf8',
		env: { ...process.env, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, E2E_STUB_OUT: listing },
	});
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
};
const listing = (...names) => names.map((n) => `  [chromium] › ${n}:3:5 › title`).join('\n');

test('testIgnore only inside comments is not a key: no false BROKEN', () => {
	const cfg = [
		'// testIgnore: see the sibling config',
		'/* testIgnore:',
		'   moved to the nightly config */',
		'export default { testDir: "tests/e2e", url: "http://localhost" };',
		'',
	].join('\n');
	const dir = scratch(cfg, ['a.spec.ts']);
	const r = run(dir, listing('a.spec.ts'));
	assert.equal(r.status, 0, r.out);
	assert.match(r.out, /e2e discovery OK: 1 spec files/);
});

test('a real testIgnore still parses, next to a commented one; unparseable real key is still BROKEN', () => {
	const ok = scratch("// testIgnore: ['z.spec.ts']\nexport default { testIgnore: ['b.spec.ts'] };\n", ['a.spec.ts', 'b.spec.ts']);
	const r = run(ok, listing('a.spec.ts'));
	assert.equal(r.status, 0, r.out);
	const bad = scratch('export default { testIgnore: someFn() };\n', ['a.spec.ts']);
	const b = run(bad, listing('a.spec.ts'));
	assert.equal(b.status, 1);
	assert.match(b.out, /e2e-integrity is BROKEN/);
});

test('a stack-trace line naming a spec does not make a missing spec look discovered', () => {
	const dir = scratch('export default {};\n', ['a.spec.ts', 'b.spec.ts']);
	const trace = `Error: describe is not defined\n    at /r/tests/e2e/b.spec.ts:1:1\n${listing('a.spec.ts')}`;
	const r = run(dir, trace);
	assert.equal(r.status, 1, r.out);
	assert.match(r.out, /these spec files exist but Playwright does not list them:\n {2}b\.spec\.ts/);
	const green = run(dir, listing('a.spec.ts', 'b.spec.ts'));
	assert.equal(green.status, 0, green.out);
});

test('a `/*` inside a quoted glob is not a comment opener (testIgnore: **/*.slow.spec.ts)', () => {
	const cfg = "export default { testIgnore: ['**/*.slow.spec.ts', '**/offline.spec.ts'] };\n";
	const dir = scratch(cfg, ['a.spec.ts', 'offline.spec.ts']);
	const r = run(dir, listing('a.spec.ts'));
	assert.equal(r.status, 0, r.out);
	assert.match(r.out, /e2e discovery OK: /);
	const dq = scratch('export default { testIgnore: ["**/offline.spec.ts"] };\n', ['a.spec.ts', 'offline.spec.ts']);
	assert.equal(run(dq, listing('a.spec.ts')).status, 0);
});

test('a block comment next to a quoted glob is still stripped, and the glob kept', () => {
	const cfg = "/* testIgnore: ['gone.spec.ts'] */\nexport default { testIgnore: ['**/b.spec.ts'] /* tail */ };\n";
	const dir = scratch(cfg, ['a.spec.ts', 'b.spec.ts']);
	const r = run(dir, listing('a.spec.ts'));
	assert.equal(r.status, 0, r.out);
});

test('a testIgnore value the formatter moved to its own indented line still parses', () => {
	const cfg = 'export default {\n\ttestIgnore:\n\t\t"**/a-very-long-glob-that-forces-the-formatter-to-break-after-the-colon.slow.spec.ts",\n};\n';
	const dir = scratch(cfg, ['a.spec.ts', 'a-very-long-glob-that-forces-the-formatter-to-break-after-the-colon.slow.spec.ts']);
	const r = run(dir, listing('a.spec.ts'));
	assert.equal(r.status, 0, r.out);
	assert.match(r.out, /e2e discovery OK: /);
});
