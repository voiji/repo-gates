// Who starts the dev server on the three Playwright paths (the sweep, a leased single run,
// a red-arm recording), and what each says when the port or the server is wrong. Measured on
// Playwright 1.63.0 with a real chromium in a scratch Vite host; the config the host writes is
// built FROM THE INSTALL NOTES, so a note that stops naming a line turns these red.
import './lib/home.js';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { borrow } from './lib/borrow.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLI = join(ROOT, 'bin', 'repo-gates.js');
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' });
const HAS_LSOF = spawnSync('lsof', ['-v']).error === undefined;

// The same skip the other tests that need a borrowed package use (reason names what is missing and
// where it looked), plus the browser itself: the preflight's own probe, run where the package lives.
const LENT = ['@playwright/test', 'playwright', 'playwright-core', 'vite'];
const { dir: MODULES, skip: NO_MODULES } = borrow([...LENT.map((p) => `${p}/package.json`), 'vite/bin/vite.js', '@playwright/test/cli.js']);
// The tests run under a throwaway HOME, where Playwright's browser cache is not: ask the package for the
// browser path from the real home, and hand that cache to every run (PLAYWRIGHT_BROWSERS_PATH).
let BROWSERS = '';
const noBrowser = () => {
	if (NO_MODULES) return NO_MODULES;
	if (!HAS_LSOF) return 'no lsof: e2e-environment and the lease read the port with it';
	const probe = 'process.stdout.write(require("@playwright/test").chromium.executablePath())';
	const r = spawnSync(process.execPath, ['-e', probe], { cwd: join(MODULES, '..'), encoding: 'utf8', env: { ...process.env, HOME: userInfo().homedir } });
	const exe = r.stdout.trim();
	if (r.status !== 0 || !existsSync(exe)) return 'chromium is not installed for Playwright (run `npx playwright install chromium`)';
	BROWSERS = exe.slice(0, exe.indexOf('ms-playwright') + 'ms-playwright'.length);
	return false;
};
const SKIP = noBrowser();

const freePort = () =>
	new Promise((resolve) => {
		const s = createServer();
		s.listen(0, '127.0.0.1', () => {
			const { port } = s.address();
			s.close(() => resolve(port));
		});
	});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PKG = { name: 'pwport', version: '1.0.0', private: true, type: 'module', scripts: { dev: 'vite', test: 'echo ok' }, devDependencies: { '@playwright/test': '1.63.0', vite: '8.3.8' } };
const SPEC = "import { expect, test } from '@playwright/test';\n\ntest('home loads', async ({ page }) => {\n\tawait page.goto('/');\n\tawait expect(page.locator('#root')).toHaveText('hello');\n});\n";
const GLOBAL_SETUP =
	"import { assertLeaseHeldByThisRun } from './lease-check';\nimport { createE2eTempRoot } from './temp-dir';\n\nexport default function globalSetup() {\n\tassertLeaseHeldByThisRun();\n\tconst { drop } = createE2eTempRoot();\n\treturn drop;\n}\n";

/** The value after `key` on the note's line for it, backticks kept: the note is the spec of the config. */
function noted(out, key) {
	const m = new RegExp(`^\\s+${key.replace('.', '\\.')}\\s+(\`.+\`|\\S+)`, 'm').exec(out);
	assert.ok(m, `the install notes name no \`${key}\` line:\n${out}`);
	return m[1];
}

/**
 * A committed Vite host with the lanes layer installed, and a playwright.config written from what the
 * notes say. `command` replaces the noted webServer.command (a host that only took the note's old text).
 */
