// The payload's TypeScript files land in a host's tests/ directory, and the
// host's own tsconfig type-checks them. A strict host (a real host: strict,
// noUncheckedIndexedAccess, exactOptionalPropertyTypes) found 12 errors in
// drift-referents.test.ts and e2e/lease-check.ts. This test type-checks every
// payload file under tests/ with those options, using repo-gates' own tsc and
// type packages. The vendored anti-slop plugin is left out: the installer
// excludes it from the host's tsconfig.
import './lib/home.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { borrow } from './lib/borrow.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const { dir: MODULES, skip } = borrow(['typescript/bin/tsc', '@types/node/package.json', 'vitest/package.json', '@playwright/test/package.json']);

const STRICT = {
	target: 'ES2022',
	module: 'ESNext',
	moduleResolution: 'bundler',
	lib: ['ES2022', 'DOM'],
	strict: true,
	noUncheckedIndexedAccess: true,
	exactOptionalPropertyTypes: true,
	noEmit: true,
	skipLibCheck: true,
	isolatedModules: true,
	esModuleInterop: true,
	resolveJsonModule: true,
};

test('payload tests/*.ts type-check under strict + noUncheckedIndexedAccess + exactOptionalPropertyTypes', { skip }, () => {
	const files = execFileSync('git', ['ls-files', 'payload/tests/*.ts', 'payload/tests/**/*.ts'], { cwd: ROOT, encoding: 'utf8' })
		.split('\n')
		.filter(Boolean);
	assert.ok(files.length >= 4, `payload tests/ TypeScript files found: ${files.join(', ')}`);
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-strict-'));
	writeFileSync(
		join(dir, 'tsconfig.json'),
		JSON.stringify({
			compilerOptions: { ...STRICT, typeRoots: [join(MODULES, '@types')], types: ['node'] },
			files: [...new Set(files)].map((f) => join(ROOT, f)),
		}),
	);
	const r = spawnSync(process.execPath, [join(MODULES, 'typescript/bin/tsc'), '-p', join(dir, 'tsconfig.json')], {
		encoding: 'utf8',
		env: { ...process.env },
	});
	assert.equal(r.status, 0, `tsc found errors:\n${r.stdout}${r.stderr}`);
});
