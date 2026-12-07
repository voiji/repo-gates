// A seeded allowlist whose every entry was fixed must be recordable. test-clones and
// type-laundering read "seeded, and the scan found zero" as a broken scanner, which is
// right by default, but `--write` had no way past it: removing every clone, the outcome
// the ratchet exists to drive, could only be recorded by hand-editing the allowlist
// (found on a real host). `--write --accept-empty="<why>"` is the way out, as
// check-parked-items' `--accept-empty-board` is for a drained board: the reason is
// required and is written into the allowlist's `note`.
//
// Run in a scratch git host with the payload scripts copied in and `oxc-parser` lent
// from repo-gates' own node_modules; SKIPS when it is not installed.
import './lib/home.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { borrow } from './lib/borrow.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const { dir: MODULES, skip: SKIP } = borrow(['oxc-parser/package.json']);
const git = (cwd, ...a) =>
	execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...a], { cwd, encoding: 'utf8' });

function host(files) {
	const dir = mkdtempSync(join(tmpdir(), 'rg-empty-'));
	writeFileSync(join(dir, 'package.json'), '{"name":"fx","version":"1.0.0"}\n');
	mkdirSync(join(dir, 'scripts'));
	cpSync(join(ROOT, 'payload/scripts/lib'), join(dir, 'scripts/lib'), { recursive: true });
	for (const f of ['check-test-clones.mjs', 'check-type-laundering.mjs', 'test-clone-allowlist.json', 'type-laundering-allowlist.json']) {
		cpSync(join(ROOT, 'payload/scripts', f), join(dir, 'scripts', f));
	}
	symlinkSync(MODULES, join(dir, 'node_modules'));
	writeFileSync(join(dir, '.gitignore'), 'node_modules\n');
	for (const [p, body] of Object.entries(files)) {
		mkdirSync(dirname(join(dir, p)), { recursive: true });
		writeFileSync(join(dir, p), body);
	}
	git(dir, 'init', '-q');
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	commit(dir, 'init');
	return dir;
}
const commit = (dir, msg) => {
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', msg);
};
const gate = (dir, name, ...args) => {
	const r = spawnSync(process.execPath, [`scripts/check-${name}.mjs`, ...args], { cwd: dir, encoding: 'utf8' });
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
};

const TWIN = `export class FakeStore {\n\tprivate rows: string[] = [];\n\tadd(row: string) { this.rows.push(row); return this.rows.length; }\n\tremove(row: string) { this.rows = this.rows.filter((r) => r !== row); return this.rows.length; }\n\tlist() { return [...this.rows]; }\n\tclear() { this.rows = []; }\n\tasync flush() { const out = [...this.rows]; this.rows = []; return out; }\n}\n`;

const CASES = [
	{
		name: 'test-clones',
		allowlist: 'scripts/test-clone-allowlist.json',
		entries: (j) => j.perLabel,
		seed: { 'src/a.test.ts': TWIN, 'src/b.test.ts': TWIN },
		drain: (dir) => rmSync(join(dir, 'src/b.test.ts')),
	},
	{
		name: 'type-laundering',
		allowlist: 'scripts/type-laundering-allowlist.json',
		entries: (j) => j.perFile,
		seed: {
			'src/client.ts': 'export type Client = { get(): string };\n',
			'src/a.test.ts': "import type { Client } from './client';\nexport const c = {} as unknown as Client;\n",
		},
		drain: (dir) => writeFileSync(join(dir, 'src/a.test.ts'), "import type { Client } from './client';\nexport const c: Client = { get: () => 'x' };\n"),
	},
];

for (const c of CASES) {
	test(`${c.name}: a seeded allowlist drained to zero is BROKEN by default, and --write --accept-empty="<why>" records it`, { skip: SKIP }, () => {
		const dir = host(c.seed);
		const seed = gate(dir, c.name, '--write', '--raise-baseline');
		assert.equal(seed.status, 0, seed.out);
		assert.ok(Object.keys(c.entries(JSON.parse(readFileSync(join(dir, c.allowlist), 'utf8')))).length > 0, 'seeded');
		commit(dir, 'seed');

		const early = gate(dir, c.name, '--write', '--accept-empty=nothing left');
		assert.equal(early.status, 1, early.out);
		assert.match(early.out, /--accept-empty is for a scan that found ZERO/);

		c.drain(dir);
		commit(dir, 'fix every site');

		const die = gate(dir, c.name);
		assert.equal(die.status, 1, die.out);
		assert.match(die.out, /BROKEN/);
		assert.match(die.out, /--write --accept-empty="<reason>"/, 'the die names the way out');
		assert.equal(gate(dir, c.name, '--write').status, 1, '--write alone still refuses');

		const bare = gate(dir, c.name, '--write', '--accept-empty');
		assert.equal(bare.status, 1);
		assert.match(bare.out, /--accept-empty needs a reason/);
		const alone = gate(dir, c.name, '--accept-empty=because');
		assert.equal(alone.status, 1);
		assert.match(alone.out, /--accept-empty qualifies `--write`/);

		const ok = gate(dir, c.name, '--write', '--accept-empty=one shared factory now');
		assert.equal(ok.status, 0, ok.out);
		const written = JSON.parse(readFileSync(join(dir, c.allowlist), 'utf8'));
		assert.deepEqual(c.entries(written), {});
		assert.equal(written.baselineTotal, 0);
		assert.equal(written.note, '--accept-empty: one shared factory now');
		commit(dir, 'accept the empty allowlist');

		const after = gate(dir, c.name);
		assert.equal(after.status, 0, after.out);
		assert.match(after.out, /^SKIP: /m);
	});
}
