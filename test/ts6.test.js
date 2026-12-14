// TypeScript 6 loads no `@types` package by default (`types` defaults to `[]`), so `@types/node` in
// node_modules is not enough: the installed tests/**/*.ts import `node:fs` and the type-check gate is red. The
// plan must ask whether THIS TypeScript loads the package, and name the tsconfig edit when it does not. The same lane
// closes five smaller gaps found by the real-host trial on a real host (picked mode re-plans, the vitest row names what it
// brings, a package can leave dedupe-check red, an empty tsconfig note, a hard-coded branch name).
//
// Measured 2026-12-04 with a borrowed tsc, `strict`, `@types/node` installed and not declared, an installed test that
// imports node:fs and node:os (TS2591 is "Cannot find name 'node:fs'"):
//   TypeScript 5.9.3, no `types`                      0 errors   (every @types package loads)
//   TypeScript 6.0.3, no `types`                      TS2591 on both imports
//   TypeScript 6.0.3, "types": ["node"]               0 errors
//   TypeScript 6.0.3, "types": ["vitest/globals"]     TS2591 (a host list without node loads no node types)
//   TypeScript 6.0.3, types in an `extends` base      read through: ["node"] 0 errors, ["vitest/globals"] TS2591
//   TypeScript 6.0.3, "types": ["*"]                  0 errors   (the 5.9 enumeration back; TypeScript 5 says TS2688)
//   TypeScript 6.0.3 with @types/bun alone            "node", "bun" and "bun-types" each load node:fs
//   a `/// <reference types="node" />` line at the top of the test file: 0 errors under 6.0.3 (not shipped: payload/)
// The docs say the same: https://www.typescriptlang.org/docs/handbook/release-notes/typescript-6-0.html
// ("`types` now defaults to `[]`"; `"types": ["node"]` is the fix and `"types": ["*"]` restores the old behaviour).
import './lib/home.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { borrow } from './lib/borrow.js';
import { excludePluginInTsconfig } from '../lib/oxlint.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLI = join(ROOT, 'bin', 'repo-gates.js');
const SKILL = readFileSync(join(ROOT, 'skills/setup-gates/SKILL.md'), 'utf8');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const step = (n) => new RegExp(`## Step ${n}[\\s\\S]*?(?=\\n## )`).exec(SKILL)[0];

/**
 * A one-commit TypeScript host. `typescript` is the declared range; `nodeTypes` false leaves @types/node out of the
 * dependencies; `files` is path -> text (a node_modules file included).
 */
function host({ typescript = '^5.9.3', nodeTypes = true, vitest = true, devDependencies = {}, tsconfig = '{}\n', files = {}, lock = 'bun.lock' } = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-ts6-'));
	const pkg = {
		name: 'fx',
		version: '1.0.0',
		scripts: { test: 'echo ok' },
		devDependencies: { typescript, ...(vitest ? { vitest: '5.0.0' } : {}), ...(nodeTypes ? { '@types/node': '^22.0.0' } : {}), ...devDependencies },
	};
	writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg, null, 2));
	writeFileSync(join(dir, '.gitignore'), 'node_modules\n');
	if (lock) writeFileSync(join(dir, lock), '');
	if (tsconfig !== null) writeFileSync(join(dir, 'tsconfig.json'), tsconfig);
	for (const [path, text] of Object.entries(files)) {
		mkdirSync(dirname(join(dir, path)), { recursive: true });
		writeFileSync(join(dir, path), text);
	}
	git(dir, 'init', '-q', '-b', 'main');
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-q', '-m', 'before the install');
	return dir;
}

const run = (dir, args) => spawnSync(process.execPath, [CLI, 'init', ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env } });

function plan(dir, args = []) {
	const r = run(dir, ['--plan-json', ...args]);
	let json;
	assert.doesNotThrow(() => {
		json = JSON.parse(r.stdout);
	}, `stdout is one JSON object:\n${r.stdout}\n${r.stderr}`);
	return json;
}

