// A drift gate must list files from the repository it reads them from. Git
// exports GIT_DIR to hooks run from a linked worktree; a gate that lists with
// the ambient env then sees ANOTHER repository's index and can go green over a
// violation in its own tree. This drives the real installed gate with a leaked
// GIT_DIR and asserts it still goes red on the new breakpoint.
import './lib/home.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'repo-gates.js');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });

function repo(files) {
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-leak-'));
	for (const [p, body] of Object.entries(files)) writeFileSync(join(dir, p), body);
	git(dir, 'init', '-q');
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'init');
	return dir;
}

test('check-breakpoints lists its own repo under a leaked GIT_DIR', () => {
	const a = repo({
		'package.json': JSON.stringify({ name: 'a', version: '1.0.0', scripts: { test: 'echo ok' } }),
		'app.css': '@media (min-width: 640px) { a { color: red; } }\n',
	});
	const b = repo({ 'other.txt': 'B has no css\n' });
	execFileSync(process.execPath, [CLI, 'init', '--with-drift'], { cwd: a, encoding: 'utf8' });
	git(a, 'add', '-A');
	git(a, 'commit', '-qm', 'install');
	const gate = (env) =>
		spawnSync(process.execPath, ['scripts/check-breakpoints.mjs', ...(env.args ?? [])], {
			cwd: a,
			encoding: 'utf8',
			env: { ...process.env, ...env.vars },
		});
	const seed = gate({ args: ['--write', '--raise-baseline'] });
	assert.equal(seed.status, 0, seed.stderr);
	git(a, 'add', '-A');
	git(a, 'commit', '-qm', 'seed');

	appendFileSync(join(a, 'app.css'), '@media (max-width: 600px) { a { color: blue; } }\n');
	git(a, 'add', '-A');
	git(a, 'commit', '-qm', 'second breakpoint');

	const clean = gate({});
	assert.equal(clean.status, 1, 'control: without a leak the gate is red');
	const leaked = gate({ vars: { GIT_DIR: join(b, '.git') } });
	assert.equal(leaked.status, 1, `leaked GIT_DIR must not turn it green:\n${leaked.stdout}${leaked.stderr}`);
	assert.match(leaked.stdout + leaked.stderr, /NEW BREAKPOINT\s+max-width: 600px/);
});
