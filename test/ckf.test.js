// A fresh install on a TypeScript host must not leave `tsc` walking the
// vendored anti-slop plugin. The installer adds it to the host tsconfig.json's
// `exclude`, only when that loses nothing (strict JSON, no `extends`).
//
// The real-run test borrows tsc from repo-gates' own node_modules
// (symlinked, read-only) and SKIPS when it is not installed (npm install); a skip is not a pass.
import './lib/home.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { borrow } from './lib/borrow.js';
import { excludePluginInTsconfig } from '../lib/oxlint.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, '..', 'bin', 'repo-gates.js');
const PLUGIN = 'tools/oxlint/anti-slop';
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' });
const run = (cwd, ...a) => execFileSync(process.execPath, [CLI, ...a], { cwd, encoding: 'utf8' });

function fixture(tsconfig, deps = { oxlint: '1.82.0', '@oxlint/plugins': '1.82.0', typescript: '5.9.3' }) {
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-ckf-'));
	writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'fx', version: '1.0.0', type: 'module', scripts: { test: 'echo ok' }, devDependencies: deps }, null, 2));
	writeFileSync(join(dir, '.gitignore'), 'node_modules\n');
	mkdirSync(join(dir, 'src'));
	writeFileSync(join(dir, 'src/ok.ts'), 'export const answer: number = 42;\n');
	if (tsconfig !== null) writeFileSync(join(dir, 'tsconfig.json'), tsconfig);
	git(dir, 'init', '-q');
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'init');
	return dir;
}
const ts = (dir) => readFileSync(join(dir, 'tsconfig.json'), 'utf8');