function host({ reuse, command, timeout = 60_000, spec = true, ownServer: own = false }) {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), 'rg-pw-')));
	const put = (rel, text) => {
		mkdirSync(dirname(join(dir, rel)), { recursive: true });
		writeFileSync(join(dir, rel), text);
	};
	return (async () => {
		const defaultPort = await freePort();
		put('package.json', JSON.stringify(PKG, null, 2));
		put('vite.config.js', `export default { server: { port: ${defaultPort}, strictPort: true } };\n`);
		put('index.html', '<!doctype html>\n<html><head><title>pwport</title></head><body><div id="root">hello</div><script type="module" src="/src/main.js"></script></body></html>\n');
		put('src/main.js', "document.getElementById('root').textContent = 'hello';\n");
		if (spec) put('tests/e2e/home.spec.ts', SPEC);
		put('.gitignore', 'node_modules\ntest-results\nplaywright-report\n');
		for (const p of LENT) {
			mkdirSync(dirname(join(dir, 'node_modules', p)), { recursive: true });
			symlinkSync(join(MODULES, p), join(dir, 'node_modules', p));
		}
		mkdirSync(join(dir, 'node_modules/.bin'));
		if (own) {
			// Vite is only a transitive dependency (its bin is a tripwire that leaves a marker), and the
			// app is served by the host's own script, which reads E2E_PORT.
			writeFileSync(join(dir, 'node_modules/.bin/vite'), `#!/bin/sh\necho "vite ran: $*" >> "${dir}/vite-ran"\nexit 1\n`, { mode: 0o755 });
			put(
				'serve.mjs',
				"import { createServer } from 'node:http';\ncreateServer((q, s) => s.end('<!doctype html><html><body><div id=\"root\">hello</div></body></html>')).listen(Number(process.env.E2E_PORT), '127.0.0.1');\n",
			);
		} else symlinkSync('../vite/bin/vite.js', join(dir, 'node_modules/.bin/vite'));
		symlinkSync('../@playwright/test/cli.js', join(dir, 'node_modules/.bin/playwright'));
		git(dir, 'init', '-q', '-b', 'main');
		git(dir, 'config', 'user.email', 'test');
		git(dir, 'config', 'user.name', 't');
		git(dir, 'add', '-A');
		git(dir, 'commit', '-qm', 'init');
		const r = spawnSync(process.execPath, [CLI, 'init', '--with-lanes'], { cwd: dir, encoding: 'utf8', env: { ...process.env, E2E_DEFAULT_PORT: String(defaultPort) } });
		assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
		const out = `${r.stdout}${r.stderr}`;
		put('tests/e2e/global-setup.ts', GLOBAL_SETUP);
		put(
			'playwright.config.ts',
			[
				"import { defineConfig } from '@playwright/test';",
				"import { DEFAULT_PORT } from './scripts/app-identity.mjs';",
				'',
				'const port = process.env.E2E_PORT || DEFAULT_PORT;',
				'',
				'export default defineConfig({',
				"\ttestDir: 'tests/e2e',",
				"\tglobalSetup: './tests/e2e/global-setup.ts',",
				`\tuse: { baseURL: ${noted(out, 'use.baseURL')} },`,
				'\twebServer: {',
				`\t\tcommand: ${command ?? noted(out, 'webServer.command')},`,
				`\t\tport: ${noted(out, 'webServer.port')},`,
				`\t\treuseExistingServer: ${reuse},`,
				`\t\ttimeout: ${timeout},`,
				'\t},',
				'});',
				'',
			].join('\n'),
		);
		const identity = join(dir, 'scripts/app-identity.mjs');
		writeFileSync(identity, readFileSync(identity, 'utf8').replace('APP_MARKERS = [];', 'APP_MARKERS = [\'<div id="root">\'];'));
		put(
			'scripts/red-arms/home.manifest.json',
			JSON.stringify({
				id: 'home',
				spec: 'tests/e2e/home.spec.ts',
				assertion: "await expect(page.locator('#root')).toHaveText('hello');",
				mutation: { broke: 'the page text is changed', restore: 'byte copy restored with cp' },
				expected_failure_text: 'expect(locator).toHaveText(expected) failed',
				aiming_guards: ['the page is loaded before the text is read'],
				covers: { observed: ['root text'], asserted_by_construction: [], not_falsified: [] },
				threshold: null,
				threshold_note: 'pass/fail oracle',
				source_ref: 'README.md',
				mutate: { path: 'src/main.js', broken_copy: 'src/main.broken.js' },
			}),
		);
		put('src/main.broken.js', "document.getElementById('root').textContent = 'BROKEN';\n");
		put('README.md', '# host\n');
		git(dir, 'add', '-A');
		git(dir, 'commit', '-qm', 'install and tailor');
		return { dir, defaultPort, out };
	})();
}

