// The record of what was installed, scripts/repo-gates-files.json. A re-run keeps every
// installed file, so a host installed by an older repo-gates kept an older script and the
// run said nothing (found on a real host: an old e2e-full.sh still started vite). The
// record holds a hash of the payload template behind each installed file, so a re-run
// can name a kept file that is older than its payload, whatever the host's formatter did
// to it. `--refresh <path>` takes the new version of one file.
import './lib/home.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { looseEqual, RECORD, templateHash, tracked } from '../lib/installed.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLI = join(ROOT, 'bin', 'repo-gates.js');

function host() {
	const dir = mkdtempSync(join(tmpdir(), 'rg-installed-'));
	writeFileSync(
		join(dir, 'package.json'),
		JSON.stringify({ name: 'h', private: true, type: 'module', scripts: { typecheck: 'tsc --noEmit' }, devDependencies: { typescript: '6.0.3', lefthook: '2.2.2' } }),
	);
	writeFileSync(join(dir, 'tsconfig.json'), '{"compilerOptions":{"strict":true,"noEmit":true}}');
	writeFileSync(join(dir, 'bun.lock'), '');
	git(dir, 'init', '-q');
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	commit(dir, 'base');
	return dir;
}
const git = (dir, ...a) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...a], { cwd: dir, encoding: 'utf8' });
const commit = (dir, msg) => {
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', msg);
};
const init = (dir, ...a) => {
	const r = spawnSync(process.execPath, [CLI, 'init', '--no-ai', ...a], { cwd: dir, encoding: 'utf8' });
	assert.equal(r.status, 0, r.stdout + r.stderr);
	return r.stdout + r.stderr;
};
const record = (dir) => JSON.parse(readFileSync(join(dir, RECORD), 'utf8')).files;
const setRecord = (dir, files) => {
	const j = JSON.parse(readFileSync(join(dir, RECORD), 'utf8'));
	writeFileSync(join(dir, RECORD), JSON.stringify({ ...j, files }, null, '\t'));
};
const read = (dir, rel) => readFileSync(join(dir, rel), 'utf8');
const SCRIPT = 'scripts/check-gates.sh';

test('the helpers: data files are not tracked; the loose compare ignores formatting, not content', () => {
	assert.equal(tracked('scripts/check-gates.sh'), true);
	assert.equal(tracked('scripts/test-clone-allowlist.json'), false);
	assert.equal(tracked('docs/board.jsonl'), false);
	assert.ok(looseEqual("const a = 'x';\nf(a, b);\n", 'const a = "x"\n\tf(a,b)\n'));
	assert.ok(!looseEqual("const a = 'x';\n", "const a = 'y';\n"));
	assert.equal(templateHash('a'), templateHash('a'));
	assert.notEqual(templateHash('a'), templateHash('b'));
});

test('an install writes the record of every installed file but the data files, with the hash of its payload template', () => {
	const dir = host();
	const out = init(dir);
	assert.match(out, new RegExp(`\\+ ${RECORD.replace(/[./]/g, '\\$&')}`));
	const files = record(dir);
	assert.equal(files[SCRIPT], templateHash(read(ROOT, `payload/${SCRIPT}`)));
	assert.equal(files['scripts/gates.sh'], templateHash(read(ROOT, 'payload/scripts/gates.sh')));
	assert.ok(!Object.keys(files).some((f) => /\.jsonl?$/.test(f)), 'no data file');
	assert.ok(!(RECORD in files));
	commit(dir, 'install');

	const again = init(dir);
	assert.doesNotMatch(again, /older than this repo-gates payload|has no entry/);
	assert.doesNotMatch(again, new RegExp(`\\+ ${RECORD.replace(/[./]/g, '\\$&')}`), 'an unchanged record is not rewritten');
	assert.equal(git(dir, 'status', '--porcelain'), '');
});

test('a kept file whose payload changed since it was installed is named; --refresh takes the new version of that one file', () => {
	const dir = host();
	init(dir);
	commit(dir, 'install');
	// As if an older repo-gates installed it: the record names another template.
	setRecord(dir, { ...record(dir), [SCRIPT]: '000000000000' });
	writeFileSync(join(dir, SCRIPT), '#!/usr/bin/env bash\necho old copy\n');
	commit(dir, 'an old install');

	const out = init(dir);
	assert.match(out, /These installed files are older than this repo-gates payload, and this run kept them:\n {6}scripts\/check-gates\.sh\n/);
	assert.match(out, /--refresh <path>/);
	assert.equal(read(dir, SCRIPT), '#!/usr/bin/env bash\necho old copy\n', 'kept');
	assert.equal(record(dir)[SCRIPT], '000000000000', 'the record still says what is on disk');

	const fresh = init(dir, '--refresh', SCRIPT);
	assert.doesNotMatch(fresh, /older than this repo-gates payload/);
	assert.equal(read(dir, SCRIPT), read(ROOT, `payload/${SCRIPT}`).replaceAll('@@GATES_CMD@@', 'bun run gates'), 'the payload version, filled');
	assert.equal(record(dir)[SCRIPT], templateHash(read(ROOT, `payload/${SCRIPT}`)));
	assert.deepEqual(git(dir, 'status', '--porcelain').replace(/\n$/, '').split('\n').sort(), [` M ${RECORD}`, ` M ${SCRIPT}`].sort(), 'only that file and the record');

	assert.match(init(dir, '--refresh=scripts/nope.sh'), /--refresh scripts\/nope\.sh: this run installs no file at that path/);
});

test('a host installed before the record: a file that differs in content is listed once, a reformatted one is not', () => {
	const dir = host();
	init(dir);
	rmSync(join(dir, RECORD));
	writeFileSync(join(dir, SCRIPT), '#!/usr/bin/env bash\necho old copy\n');
	writeFileSync(join(dir, 'scripts/gates.sh'), read(dir, 'scripts/gates.sh').replace(/\t/g, '  ').replace(/'/g, '"'));
	commit(dir, 'an install from before the record');

	const out = init(dir);
	assert.match(out, /has no entry\n[\s\S]*?:\n {6}scripts\/check-gates\.sh\n {4}This list is printed once/);
	assert.doesNotMatch(out, / {6}scripts\/gates\.sh\n/, 'formatting alone is not a difference');
	assert.ok(record(dir)[SCRIPT], 'adopted');
	commit(dir, 'record');
	assert.doesNotMatch(init(dir), /has no entry/);
});
