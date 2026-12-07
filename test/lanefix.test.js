// Prune's "branch moved since the verdict" guard, and `lane.sh new`
// with a lane port that is already taken.
import './lib/home.js';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'repo-gates.js');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
const run = (cwd, ...args) => execFileSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8' });

function laneFixture() {
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-'));
	writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'fx', version: '1.0.0', scripts: { test: 'echo ok' } }));
	writeFileSync(join(dir, 'eslint.config.js'), 'export default [];\n');
	git(dir, 'init', '-q', '-b', 'main');
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	run(dir, 'init', '--with-lanes');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'lanes');
	return dir;
}

// Its own port window, apart from lanes.test.js and install.test.js.
const BASE = 36000 + (process.pid % 20) * 100;
const ENV = { ...process.env, LANE_SKIP_INSTALL: '1', LANE_PORT_BASE: String(BASE) };
const laneSh = (cwd, args, env = ENV) => spawnSync('bash', ['scripts/lane.sh', ...args], { cwd, encoding: 'utf8', env });
const laneDirOf = (dir, name) => join(dirname(dir), `${basename(dir)}-${name}`);
const portOf = (laneDir) => Number(readFileSync(join(laneDir, '.lane-env'), 'utf8').match(/E2E_PORT=(\d+)/)[1]);
const hash = (name) => Number(execFileSync('cksum', { input: name, encoding: 'utf8' }).split(' ')[0]) % 60;
const listen = (port) =>
	new Promise((resolve) => {
		const p = spawn(process.execPath, ['-e', `require('net').createServer().listen(${port},()=>console.log('up'));setInterval(()=>{},1000)`], {
			stdio: ['ignore', 'pipe', 'ignore'],
		});
		p.stdout.once('data', () => resolve(p));
	});

// --- prune: a branch that moved ---

test('prune --yes keeps a lane whose branch gained a commit between the verdict and the delete', () => {
	const dir = laneFixture();
	laneSh(dir, ['new', 'mv']);
	const d = laneDirOf(dir, 'mv');
	writeFileSync(join(d, 'a.txt'), 'a');
	git(d, 'add', 'a.txt');
	git(d, 'commit', '-qm', 'a');
	git(dir, 'merge', '--no-ff', '-q', '-m', 'merge mv', 'lane/mv');
	const tip = git(d, 'rev-parse', 'HEAD').trim();

	// A `git` that, on the FIRST `status --porcelain` of the lane (the last thing
	// the verdict does), lands a commit on the lane branch, then runs the real git.
	const shim = mkdtempSync(join(tmpdir(), 'git-shim-'));
	const real = execFileSync('bash', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
	const mark = join(shim, 'fired');
	writeFileSync(
		join(shim, 'git'),
		`#!/bin/bash
if [ "$1" = -C ] && [ "$3" = status ] && [ "$4" = --porcelain ] && [[ "$2" == *-mv ]] && [ ! -e ${JSON.stringify(mark)} ]; then
	: >${JSON.stringify(mark)}
	${JSON.stringify(real)} -C "$2" commit -q --allow-empty -m 'landed mid-prune'
fi
exec ${JSON.stringify(real)} "$@"
`,
	);
	chmodSync(join(shim, 'git'), 0o755);

	const r = laneSh(dir, ['prune', '--yes'], { ...ENV, PATH: `${shim}${delimiter}${process.env.PATH}` });
	assert.ok(existsSync(mark), 'the shim fired: a commit really landed between verdict and delete');
	assert.notEqual(git(d, 'rev-parse', 'HEAD').trim(), tip, 'the lane branch moved');
	assert.match(r.stdout, /kept: lane\/mv moved since the verdict; run prune again/);
	assert.ok(existsSync(d), 'the worktree was NOT removed');
	assert.match(git(dir, 'branch', '--list', 'lane/mv'), /lane\/mv/);
	assert.match(r.stdout, /removed 0 lane\(s\)/);
});

// --- new: a taken port ---

test('new steps off a port another lane already reserves (a hash collision with no listener)', () => {
	const dir = laneFixture();
	const a = 'alpha';
	let b = null;
	for (let i = 0; !b; i++) if (`c${i}` !== a && hash(`c${i}`) === hash(a)) b = `c${i}`;
	assert.equal(laneSh(dir, ['new', a]).status, 0);
	assert.equal(laneSh(dir, ['new', b]).status, 0);
	assert.equal(portOf(laneDirOf(dir, b)), portOf(laneDirOf(dir, a)) + 1);
});

/** Whether lsof is on PATH. */
const hasLsof = spawnSync('bash', ['-c', 'command -v lsof']).status === 0;

test('new refuses a port with a live listener, naming port and pid, and leaves nothing behind', { skip: hasLsof ? false : 'no lsof: the port check reads the listener with it' }, async () => {
	const dir = laneFixture();
	const port = BASE + hash('busy');
	const srv = await listen(port);
	try {
		const r = laneSh(dir, ['new', 'busy']);
		assert.equal(r.status, 1);
		assert.match(r.stderr, new RegExp(`port ${port}.*live listener \\(pid ${srv.pid}\\)`));
		assert.match(r.stderr, /different name.*LANE_PORT_BASE/);
		assert.equal(existsSync(laneDirOf(dir, 'busy')), false, 'no worktree');
		assert.equal(git(dir, 'branch', '--list', 'lane/busy').trim(), '', 'no branch');
		assert.doesNotMatch(git(dir, 'worktree', 'list'), /busy/);
	} finally {
		srv.kill();
	}
	// Free again: the same name now succeeds on that port.
	await new Promise((res) => setTimeout(res, 200));
	assert.equal(laneSh(dir, ['new', 'busy']).status, 0);
	assert.equal(portOf(laneDirOf(dir, 'busy')), port);
});

test('new on an existing lane says "lane exists", not a port conflict with its own server', async () => {
	const dir = laneFixture();
	assert.equal(laneSh(dir, ['new', 'own']).status, 0);
	const srv = await listen(portOf(laneDirOf(dir, 'own')));
	try {
		const r = laneSh(dir, ['new', 'own']);
		assert.equal(r.status, 1);
		assert.match(r.stderr, /lane exists/);
	} finally {
		srv.kill();
	}
});

test('without lsof, new says the port check was not made and still creates the lane', () => {
	const dir = laneFixture();
	const bin = mkdtempSync(join(tmpdir(), 'nolsof-'));
	for (const t of [
		'bash',
		'git',
		'cksum',
		'cut',
		'sed',
		'grep',
		'head',
		'dirname',
		'basename',
		'cat',
		'mkdir',
		'tr',
		'awk',
		'wc',
		'date',
		'df',
		'nice',
		'taskpolicy',
		'sort',
		'uname',
		'rm',
		'ls',
		'env',
		'sleep',
		'pgrep',
		'find',
		'cp',
	]) {
		const w = spawnSync('bash', ['-c', `command -v ${t}`], { encoding: 'utf8' }).stdout.trim();
		if (w) symlinkSync(w, join(bin, t));
	}
	const env = { ...ENV, PATH: bin };
	assert.notEqual(spawnSync('bash', ['-c', 'command -v lsof'], { env }).status, 0, 'lsof is hidden');
	const r = laneSh(dir, ['new', 'blind'], env);
	assert.equal(r.status, 0, r.stderr);
	assert.match(r.stderr, /port check NOT made: lsof not found/);
	assert.ok(existsSync(laneDirOf(dir, 'blind')));
});
