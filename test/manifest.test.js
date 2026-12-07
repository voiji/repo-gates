// The manifest is the payload's inventory. This test is the completeness check:
// a payload file with no row, or a row with no file, fails here, naming the
// payload path; a row that carries a provenance key fails the same way.
import './lib/home.js';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadManifest, validateManifest, MANIFEST_PATH } from '../lib/manifest.js';

const PAYLOAD = join(dirname(fileURLToPath(import.meta.url)), '..', 'payload');

function walk(dir) {
	return readdirSync(dir).flatMap((n) => {
		const p = join(dir, n);
		return statSync(p).isDirectory() ? walk(p) : [p];
	});
}
const payloadFiles = () =>
	walk(PAYLOAD)
		.map((p) => relative(PAYLOAD, p).split('\\').join('/'))
		.filter((p) => p !== 'MANIFEST.json')
		.sort();

const ok = (payload, extra = {}) => ({ payload, layer: 'core', gate: false, ...extra });

test('every payload file has exactly one valid manifest row', () => {
	const files = payloadFiles();
	assert.ok(files.length > 0);
	assert.deepEqual(validateManifest(loadManifest(MANIFEST_PATH), files), []);
});

test('a clean in-memory manifest has no problems', () => {
	assert.deepEqual(validateManifest([ok('a.sh')], ['a.sh']), []);
});

test('a payload file with no row is one message naming it', () => {
	const m = validateManifest([ok('a.sh')], ['a.sh', 'b.sh']);
	assert.equal(m.length, 1);
	assert.match(m[0], /b\.sh/);
});

test('a row whose payload file is missing is one message naming it', () => {
	const m = validateManifest([ok('a.sh'), ok('gone.sh')], ['a.sh']);
	assert.equal(m.length, 1);
	assert.match(m[0], /gone\.sh/);
});

test('a duplicate row is one message naming it', () => {
	const m = validateManifest([ok('a.sh'), ok('a.sh')], ['a.sh']);
	assert.equal(m.length, 1);
	assert.match(m[0], /a\.sh/);
});

test('a gate row with neither prove nor unproven is one message naming it', () => {
	const m = validateManifest([ok('a.sh', { gate: true })], ['a.sh']);
	assert.equal(m.length, 1);
	assert.match(m[0], /a\.sh/);
});

test('a layer outside the four values is one message naming it', () => {
	const m = validateManifest([ok('a.sh', { layer: 'misc' })], ['a.sh']);
	assert.equal(m.length, 1);
	assert.match(m[0], /a\.sh/);
});

test('loadManifest throws a named error on a non-array manifest', () => {
	const d = mkdtempSync(join(tmpdir(), 'rg-man-'));
	try {
		for (const body of ['{}', 'null', '"x"']) {
			const f = join(d, 'm.json');
			writeFileSync(f, body);
			assert.throws(() => loadManifest(f), /m\.json: manifest must be a JSON array/);
		}
	} finally {
		rmSync(d, { recursive: true, force: true });
	}
});

test('a row carrying any removed provenance key is one message naming the row and the key', () => {
	const cases = {
		source: 'a.sh',
		pin: { commit: 'a'.repeat(40), blob: 'a'.repeat(40) },
		digest: { path: 'CLAUDE.md' },
		origin: 'repo-gates',
		divergence: [],
	};
	for (const [k, v] of Object.entries(cases)) {
		const m = validateManifest([ok('a.sh', { [k]: v })], ['a.sh']);
		assert.equal(m.length, 1, k);
		assert.match(m[0], new RegExp(`^a\\.sh: row carries '${k}'`));
	}
});

test('the shipped manifest rows carry only payload, layer, gate, prove and unproven', () => {
	const allowed = new Set(['payload', 'layer', 'gate', 'prove', 'unproven']);
	for (const row of loadManifest(MANIFEST_PATH)) {
		for (const k of Object.keys(row)) assert.ok(allowed.has(k), `${row.payload}: key '${k}'`);
	}
});

test('sync is not a command: it gets the usage every unknown command gets, and the help does not mention it', () => {
	const cli = join(PAYLOAD, '..', 'bin', 'repo-gates.js');
	for (const args of [['sync'], ['sync', '--check', '/tmp'], ['sync', '--pin', 'a.sh', '/tmp']]) {
		const r = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
		assert.equal(r.status, 1, args.join(' '));
		assert.equal(r.stderr, "unknown command 'sync'. Try: repo-gates init\n");
	}
	assert.doesNotMatch(spawnSync(process.execPath, [cli, '--help'], { encoding: 'utf8' }).stdout, /sync --/);
});

test('the manifest file has no blank line between rows', () => {
	const text = readFileSync(MANIFEST_PATH, 'utf8');
	const blank = text.split('\n').flatMap((l, i) => (l.trim() === '' && i < text.split('\n').length - 1 ? [i + 1] : []));
	assert.deepEqual(blank, [], `blank line(s) at ${blank.join(', ')}`);
});