/** One run of a host's script. E2E_PORT is the port, or unset for the default. Output is stdout + stderr. */
function run(dir, port, argv) {
	const env = {
		...process.env,
		E2E_PORT: port ? String(port) : '',
		E2E_LEASE_WATCHDOG_S: '300',
		PLAYWRIGHT_BROWSERS_PATH: BROWSERS,
		E2E_LEASE_BYPASS: '',
		E2E_LEASE_HELD_BY: '',
		E2E_LEASE_LOCK: '',
		CI: '',
		TMPDIR: mkdtempSync(join(tmpdir(), 'rg-pw-tmp-')),
	};
	const [cmd, ...args] = argv;
	const r = spawnSync(cmd, args, { cwd: dir, encoding: 'utf8', env, timeout: 300_000 });
	return { code: r.status, out: `${r.stdout}${r.stderr}` };
}
const sweep = (dir, port) => run(dir, port, ['bash', '-c', 'bash scripts/e2e-full.sh 2>&1 | cat']);
const leased = (dir, port) => run(dir, port, ['bash', 'scripts/e2e-lease.sh', 'with', 't', '--', 'npx', 'playwright', 'test']);
const redArm = (dir, port) => run(dir, port, ['bash', 'scripts/e2e-lease.sh', 'with', 'red-arm', '--', 'node', 'scripts/record-red-arm.mjs', 'scripts/red-arms/home.manifest.json']);

/** This worktree's own dev server on `port`, started by hand, stopped by pid. */
async function ownServer(dir, port) {
	const child = spawn(process.execPath, [join(dir, 'node_modules/vite/bin/vite.js'), '--port', String(port), '--strictPort'], { cwd: dir, stdio: 'ignore' });
	for (let i = 0; i < 100; i++) {
		try {
			await fetch(`http://localhost:${port}/`);
			return child;
		} catch {
			await sleep(100);
		}
	}
	child.kill('SIGKILL');
	throw new Error(`the dev server never answered on :${port}`);
}

for (const reuse of [false, true]) {
	test(`the sweep stamps on the default port with reuseExistingServer ${reuse}`, { skip: SKIP }, async () => {
		const { dir } = await host({ reuse });
		const r = sweep(dir, null);
		assert.match(r.out, /e2e stamped [0-9a-f]{12} — 1 passed, 0 failed, 0 skipped/, r.out);
		assert.doesNotMatch(r.out, /is already used|NO STAMP WRITTEN/, r.out);
	});

	test(`the sweep stamps on a non-default E2E_PORT with no server up, reuseExistingServer ${reuse}`, { skip: SKIP }, async () => {
		const { dir } = await host({ reuse });
		const r = sweep(dir, await freePort());
		assert.match(r.out, /e2e stamped [0-9a-f]{12} — 1 passed, 0 failed, 0 skipped/, r.out);
	});

	test(`a leased single run on a non-default E2E_PORT, no server up, passes with reuseExistingServer ${reuse}`, { skip: SKIP }, async () => {
		const { dir } = await host({ reuse });
		const r = leased(dir, await freePort());
		assert.equal(r.code, 0, r.out);
		assert.match(r.out, /1 passed/);
	});

	test(`a red-arm recording on a non-default E2E_PORT, no server up, writes its record with reuseExistingServer ${reuse}`, { skip: SKIP }, async () => {
		const { dir } = await host({ reuse });
		const r = redArm(dir, await freePort());
		assert.equal(r.code, 0, r.out);
		assert.match(r.out, /record-red-arm: wrote docs\/oracles\/home\.json/);
		assert.equal(readFileSync(join(dir, 'src/main.js'), 'utf8'), "document.getElementById('root').textContent = 'hello';\n", 'the live file was restored');
	});
}

test('a server of this worktree already up, reuseExistingServer false: the sweep names the taken port, not "no tests found"', { skip: SKIP }, async () => {
	const { dir, defaultPort } = await host({ reuse: false });
	const srv = await ownServer(dir, defaultPort);
	try {
		const r = sweep(dir, null);
		assert.match(r.out, /NO STAMP WRITTEN — ENVIRONMENT FAILURE, NO VERDICT — something already holds the port and webServer\.reuseExistingServer is false/, r.out);
		assert.match(r.out, new RegExp(`playwright: Error: http://localhost:${defaultPort} is already used`), "Playwright's own line is quoted");
		assert.doesNotMatch(r.out, /most likely it found no tests/, r.out);
		assert.ok(!existsSync(join(dir, '.git/e2e-ok')), 'nothing stamped');
	} finally {
		srv.kill('SIGKILL');
	}
});