const tsRows = (json) => json.hostFiles.filter((h) => h.file === 'tsconfig.json');
const tsRow = (dir, args) => tsRows(plan(dir, args)).find((r) => /types/.test(r.entry ?? ''));
const compilerOptions = (extra = {}) => ({ strict: true, target: 'ES2022', module: 'ESNext', moduleResolution: 'bundler', noEmit: true, skipLibCheck: true, ...extra });
const tsconfigOf = (extra, rest = {}) => `${JSON.stringify({ compilerOptions: compilerOptions(extra), ...rest }, null, 2)}\n`;
const NODE_ENTRY = '`compilerOptions.types` += "node"';

// --------------------------------------------------------------- fix 1: the plan ---

test('TypeScript 5 with no `types`: @types/node loads by itself, so there is no tsconfig row', () => {
	const dir = host({ typescript: '5.9.3', tsconfig: tsconfigOf() });
	const json = plan(dir);
	assert.equal(tsRow(dir), undefined, JSON.stringify(tsRows(json)));
	assert.equal(json.detected.nodeTypesLoaded, true);
	assert.equal(
		json.missingPackages.find((m) => m.part === 'node-types'),
		undefined,
	);
});

test('TypeScript 6 with no `types`: the plan names the tsconfig edit, and the install writes it', () => {
	const dir = host({ typescript: '6.0.3', tsconfig: tsconfigOf() });
	const json = plan(dir);
	const row = tsRow(dir);
	assert.equal(row.status, 'edit', JSON.stringify(row));
	assert.equal(row.entry, NODE_ENTRY);
	assert.match(row.line, /^tsconfig\.json: WOULD add `compilerOptions\.types` \+= "node"$/);
	assert.equal(json.detected.nodeTypes, '@types/node');
	assert.equal(json.detected.nodeTypesLoaded, false, 'the package is there and TypeScript 6 does not load it');
	const before = readFileSync(join(dir, 'tsconfig.json'), 'utf8');
	assert.equal(run(dir, ['--dry-run']).status, 0);
	assert.equal(readFileSync(join(dir, 'tsconfig.json'), 'utf8'), before, 'a dry run writes nothing');
	const out = run(dir, []);
	assert.equal(out.status, 0, out.stderr);
	assert.match(out.stdout, /tsconfig\.json: added `compilerOptions\.types` \+= "node"/);
	assert.deepEqual(JSON.parse(readFileSync(join(dir, 'tsconfig.json'), 'utf8')).compilerOptions.types, ['node']);
	assert.equal(tsRow(dir), undefined, 'after the edit the fact holds and the row is gone');
});

test('TypeScript 6 with "types": ["node"] or ["*"]: nothing to add', () => {
	for (const types of [['node'], ['*'], ['vitest/globals', 'node'], ['bun']]) {
		const dir = host({ typescript: '~6.0.0', tsconfig: tsconfigOf({ types }) });
		assert.equal(tsRow(dir), undefined, JSON.stringify(types));
		assert.equal(plan(dir).detected.nodeTypesLoaded, true, JSON.stringify(types));
	}
});

test('a host `types` list without node gets the edit that appends to it, on any TypeScript', () => {
	for (const typescript of ['6.0.3', '5.9.3']) {
		const dir = host({ typescript, tsconfig: tsconfigOf({ types: ['vitest/globals'] }) });
		const row = tsRow(dir);
		assert.equal(row.status, 'edit', typescript);
		assert.equal(row.entry, NODE_ENTRY);
		const out = run(dir, []);
		assert.equal(out.status, 0, out.stderr);
		assert.deepEqual(JSON.parse(readFileSync(join(dir, 'tsconfig.json'), 'utf8')).compilerOptions.types, ['vitest/globals', 'node'], typescript);
	}
	// TypeScript 5 reads "*" as a package name (TS2688), so there it loads nothing.
	assert.equal(tsRow(host({ typescript: '5.9.3', tsconfig: tsconfigOf({ types: ['*'] }) }))?.status, 'edit');
});

