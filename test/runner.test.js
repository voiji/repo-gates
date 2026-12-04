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
	assert.deepEqual(hits.map((f) => f.slice(dir.length)), [], 'no installed file may force the Bun runtime');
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
/** A `typescript` package in node_modules: only its version and whether it has the compiler API. */
function fakeTypescript(dir, version, api) {
	const p = join(dir, 'node_modules', 'typescript');
	mkdirSync(p, { recursive: true });
	writeFileSync(join(p, 'package.json'), JSON.stringify({ name: 'typescript', version, main: 'index.js' }));
	writeFileSync(join(p, 'index.js'), api ? 'module.exports = { version: "' + version + '", createPrinter() { return {}; } };\n' : `module.exports = { version: "${version}" };\n`);
}
const tsHost = (range, installed) => {
	const dir = host({ pkg: { devDependencies: { typescript: range } }, files: { 'tsconfig.json': '{}\n', '.gitignore': 'node_modules\n' } });
	if (installed) fakeTypescript(dir, installed, Number.parseInt(installed, 10) < 7);
	return dir;
};

test('B3: the largest major a typescript range can resolve to', () => {
	const rows = { '^5.9.3': 5, '~6.0': 6, '<7': 6, '>=5 <7': 6, '5.x': 5, '5.0 - 6.9': 6, '^5 || ^6': 6, '^7': 7, '7.0.2': 7, '^5 || ^7': 7, latest: Infinity, '*': Infinity, '>=5': Infinity, next: Infinity, '': Infinity, 'npm:typescript@7': 7, 'npm:@typescript/typescript6': 6 };
	for (const [range, want] of Object.entries(rows)) assert.equal(maxMajorOf(range), want, range);
});

for (const [name, range, installed, on] of [
	['declared ^5.9.3, no node_modules', '^5.9.3', null, true],
	['declared ^7, no node_modules', '^7', null, false],
	['declared latest, no node_modules', 'latest', null, false],
	['declared >=5, no node_modules', '>=5', null, false],
	['installed 7.0.2 (declared ^5)', '^5.9.3', '7.0.2', false],
	['installed 5.9.3 (declared ^7)', '^7', '5.9.3', true],
	['installed 6.0.3 (declared latest)', 'latest', '6.0.3', true],
]) {
	test(`B3: ${name} -> the three typescript-API gates are ${on ? 'installed' : 'left out, with one note'}`, () => {
		const dir = tsHost(range, installed);
		const out = install(dir, '--with-drift');
		const names = gateNames(dir);
		for (const g of THREE) assert.equal(names.includes(g), on, `${g} in ${names.join(' ')}`);
		assert.ok(names.includes('breakpoints'), 'breakpoints needs no typescript and stays');
		for (const f of THREE_FILES) assert.equal(existsSync(join(dir, f)), on, f);
		const notes = out.split('\n').filter((l) => /mirrors \/ test-clones \/ type-laundering/.test(l));
		assert.equal(notes.length, on ? 0 : 1, out);
		if (!on) assert.match(out, /TypeScript 7 is the native compiler[\s\S]*typescript is below 7/);
		if (!on) assert.doesNotMatch(out, /typescript6/);
	});
}

test('B3: ts-decls fails with a BROKEN message naming the cause when typescript lost its API after install', () => {
	const dir = tsHost('^5.9.3', '5.9.3');
	install(dir, '--with-drift');
	fakeTypescript(dir, '7.0.2', false);
	for (const script of ['check-mirrors', 'check-test-clones', 'check-type-laundering']) {
		const r = spawnSync(process.execPath, [`scripts/${script}.mjs`], { cwd: dir, encoding: 'utf8' });
		assert.equal(r.status, 1, `${script}: ${r.stdout}${r.stderr}`);
		assert.match(r.stderr, /BROKEN {2}the installed `typescript` \(7\.0\.2\) exposes no JS compiler API/, script);
		assert.doesNotMatch(r.stderr, /TypeError/, script);
	}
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
	const ts = walk(dir).map((f) => f.slice(dir.length + 1)).filter((f) => f.endsWith('.ts'));
	assert.deepEqual(ts.filter((f) => f.startsWith('tests/')).sort(), ['tests/drift-referents.test.ts', 'tests/drift-referents.vitest.config.ts', ...NODE_TS].sort(), 'the installed test .ts set changed: say here whether each type-checks');
	assert.ok(ts.some((f) => f === 'tools/oxlint/anti-slop/index.ts'), 'the anti-slop plugin was not installed');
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