test('the same server up with reuseExistingServer true: the sweep adopts it and leaves it running', { skip: SKIP }, async () => {
	const { dir, defaultPort } = await host({ reuse: true });
	const srv = await ownServer(dir, defaultPort);
	try {
		const r = sweep(dir, null);
		assert.match(r.out, /e2e stamped [0-9a-f]{12} — 1 passed, 0 failed, 0 skipped/, r.out);
		assert.equal(srv.exitCode, null, 'a server this run did not start was not stopped');
	} finally {
		srv.kill('SIGKILL');
	}
});

test('a webServer.command that ignores E2E_PORT: the sweep says the dev server never answered on the port Playwright waits for', { skip: SKIP }, async () => {
	const { dir } = await host({ reuse: false, command: "'npm run dev'", timeout: 5_000 });
	const r = sweep(dir, await freePort());
	assert.match(r.out, /NO STAMP WRITTEN — ENVIRONMENT FAILURE, NO VERDICT — the dev server never answered on the port Playwright waits for/, r.out);
	assert.match(r.out, /playwright: Error: Timed out waiting 5000ms from config\.webServer/, r.out);
	assert.doesNotMatch(r.out, /most likely it found no tests/, r.out);
});

test("the sweep starts the host's own webServer.command, never the transitive node_modules/.bin/vite", { skip: SKIP }, async () => {
	const { dir } = await host({ reuse: false, command: "'node serve.mjs'", ownServer: true });
	const r = sweep(dir, await freePort());
	assert.match(r.out, /e2e stamped [0-9a-f]{12} — 1 passed, 0 failed, 0 skipped/, r.out);
	assert.doesNotMatch(r.out, /never answered|died .* after starting|NO STAMP WRITTEN/, r.out);
	assert.ok(!existsSync(join(dir, 'vite-ran')), 'the sweep ran node_modules/.bin/vite');
});

test('a suite with no tests still gets the message written for it', { skip: SKIP }, async () => {
	const { dir } = await host({ reuse: false, spec: false });
	const r = sweep(dir, null);
	assert.match(r.out, /NO STAMP WRITTEN — playwright exited 1 but the report says 0 failed — most likely it found no tests, or was interrupted/, r.out);
	assert.doesNotMatch(r.out, /ENVIRONMENT FAILURE/, r.out);
});

// The foreign server's own pid is the one that must hold the port before the sweep starts: a wait that
// gave up quietly after 10 s let the sweep run while node was still starting (seen once, under load).
async function foreignServerOn(port, bind, cwd) {
	const host = bind ? `, ${JSON.stringify(bind)}` : '';
	const srv = spawn(process.execPath, ['-e', `require('http').createServer((q,s)=>s.end('<html>another app</html>')).listen(${port}${host})`], { cwd, stdio: 'ignore' });
	for (let i = 0; i < 600; i++) {
		const holder = spawnSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], { encoding: 'utf8' })
			.stdout.split('\n')[0]
			.trim();
		if (holder === String(srv.pid)) return srv;
		await sleep(100);
	}
	srv.kill('SIGKILL');
	assert.fail(`the foreign server (pid ${srv.pid}) never took :${port} within 60 s`);
}