test('an `extends` base with `types` is read: with node nothing is added, without node the row is a note that gives the whole list', () => {
	const withNode = host({ typescript: '6.0.3', tsconfig: '{ "extends": "./base.json" }\n', files: { 'base.json': tsconfigOf({ types: ['node'] }) } });
	assert.equal(tsRow(withNode), undefined);
	assert.equal(plan(withNode).detected.nodeTypesLoaded, true);

	const without = host({ typescript: '6.0.3', tsconfig: '{ "extends": "./base" }\n', files: { 'base.json': tsconfigOf({ types: ['vitest/globals'] }) } });
	const row = tsRow(without);
	assert.equal(row.status, 'note');
	assert.match(row.reason, /extends/);
	// A `types` of its own REPLACES the inherited one, so the entry is the whole list, not `+= "node"`.
	assert.match(row.entry, /\["vitest\/globals", "node"\]/);
	assert.match(row.entry, /base\.json/);
	assert.match(row.line, /^tsconfig\.json: NOT edited \(.*extends.*\)\. Add: /);
	const before = readFileSync(join(without, 'tsconfig.json'), 'utf8');
	run(without, []);
	assert.equal(readFileSync(join(without, 'tsconfig.json'), 'utf8'), before, 'a note writes nothing');

	// No `types` anywhere through an extends, on TypeScript 6: a note with `+= "node"`.
	const none = host({ typescript: '6.0.3', tsconfig: '{ "extends": "./base.json" }\n', files: { 'base.json': tsconfigOf() } });
	assert.equal(tsRow(none).status, 'note');
	assert.equal(tsRow(none).entry, NODE_ENTRY);
	// And on TypeScript 5 the same tree is fine: nothing loads node types away.
	const five = host({ typescript: '5.9.3', tsconfig: '{ "extends": "./base.json" }\n', files: { 'base.json': tsconfigOf() } });
	assert.equal(tsRow(five), undefined);
});

test('`extends` is followed to a relative path, a chain of them, an array (the last wins) and a tsconfig*.json of a package', () => {
	const chain = host({ typescript: '6.0.3', tsconfig: '{ "extends": "./a/mid.json" }\n', files: { 'a/mid.json': '{ "extends": "../base.json" }\n', 'base.json': tsconfigOf({ types: ['node'] }) } });
	assert.equal(tsRow(chain), undefined, 'two levels');

	const array = host({
		typescript: '6.0.3',
		tsconfig: '{ "extends": ["./one.json", "./two.json"] }\n',
		files: { 'one.json': tsconfigOf({ types: ['node'] }), 'two.json': tsconfigOf({ types: ['vitest/globals'] }) },
	});
	assert.equal(tsRow(array).status, 'note', 'two.json replaces one.json');
	const arrayOk = host({
		typescript: '6.0.3',
		tsconfig: '{ "extends": ["./one.json", "./two.json"] }\n',
		files: { 'one.json': tsconfigOf({ types: ['vitest/globals'] }), 'two.json': tsconfigOf({ types: ['node'] }) },
	});
	assert.equal(tsRow(arrayOk), undefined);

	for (const [spec, file] of [
		['expo/tsconfig.base', 'node_modules/expo/tsconfig.base.json'],
		['@tsconfig/node22/tsconfig.json', 'node_modules/@tsconfig/node22/tsconfig.json'],
		['@tsconfig/strictest', 'node_modules/@tsconfig/strictest/tsconfig.json'],
	]) {
		const pkg = host({ typescript: '6.0.3', tsconfig: `{ "extends": ${JSON.stringify(spec)} }\n`, files: { [file]: tsconfigOf({ types: ['node'] }) } });
		assert.equal(tsRow(pkg), undefined, spec);
		assert.equal(plan(pkg).detected.nodeTypesLoaded, true, spec);
	}
});

