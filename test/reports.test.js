// Inversion tests for the gates the reports lane re-ported. Each one installs
// into a scratch repo, plants the defect, demands red WITH the gate's own
// message, removes the defect and demands green.
import './lib/home.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'repo-gates.js');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
const commit = (cwd, msg) => {
	git(cwd, 'add', '-A');
	git(cwd, 'commit', '-qm', msg);
};
/** Run an installed script; never throws, so a red run can be read. */
const node = (cwd, ...args) => spawnSync(process.execPath, args, { cwd, encoding: 'utf8' });

function fixture() {
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-reports-'));
	writeFileSync(
		join(dir, 'package.json'),
		JSON.stringify({ name: 'fx', version: '1.0.0', scripts: { test: 'echo ok' } }, null, 2),
	);
	git(dir, 'init', '-q');
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	commit(dir, 'init');
	return dir;
}

const GATE = 'scripts/check-breakpoints.mjs';

test('breakpoints: an unseeded repo with no width media feature is green, and says it holds nothing', () => {
	const dir = fixture();
	execFileSync(process.execPath, [CLI, 'init', '--with-drift'], { cwd: dir });
	commit(dir, 'install');
	const r = node(dir, GATE);
	assert.equal(r.status, 0, r.stderr);
	assert.match(r.stdout, /0 width media features found — nothing to hold yet/);
	assert.match(r.stdout.trimEnd().split('\n').at(-1), /^SKIP: 0 width media features in the tree and an empty baseline — nothing was held$/);
	rmSync(dir, { recursive: true, force: true });
});

test('breakpoints inversion: a second copy of a held breakpoint is red, and green again once removed', () => {
	const dir = fixture();
	writeFileSync(join(dir, 'app.css'), '@media (min-width: 640px) {\n\tbody { margin: 0; }\n}\n');
	execFileSync(process.execPath, [CLI, 'init', '--with-drift'], { cwd: dir });
	commit(dir, 'install');

	// Before the seed, a breakpoint the baseline does not name is red.
	const unseeded = node(dir, GATE);
	assert.equal(unseeded.status, 1);
	assert.match(unseeded.stderr, /NEW BREAKPOINT {2}min-width: 640px {2}\(1 place\)/);

	// Seed on the clean install commit, as the baseline's own note says.
	const seed = node(dir, GATE, '--write', '--raise-baseline');
	assert.equal(seed.status, 0, seed.stdout + seed.stderr);
	commit(dir, 'seed breakpoint baseline');
	const green = node(dir, GATE);
	assert.equal(green.status, 0, green.stderr);
	assert.match(green.stdout, /breakpoints: 1 place\(s\) across 1 distinct width breakpoint\(s\)/);

	// Plant: the same number written a second time, in a JS matchMedia string.
	writeFileSync(join(dir, 'narrow.js'), "export const wide = matchMedia('(min-width: 640px)');\n");
	git(dir, 'add', 'narrow.js');
	const red = node(dir, GATE);
	assert.equal(red.status, 1);
	assert.match(red.stderr, /RATCHET BROKEN {2}min-width: 640px {2}1 allowed, 2 found/);
	assert.match(red.stderr, /at app\.css:1, narrow\.js:1/);
	assert.match(red.stderr, /check-breakpoints FAILED/);

	// --write cannot absorb the increase.
	commit(dir, 'second copy');
	const absorb = node(dir, GATE, '--write');
	assert.notEqual(absorb.status, 0);
	assert.match(node(dir, GATE).stderr, /RATCHET BROKEN/, 'the baseline was not rewritten');

	// Remove the planted copy: green again.
	git(dir, 'rm', '-q', 'narrow.js');
	const back = node(dir, GATE);
	assert.equal(back.status, 0, back.stderr);
	rmSync(dir, { recursive: true, force: true });
});