// Measured: lsof lists a listener on 0.0.0.0, on ::, on 127.0.0.1 and on a bare listen(port) alike, so the
// refusal does not depend on the address the foreign server bound.
for (const bind of ['', '0.0.0.0', '::', '127.0.0.1']) {
	test(`a FOREIGN server on the port (bound to ${bind || 'the default wildcard'}) is still refused before Playwright starts, naming pid, cwd and command`, { skip: SKIP }, async () => {
		const { dir, defaultPort } = await host({ reuse: false });
		const elsewhere = realpathSync(mkdtempSync(join(tmpdir(), 'rg-pw-foreign-')));
		const srv = await foreignServerOn(defaultPort, bind, elsewhere);
		try {
			const r = sweep(dir, null);
			assert.match(r.out, new RegExp(`e2e-environment: pid ${srv.pid} holds :${defaultPort} and it is NOT pwport\\.`), r.out);
			assert.match(r.out, new RegExp(`cwd: +${elsewhere}`), r.out);
			assert.match(r.out, /command: .*createServer/, r.out);
			assert.doesNotMatch(r.out, /e2e stamped|NO STAMP WRITTEN|is already used/, r.out);
			assert.ok(!existsSync(join(dir, '.git/e2e-full.log')), 'Playwright was never started: the sweep log was never opened');
		} finally {
			srv.kill('SIGKILL');
			rmSync(elsewhere, { recursive: true, force: true });
		}
	});
}

test('the red-arm recorder names a port taken, not a restore that did not restore', { skip: SKIP }, async () => {
	const { dir, defaultPort } = await host({ reuse: false });
	const srv = await ownServer(dir, defaultPort);
	try {
		const r = redArm(dir, null);
		assert.equal(r.code, 1, r.out);
		assert.match(r.out, /The broken arm failed because of its environment, not the mutation: something already holds the port/, r.out);
		assert.doesNotMatch(r.out, /the restore did not put the file back|The restored arm FAILED/, r.out);
		assert.ok(!existsSync(join(dir, 'docs/oracles/home.json')), 'nothing recorded');
		assert.equal(readFileSync(join(dir, 'src/main.js'), 'utf8'), "document.getElementById('root').textContent = 'hello';\n", 'the live file was restored');
	} finally {
		srv.kill('SIGKILL');
	}
});

// ----------------------------------------------- the notes, per package manager ---

const DEV_COMMAND = { bun: 'bun run dev --port', pnpm: 'pnpm run dev --port', yarn: 'yarn dev --port', npm: 'npm run dev -- --port' };
for (const [pm, lock] of [
	['bun', 'bun.lock'],
	['pnpm', 'pnpm-lock.yaml'],
	['yarn', 'yarn.lock'],
	['npm', 'package-lock.json'],
]) {
	test(`${pm}: the install notes name every playwright.config line, with the dev command in ${pm}'s form`, () => {
		const dir = realpathSync(mkdtempSync(join(tmpdir(), 'rg-pw-')));
		writeFileSync(join(dir, 'package.json'), JSON.stringify({ ...PKG, scripts: { dev: 'vite' } }));
		writeFileSync(join(dir, lock), '');
		git(dir, 'init', '-q', '-b', 'main');
		git(dir, 'config', 'user.email', 'test');
		git(dir, 'config', 'user.name', 't');
		git(dir, 'add', '-A');
		git(dir, 'commit', '-qm', 'init');
		const r = spawnSync(process.execPath, [CLI, 'init', '--dry-run', '--with-lanes'], { cwd: dir, encoding: 'utf8', env: { ...process.env, E2E_DEFAULT_PORT: '5399' } });
		assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
		const out = `${r.stdout}${r.stderr}`;
		assert.equal(noted(out, 'webServer.command'), `\`${DEV_COMMAND[pm]} \${port} --strictPort\``);
		for (const key of ['use.baseURL', 'webServer.port', 'webServer.reuseExistingServer']) noted(out, key);
		assert.match(out, /Playwright's webServer starts the dev server on every path/);
		assert.match(out, /baseURL, webServer\.port and the port in\n\s+webServer\.command, all from process\.env\.E2E_PORT/);
		assert.match(out, /name that file in playwright\.config as `globalSetup`/);
	});
}

test('tailor.md names the same four lines, the dev command and the lease form for one spec', () => {
	const tailor = readFileSync(join(ROOT, 'skills/setup-gates/reference/tailor.md'), 'utf8');
	const row = tailor.split('\n').find((l) => l.startsWith('| `Dev-server port: …` |'));
	for (const key of ['use.baseURL', 'webServer.port', 'webServer.command', 'webServer.reuseExistingServer', '<run> dev <sep>--port ${port} --strictPort'])
		assert.ok(row.includes(key), `the Dev-server port row does not name ${key}`);
	assert.match(tailor, /bash scripts\/e2e-lease\.sh with <holder> -- <exec> playwright test <spec>/);
});