test('an `extends` that cannot be read gives a note that says so, and does not guess', () => {
	for (const [why, tsconfig, files, text] of [
		['a relative file that is not there', '{ "extends": "./missing.json" }\n', {}, /missing\.json/],
		['a package that is not installed', '{ "extends": "expo/tsconfig.base" }\n', {}, /expo\/tsconfig\.base/],
		['a base that is not JSON', '{ "extends": "./base.json" }\n', { 'base.json': '{ not json' }, /base\.json/],
		['a target that is not a tsconfig*.json', '{ "extends": "@x/y/other.json" }\n', { 'node_modules/@x/y/other.json': '{}' }, /tsconfig\*\.json/],
		['a cycle', '{ "extends": "./a.json" }\n', { 'a.json': '{ "extends": "./tsconfig.json" }\n' }, /cycle|more than/],
	]) {
		for (const typescript of ['6.0.3', '5.9.3']) {
			const dir = host({ typescript, tsconfig, files });
			const json = plan(dir);
			const row = tsRow(dir);
			assert.ok(row, `${why} (${typescript}): no row`);
			assert.equal(row.status, 'note', why);
			assert.match(row.reason, /cannot be read/, why);
			assert.match(row.reason, text, why);
			assert.equal(json.detected.nodeTypesLoaded, false, `${why}: not known, so not claimed`);
		}
	}
	// Where the file's own `types` answers, an unreadable base does not matter: the base is never needed.
	const own = host({ typescript: '6.0.3', tsconfig: '{ "extends": "./missing.json", "compilerOptions": { "types": ["node"] } }\n' });
	assert.equal(tsRow(own), undefined);
});

test('a tsconfig that is JSONC or has a `types` that is not an array: read where it can be, a note where it cannot', () => {
	const jsoncNode = host({ typescript: '6.0.3', tsconfig: '{\n\t// the types\n\t"compilerOptions": { "types": ["node"], },\n}\n' });
	assert.equal(tsRow(jsoncNode), undefined, 'comments and trailing commas are read');
	const jsoncNone = host({ typescript: '6.0.3', tsconfig: '{\n\t// no types\n\t"compilerOptions": { "strict": true },\n}\n' });
	const row = tsRow(jsoncNone);
	assert.equal(row.status, 'note');
	assert.match(row.reason, /not strict JSON/);
	assert.equal(row.entry, NODE_ENTRY);
	const broken = host({ typescript: '6.0.3', tsconfig: '{ "compilerOptions": { "types": "node" } }\n' });
	assert.equal(tsRow(broken).status, 'note');
	assert.match(tsRow(broken).reason, /not an array/);
});

test('no tsconfig.json: no row; the package absent: the missing-package row stays and the same tsconfig row follows its install', () => {
	assert.equal(tsRows(plan(host({ typescript: '6.0.3', tsconfig: null }))).length, 0);

	const dir = host({ typescript: '6.0.3', nodeTypes: false, tsconfig: tsconfigOf() });
	const json = plan(dir);
	assert.deepEqual(json.missingPackages.find((m) => m.part === 'node-types')?.packages, ['@types/node']);
	assert.equal(json.detected.nodeTypes, null);
	assert.equal(json.detected.nodeTypesLoaded, false);
	// No row while the package is absent: `"types": ["node"]` with no package behind it is TS2688 (measured), which would turn a host
	// whose tsconfig does not even include tests/ from green to red. The row is for a package that is there and not loaded.
	assert.equal(tsRow(dir), undefined, JSON.stringify(tsRows(json)));
	const before = readFileSync(join(dir, 'tsconfig.json'), 'utf8');
	assert.equal(run(dir, []).status, 0);
	assert.equal(readFileSync(join(dir, 'tsconfig.json'), 'utf8'), before, 'the install does not write a types entry for a package that is not there');
	// After the install of the package (the skill takes a fresh plan then) the same row applies.
	const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
	pkg.devDependencies['@types/node'] = '^22.0.0';
	writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg));
	assert.equal(tsRow(dir).entry, NODE_ENTRY);
	assert.equal(
		plan(dir).missingPackages.find((m) => m.part === 'node-types'),
		undefined,
	);

	// The list already names node: only the package is missing.
	const named = host({ typescript: '6.0.3', nodeTypes: false, tsconfig: tsconfigOf({ types: ['node'] }) });
	assert.ok(plan(named).missingPackages.find((m) => m.part === 'node-types'));
	assert.equal(tsRow(named), undefined);
	// The list names node, but no package is there to load: not loaded (audit finding 2, lib/plan.js `loaded`).
	assert.equal(plan(named).detected.nodeTypesLoaded, false, 'a types list cannot load a package that is absent');

	// Package absent and an `extends` that cannot be read: no tsconfig row either (audit finding 2, lib/hostedit.js),
	// because `"types": ["node"]` before the package exists is TS2688.
	const unreadable = host({ typescript: '6.0.3', nodeTypes: false, tsconfig: '{ "extends": "./missing.json" }\n' });
	assert.ok(plan(unreadable).missingPackages.find((m) => m.part === 'node-types'));
	assert.equal(tsRow(unreadable), undefined, JSON.stringify(tsRows(plan(unreadable))));

	// TypeScript 5, package absent: just the package, as before.
	const five = host({ typescript: '5.9.3', nodeTypes: false, tsconfig: tsconfigOf() });
	assert.ok(plan(five).missingPackages.find((m) => m.part === 'node-types'));
	assert.equal(tsRow(five), undefined);
});