test('pure: exclude absent -> TypeScript defaults + outDir + plugin, indent and trailing newline kept', () => {
	const r = excludePluginInTsconfig('{\n  "compilerOptions": {\n    "outDir": "build"\n  }\n}\n');
	assert.equal(r.status, 'edit');
	assert.deepEqual(JSON.parse(r.text).exclude, ['node_modules', 'bower_components', 'jspm_packages', 'build', PLUGIN]);
	assert.match(r.text, /^\{\n {2}"compilerOptions": \{\n {4}"outDir"/);
	assert.ok(r.text.endsWith('}\n'));
	const noOut = excludePluginInTsconfig('{"compilerOptions":{}}');
	assert.deepEqual(JSON.parse(noOut.text).exclude, ['node_modules', 'bower_components', 'jspm_packages', PLUGIN]);
	assert.ok(!noOut.text.endsWith('\n'), 'no trailing newline in, none out');
	assert.match(excludePluginInTsconfig('{\n\t"a": 1\n}\n').text, /^\{\n\t"a"/);
});

test('pure: exclude present -> only the plugin dir is appended; covered -> no write', () => {
	assert.deepEqual(JSON.parse(excludePluginInTsconfig('{"exclude":["dist"]}').text).exclude, ['dist', PLUGIN]);
	for (const e of [PLUGIN, `${PLUGIN}/**`, `./${PLUGIN}/`, 'tools', 'tools/oxlint/**']) assert.equal(excludePluginInTsconfig(JSON.stringify({ exclude: [e] })).status, 'present', e);
	assert.equal(excludePluginInTsconfig('{"exclude":["tools/other"]}').status, 'edit');
});

test('pure: comments, trailing commas, extends, a non-array exclude are never rewritten', () => {
	for (const t of ['{\n // c\n "a": 1\n}', '{"a": 1,}', '{"extends":"@tsconfig/base"}', '{"exclude":"x"}', '[]']) assert.equal(excludePluginInTsconfig(t).status, 'unsafe', t);
});

test('install: strict-JSON tsconfig is edited and the edit is reported', () => {
	const dir = fixture('{\n  "compilerOptions": {\n    "strict": true\n  }\n}\n');
	const out = run(dir, 'init');
	assert.deepEqual(JSON.parse(ts(dir)).exclude, ['node_modules', 'bower_components', 'jspm_packages', PLUGIN]);
	assert.match(out, /tsconfig\.json: added `exclude` \+=/);
	assert.doesNotMatch(out, /tsconfig\.json: NOT edited/);
	assert.doesNotMatch(out, /If .*tsc walks it/);
});

test('install: already excluded -> byte-identical file, also with --force', () => {
	const src = '{\n  "exclude": ["tools/oxlint/anti-slop/**"]\n}\n';
	const dir = fixture(src);
	const out = run(dir, 'init');
	assert.equal(ts(dir), src);
	assert.match(out, /^ {4}tsconfig\.json: present \(/m);
	assert.doesNotMatch(out, /tsconfig\.json: added/);
	run(dir, 'init', '--force');
	assert.equal(ts(dir), src);
});

test('install: --dry-run reports the planned edit and writes nothing; --force changes nothing about it', () => {
	const src = '{\n  "compilerOptions": {}\n}\n';
	const dir = fixture(src);
	assert.match(run(dir, 'init', '--dry-run'), /tsconfig\.json: WOULD add `exclude` \+=/);
	assert.equal(ts(dir), src);
	run(dir, 'init', '--force');
	const once = ts(dir);
	assert.notEqual(once, src);
	run(dir, 'init', '--force');
	assert.equal(ts(dir), once, 'a second --force run is a no-op');
});

test('install: commented tsconfig and extends are untouched; the note names the line to add', () => {
	for (const src of ['{\n  // keep me\n  "compilerOptions": {}\n}\n', '{\n  "extends": "@tsconfig/base"\n}\n']) {
		const dir = fixture(src);
		const out = run(dir, 'init');
		assert.equal(ts(dir), src);
		assert.match(out, /tsconfig\.json: NOT edited/);
		assert.match(out, /"tools\/oxlint\/anti-slop"/);
	}
});

test('install: no plugin (no @oxlint/plugins) -> tsconfig untouched; no tsconfig -> none created', () => {
	const src = '{}\n';
	const dir = fixture(src, { oxlint: '1.82.0', typescript: '5.9.3' });
	run(dir, 'init');
	assert.equal(ts(dir), src);
	const none = fixture(null);
	run(none, 'init');
	assert.ok(!existsSync(join(none, 'tsconfig.json')));
});

// ------------------------------------------------------------------ real tsc ---

const { dir: TSC, skip: NO_TSC } = borrow(['typescript/bin/tsc', '@oxlint/plugins/package.json']);

test('real tsc: red before the edit, green after, on a scratch host with the plugin installed', { skip: NO_TSC }, () => {
	const dir = fixture(
		'{\n  "compilerOptions": {\n    "strict": true,\n    "noEmit": true,\n    "module": "esnext",\n    "moduleResolution": "bundler",\n    "target": "es2022",\n    "skipLibCheck": true,\n    "types": []\n  }\n}\n',
	);
	mkdirSync(join(dir, 'node_modules'));
	for (const p of ['typescript', '@oxlint']) {
		mkdirSync(dirname(join(dir, 'node_modules', p)), { recursive: true });
		symlinkSync(join(TSC, p), join(dir, 'node_modules', p));
	}
	const before = ts(dir);
	// Install with the tsconfig edit held back: a commented copy is not rewritten.
	writeFileSync(join(dir, 'tsconfig.json'), `// held\n${before}`);
	run(dir, 'init');
	const tsc = () => spawnSync(process.execPath, [join(dir, 'node_modules/typescript/bin/tsc'), '--noEmit', '-p', '.'], { cwd: dir, encoding: 'utf8' });
	const red = tsc();
	assert.ok(existsSync(join(dir, PLUGIN, 'index.ts')));
	assert.notEqual(red.status, 0, 'type-check is red with the plugin walked');
	assert.match(red.stdout, /TS5097/);
	// A fresh strict-JSON host: the installer's edit makes it green.
	writeFileSync(join(dir, 'tsconfig.json'), before);
	run(dir, 'init', '--force');
	assert.ok(JSON.parse(ts(dir)).exclude.includes(PLUGIN));
	const green = tsc();
	assert.equal(green.status, 0, green.stdout);
});
