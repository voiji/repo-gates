import './lib/home.js';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { OXC_PARSER } from '../lib/plan.js';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLI = join(ROOT, 'bin', 'repo-gates.js');
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' });
const run = (cwd, ...a) => execFileSync(process.execPath, [CLI, ...a], { cwd, encoding: 'utf8' });

function fixture({ pkg = {}, tsconfig = false } = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'rg-fixhost-'));
	writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'fx', version: '1.0.0', scripts: { test: 'echo ok' }, ...pkg }, null, 2));
	writeFileSync(join(dir, 'eslint.config.js'), 'export default [];\n');
	if (tsconfig) writeFileSync(join(dir, 'tsconfig.json'), '{}\n');
	git(dir, 'init', '-q');
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'init');
	return dir;
}
const gatesSh = (dir) => readFileSync(join(dir, 'scripts/gates.sh'), 'utf8');

test('typescript dep without tsconfig derives no type-check, and says why', () => {
	const dir = fixture({ pkg: { devDependencies: { typescript: '^5.0.0' } } });
	const out = run(dir, 'init');
	assert.doesNotMatch(gatesSh(dir), /tsc --noEmit/);
	assert.doesNotMatch(gatesSh(dir), /type-check/);
	assert.match(out, /no type-check gate was derived/);
});

test('tsconfig still derives tsc --noEmit, and a typecheck script still wins', () => {
	const a = fixture({ pkg: { devDependencies: { typescript: '^5.0.0' } }, tsconfig: true });
	const outA = run(a, 'init');
	assert.match(gatesSh(a), /tsc --noEmit/);
	assert.doesNotMatch(outA, /no type-check gate was derived/);
	const b = fixture({
		pkg: { devDependencies: { typescript: '^5.0.0' }, scripts: { test: 'echo ok', typecheck: 'tsc -p .' } },
	});
	const outB = run(b, 'init');
	assert.match(gatesSh(b), /"npm run typecheck"/);
	assert.doesNotMatch(outB, /no type-check gate was derived/);
});

const DRIFT_FILES = ['scripts/test-clone-allowlist.json', 'scripts/type-laundering-allowlist.json', 'scripts/lib/ts-decls.mjs'];

test('without the oxc-parser package, --all copies no file of an absent gate and the note names only installed gates', () => {
	const dir = fixture();
	const out = run(dir, 'init', '--all');
	for (const f of DRIFT_FILES) assert.equal(existsSync(join(dir, f)), false, `${f} must not be copied`);
	assert.match(out, /ratchet gates \(breakpoints\)/);
	assert.doesNotMatch(out, /ratchet gates \(test-clones/);
	assert.doesNotMatch(out, /`mirrors` has no baseline/);
});

test('with the oxc-parser package, --all copies them and the note names all gates', () => {
	const dir = fixture({ pkg: { devDependencies: { typescript: '^5.0.0', 'oxc-parser': OXC_PARSER } } });
	const out = run(dir, 'init', '--all');
	for (const f of DRIFT_FILES) assert.equal(existsSync(join(dir, f)), true, `${f} must be copied`);
	assert.match(out, /ratchet gates \(test-clones, type-laundering, breakpoints\)/);
	assert.match(out, /`mirrors` has no baseline/);
});

test('reference upgrade section says reinstall needs --force', () => {
	const readme = readFileSync(join(ROOT, 'docs', 'REFERENCE.md'), 'utf8');
	const sec = readme.split('## Upgrading an existing `--with-drift` install')[1].split('\n## ')[0];
	assert.match(sec, /needs `--force`/);
});

test('the ratchet note says what an unseeded gate does: skip while it finds nothing, exit 1 on the first finding', () => {
	const dir = fixture({ pkg: { devDependencies: { typescript: '^5.0.0' } } });
	const out = run(dir, 'init', '--all').replace(/\s+/g, ' ');
	assert.match(out, /nothing to hold yet/);
	assert.match(out, /exits 1 on the first finding it counts/);
	assert.doesNotMatch(out, /informational on an empty tree/);
});