test('the installed TypeScript decides the major, ahead of the declared range', () => {
	const files = { 'node_modules/typescript/package.json': '{"name":"typescript","version":"6.0.3"}', 'node_modules/@types/node/package.json': '{"name":"@types/node","version":"22.0.0"}' };
	assert.equal(tsRow(host({ typescript: '^5.9.3', tsconfig: tsconfigOf(), files }))?.status, 'edit', 'declared ^5, installed 6');
	const five = { ...files, 'node_modules/typescript/package.json': '{"name":"typescript","version":"5.9.3"}' };
	assert.equal(tsRow(host({ typescript: '^6.0.0', tsconfig: tsconfigOf(), files: five })), undefined, 'declared ^6, installed 5');
	// A range with no upper bound installs the newest TypeScript.
	assert.equal(tsRow(host({ typescript: 'latest', tsconfig: tsconfigOf() }))?.status, 'edit');
});

// ------------------------------------------- fix 1, measured: a real tsc of each major ---

const REAL = borrow(['typescript/bin/tsc', 'typescript6/bin/tsc', 'typescript6/package.json', '@types/node/package.json', 'vitest/globals.d.ts']);

const CASES = [
	['no types', { tsconfig: tsconfigOf() }],
	['types node', { tsconfig: tsconfigOf({ types: ['node'] }) }],
	['types vitest/globals', { tsconfig: tsconfigOf({ types: ['vitest/globals'] }) }],
	['types *', { tsconfig: tsconfigOf({ types: ['*'] }) }],
	['base types node', { tsconfig: '{ "extends": "./base.json", "include": ["probe/**/*.ts"] }\n', files: { 'base.json': tsconfigOf({ types: ['node'] }) } }],
	['base types vitest/globals', { tsconfig: '{ "extends": "./base.json", "include": ["probe/**/*.ts"] }\n', files: { 'base.json': tsconfigOf({ types: ['vitest/globals'] }) } }],
];

