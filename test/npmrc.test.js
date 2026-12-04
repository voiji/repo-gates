// An install in this repository writes nothing: lefthook's postinstall runs
// `lefthook install -f` into core.hooksPath, which a tool such as bd can own, so the tracked
// .npmrc turns install scripts off. These pin that, and that nothing the tests
// borrow needed a script.
import './lib/home.js';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const MODULES = join(ROOT, 'node_modules');
const SCRIPTS = ['preinstall', 'install', 'postinstall'];

test('install: the .npmrc turns lifecycle scripts off', () => {
	// A file in the working tree alone would keep this green while a fresh clone has none.
	execFileSync('git', ['ls-files', '--error-unmatch', '.npmrc'], { cwd: ROOT, stdio: 'pipe' });
	const rc = readFileSync(join(ROOT, '.npmrc'), 'utf8');
	assert.match(rc, /^ignore-scripts\s*=\s*true\s*$/m);
});

test('install: only lefthook declares an install script, and its binary runs without it', { skip: !existsSync(MODULES) && 'no node_modules (run npm install)' }, () => {
	const withScripts = [];
	for (const d of readdirSync(MODULES, { withFileTypes: true })) {
		if (d.name.startsWith('.')) continue;
		const names = d.name.startsWith('@') ? readdirSync(join(MODULES, d.name)).map((n) => `${d.name}/${n}`) : [d.name];
		for (const n of names) {
			const file = join(MODULES, n, 'package.json');
			if (!existsSync(file)) continue;
			const scripts = JSON.parse(readFileSync(file, 'utf8')).scripts || {};
			if (SCRIPTS.some((s) => scripts[s])) withScripts.push(n);
		}
	}
	assert.deepEqual(withScripts, ['lefthook']);
	const out = execFileSync(process.execPath, [join(MODULES, 'lefthook', 'bin', 'index.js'), 'version'], { encoding: 'utf8' });
	assert.match(out, /^\d+\.\d+\.\d+/);
});