for (const [major, tsDir] of [
	[5, 'typescript'],
	[6, 'typescript6'],
]) {
	test(`measured with a real tsc ${major}: the fact "the installed tests see node types" is what tsc reports, and the planned edit makes it true`, { skip: REAL.skip }, () => {
		const version = JSON.parse(readFileSync(join(REAL.dir, tsDir, 'package.json'), 'utf8')).version;
		assert.equal(Number.parseInt(version, 10), major, `${tsDir} is TypeScript ${version}`);
		for (const [name, { tsconfig, files = {} }] of CASES) {
			const withInclude = tsconfig.includes('"include"') ? tsconfig : tsconfig.replace(/\n}\n$/, ',\n  "include": ["probe/**/*.ts"]\n}\n');
			const dir = host({
				typescript: `^${major}.0.0`,
				tsconfig: withInclude,
				files: { ...files, 'probe/a.ts': 'import { mkdtempSync } from "node:fs";\nimport { tmpdir } from "node:os";\nexport const x: string = mkdtempSync(tmpdir());\n' },
			});
			for (const [link, from] of [
				['typescript', tsDir],
				['@types/node', '@types/node'],
				['vitest', 'vitest'],
			]) {
				mkdirSync(dirname(join(dir, 'node_modules', link)), { recursive: true });
				symlinkSync(join(REAL.dir, from), join(dir, 'node_modules', link));
			}
			const tsc = () => spawnSync(process.execPath, [join(dir, 'node_modules/typescript/bin/tsc'), '-p', 'tsconfig.json'], { cwd: dir, encoding: 'utf8' });
			const before = tsc();
			const fact = plan(dir).detected.nodeTypesLoaded;
			assert.equal(fact, before.status === 0, `TypeScript ${major}, ${name}: the plan says ${fact}, tsc exited ${before.status}\n${before.stdout}`);
			if (before.status !== 0) assert.match(before.stdout, /TS2591|TS2307|TS2688/, `${name}: red for the reason the plan names`);
			const row = tsRow(dir);
			// TypeScript 5 reads "*" as a package name, so that config is broken (TS2688) whatever is appended to it.
			if (row?.status === 'edit' && !(major === 5 && name === 'types *')) {
				const out = run(dir, []);
				assert.equal(out.status, 0, out.stderr);
				const after = tsc();
				assert.equal(after.status, 0, `TypeScript ${major}, ${name}: tsc after the edit\n${after.stdout}`);
			}
		}
	});
}

// ---------------------------------------------------------------- fix 2: picked mode re-plans ---

test('fix 2: the vitest row appears only with --with-drift, so picked mode asks from the offer object, taken with every package-bringing layer on', () => {
	const dir = host({ vitest: false, typescript: '5.9.3', tsconfig: tsconfigOf() });
	const none = plan(dir);
	assert.equal(
		none.missingPackages.find((m) => m.id === 'vitest'),
		undefined,
		'no flag: the drift layer is off, so vitest is not missing for anything',
	);
	assert.equal(
		none.inferred.packages.find((p) => p.id === 'vitest'),
		undefined,
	);
	const drift = plan(dir, ['--with-drift']);
	const row = drift.missingPackages.find((m) => m.id === 'vitest');
	assert.equal(row.part, 'drift');
	assert.equal(drift.inferred.packages.find((p) => p.id === 'vitest').answer, 'skip');
	assert.deepEqual(row.layers, ['drift'], 'the row names the layer that brings it, so the skill can offer it beside the layer');
	// And the skill takes the offer object with that flag on, so the one question holds the vitest row.
	const s2 = step(2);
	assert.match(s2, /init --with-lanes --with-drift --with-docledger --plan-json/, 'step 2 takes the offer object');
	assert.match(s2.replace(/\s+/g, ' '), /question take the missing packages from this object/);
	assert.match(s2.replace(/\s+/g, ' '), /`drift`[^.]*`vitest`/);
});

// ------------------------------------------------ fix 3: the vitest row names what it brings ---

/** The files a dry run says it writes, and the names of the gates it holds. */
function dry(dir, args) {
	const r = run(dir, ['--dry-run', ...args]);
	assert.equal(r.status, 0, r.stderr);
	const wrote = [...r.stdout.matchAll(/^ {4}\+ (\S+)/gm)].map((m) => m[1]);
	return { wrote, gates: plan(dir, args).gates.map((g) => g.name) };
}
const addVitest = (dir) => {
	const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
	pkg.devDependencies.vitest = '5.0.0';
	writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg));
};

test('fix 3: the vitest row `leaves` names the temp-dirs parts, and a fresh dry run after vitest adds exactly those', () => {
	const dir = host({ vitest: false, typescript: '5.9.3', tsconfig: tsconfigOf() });
	const row = plan(dir, ['--with-drift']).missingPackages.find((m) => m.id === 'vitest');
	assert.ok(Array.isArray(row.leaves) && row.leaves.length, JSON.stringify(row));
	const before = dry(dir, ['--with-drift']);
	addVitest(dir);
	const after = dry(dir, ['--with-drift']);
	const addedFiles = after.wrote.filter((f) => !before.wrote.includes(f)).sort();
	const addedGates = after.gates.filter((g) => !before.gates.includes(g));
	assert.deepEqual(addedFiles, ['scripts/check-temp-dirs.mjs', 'tests/helpers/temp-dir.ts'], 'the drift guard itself adds no file: its test is written with or without vitest');
	assert.deepEqual(addedGates, ['drift-referents', 'temp-dirs']);
	const leafPaths = row.leaves.filter((l) => /^[\w./-]+\.\w+$/.test(l)).sort();
	assert.deepEqual(leafPaths, addedFiles, 'every file the dry run adds is named by `leaves`, and `leaves` names no other file');
	for (const g of addedGates)
		assert.ok(
			row.leaves.some((l) => l.includes(g)),
			`${g} is not named in ${JSON.stringify(row.leaves)}`,
		);
});

test('fix 3: where Playwright already brings the temp-dirs gate, the vitest row leaves out only the unit helper and the drift guard row', () => {
	const dir = host({ vitest: false, typescript: '5.9.3', tsconfig: tsconfigOf(), devDependencies: { '@playwright/test': '1.63.0' } });
	const row = plan(dir, ['--with-drift']).missingPackages.find((m) => m.id === 'vitest');
	const before = dry(dir, ['--with-drift']);
	addVitest(dir);
	const after = dry(dir, ['--with-drift']);
	const addedFiles = after.wrote.filter((f) => !before.wrote.includes(f));
	assert.deepEqual(addedFiles, ['tests/helpers/temp-dir.ts']);
	assert.deepEqual(row.leaves, ['tests/helpers/temp-dir.ts', 'the drift-referents gate']);
	assert.deepEqual(
		after.gates.filter((g) => !before.gates.includes(g)),
		['drift-referents'],
	);
});

test('fix 3: the skill lets step 3 allow what a row `leaves` names', () => {
	assert.match(step(3).replace(/\s+/g, ' '), /`leaves`/);
});

// ------------------------------------------------------- fix 4: a package can leave dedupe-check red ---

test('fix 4: step 3 runs the dedupe-check row of `gates` after each package, by its `cmd`, on hosts that have the row', () => {
	const bun = plan(host({ lock: 'bun.lock' })).gates.find((g) => g.name === 'dedupe-check');
	const pnpm = plan(host({ lock: 'pnpm-lock.yaml' })).gates.find((g) => g.name === 'dedupe-check');
	assert.equal(bun.cmd, 'bun dedupe --check');
	assert.equal(pnpm.cmd, 'pnpm dedupe --check');
	assert.equal(
		plan(host({ lock: 'package-lock.json' })).gates.find((g) => g.name === 'dedupe-check'),
		undefined,
		'npm has no such row',
	);
	assert.equal(
		plan(host({ lock: 'yarn.lock' })).gates.find((g) => g.name === 'dedupe-check'),
		undefined,
		'yarn has no such row',
	);
	const s3 = step(3).replace(/\s+/g, ' ');
	assert.match(s3, /`dedupe-check` row of `gates`/);
	assert.match(s3, /that row's `cmd`/);
	assert.match(s3, /after each package install/);
	assert.match(s3, /commit[^.]*lockfile with the package/);
	// The command is the gate row's; the skill carries no `bun dedupe` of its own.
	assert.doesNotMatch(SKILL, /bun dedupe|pnpm dedupe/);
});

// ------------------------------------------------------------ fix 5: the empty tsconfig note ---

test('fix 5: an `extends` tsconfig whose `exclude` already holds the plugin folder is `present`, not a note with nothing to add', () => {
	const expoHost = '{\n  "extends": "expo/tsconfig.base",\n  "compilerOptions": { "strict": true },\n  "include": ["**/*.ts", "**/*.tsx"],\n  "exclude": ["tools", "node_modules"]\n}\n';
	assert.deepEqual(excludePluginInTsconfig(expoHost), { status: 'present', added: [] });
	// Still a note, with the entry, where the exclude does not cover it.
	const open = excludePluginInTsconfig('{ "extends": "expo/tsconfig.base", "exclude": ["dist"] }');
	assert.equal(open.status, 'unsafe');
	assert.deepEqual(open.added, ['tools/oxlint/anti-slop']);
	const none = excludePluginInTsconfig('{ "extends": "expo/tsconfig.base" }');
	assert.equal(none.status, 'unsafe');
	assert.ok(none.added.includes('tools/oxlint/anti-slop'));

	const dir = host({
		typescript: '5.9.3',
		devDependencies: { oxlint: '1.82.0', '@oxlint/plugins': '1.82.0' },
		tsconfig: expoHost,
		files: { 'node_modules/expo/tsconfig.base.json': '{}' },
	});
	const row = tsRows(plan(dir)).find((r) => /exclude|anti-slop/.test(`${r.what ?? ''}${r.entry ?? ''}`));
	assert.equal(row.status, 'present', JSON.stringify(tsRows(plan(dir))));
	assert.match(row.line, /^tsconfig\.json: present \(/);
	assert.doesNotMatch(run(dir, ['--dry-run']).stdout, /tsconfig\.json: NOT edited \(it uses `extends`\)\. Add: `exclude` \+=\s*$/m);
});

// --------------------------------------------------------------- fix 6: the branch name ---

test('fix 6: step 2 picks the install branch name, shows it for approval; steps 3 and 7 use it', () => {
	const s2 = step(2).replace(/\s+/g, ' ');
	assert.match(s2, /\*\*The branch\.\*\*/);
	assert.match(s2, /`setup\/repo-gates`/);
	assert.match(s2, /git show-ref --verify --quiet refs\/heads\/setup\/repo-gates/);
	assert.match(s2, /another name/);
	assert.match(s2, /the name[^.]*for approval|for approval[^.]*name/);
	const s3 = step(3);
	assert.doesNotMatch(s3, /git switch -c setup\/repo-gates/);
	assert.match(s3, /git switch -c <branch>/);
	const s7 = step(7);
	assert.doesNotMatch(s7, /branch setup\/repo-gates/);
	assert.match(s7, /branch <branch>/);
	assert.doesNotMatch(s7, /git merge --no-ff setup/);
});

// --------------------------------------------- the typescript6 alias and .bin/tsc ---
// The `typescript6` devDependency (npm:typescript@6.0.3) and `typescript` (5.9.3) both declare a `tsc` bin. Which one
// npm links into node_modules/.bin/tsc depends on the install: the lane's worktree got 6.0.3, `npm ci` on main got 5.9.3.
// So no test may run `.bin/tsc`, `npx tsc` or a bare `tsc`: it would measure a TypeScript the install order picked. Run
// `typescript/bin/tsc` or `typescript6/bin/tsc` by path, as test/runner.test.js and this file do.
test('no test runs the tsc that node_modules/.bin links, since the typescript6 alias makes that choice depend on the install', () => {
	const offenders = [];
	for (const f of readdirSync(join(ROOT, 'test')).filter((n) => n.endsWith('.js'))) {
		const text = readFileSync(join(ROOT, 'test', f), 'utf8');
		const lines = text.split('\n');
		lines.forEach((line, i) => {
			if (/^\s*\/\//.test(line)) return;
			if (/\.bin\/tsc\b|\bnpx\s+tsc\b|(?:execFileSync|spawnSync|execFile|spawn)\(\s*['"]tsc['"]/.test(line)) offenders.push(`test/${f}:${i + 1}: ${line.trim()}`);
		});
	}
	assert.deepEqual(offenders, []);
});
