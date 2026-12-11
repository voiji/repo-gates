import './lib/home.js';
// The reference section (docs/REFERENCE.md) "What the installer writes in your repository" lists every file the installer copies. The list
// is taken from payload/MANIFEST.json, so this test holds the two together: a manifest row the reference does not name,
// and a path the reference names that no manifest row (or known extra) explains, are each red.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { loadManifest } from '../lib/manifest.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const README = readFileSync(join(ROOT, 'docs', 'REFERENCE.md'), 'utf8');
const SECTION = /\n## What the installer writes in your repository\n([\s\S]*?)\n## /.exec(README)?.[1] ?? '';

// Where a payload path lands in a host when it is not the same path.
const LANDS_AS = { 'ci/gates.yml': '.github/workflows/gates.yml', 'hooks/block-owed-verification.sh': '.claude/hooks/block-owed-verification.sh' };
const landsAs = (p) => LANDS_AS[p] ?? (p.startsWith('skills/') ? `.claude/${p}` : p);
// Payload paths the reference names by what they become, in its own sentence about names.
const BY_NAME = new Set(['docs/PROCESS.md', 'memory/MEMORY.md', 'hooks/lefthook-chain.sh']);
// Paths the reference names that are not manifest rows: files the installer makes or edits itself, and the skill's own.
const EXTRAS = new Set(['lefthook.yml', 'package.json', '.claude/settings.json', 'biome.json', 'tsconfig.json', '.oxlintrc.json', 'CLAUDE.md', 'pnpm-workspace.yaml', 'docs/reviews/.gitkeep']);

const rows = () => loadManifest().map((r) => r.payload);

/** The manifest rows this text does not name, each under the path it lands at. */
function unnamedRows(text) {
	const named = (path) => text.includes(`\`${path}\``);
	return rows().filter((p) => {
		if (BY_NAME.has(p)) return !named(p);
		if (p.startsWith('tools/oxlint/')) return !named('tools/oxlint/');
		return !named(landsAs(p));
	});
}

/** The file-like paths this text names that no manifest row, folder or known extra explains. */
function unexplainedPaths(text) {
	const known = new Set([...rows().map(landsAs), ...rows(), ...EXTRAS, 'tools/oxlint/', 'tools/oxlint/anti-slop', 'tools/oxlint/anti-slop/', 'tools/oxlint/anti-slop/effect/']);
	const looksLikeFile = /^(?:scripts|tests|tools|docs|\.claude|\.github|[\w.-]+\.(?:md|json|yml|yaml|ts|mjs))(?:\/[\w.-]+)*\/?$/;
	const tokens = [...text.matchAll(/`([^`\s<>*]+)`/g)].map((m) => m[1]);
	return [...new Set(tokens.filter((t) => looksLikeFile.test(t) && /[./]/.test(t) && !known.has(t)))];
}

test('the reference names a section for the file list, and it is not empty', () => {
	assert.ok(SECTION.length > 500, 'docs/REFERENCE.md has no section "What the installer writes in your repository"');
});

test('every payload file in the manifest is named in that section, under the path it lands at', () => {
	assert.deepEqual(unnamedRows(SECTION), [], 'the reference section does not name these manifest rows');
});

test('every file path the section names is a manifest row, a folder it names, or a known extra', () => {
	assert.deepEqual(unexplainedPaths(SECTION), [], 'the reference section names paths no manifest row explains');
});

test('the checks can go red: a row the text lacks, and a path no row explains, are each found', () => {
	assert.deepEqual(unnamedRows(SECTION.replaceAll('`scripts/lane.sh`', '`scripts/other.sh`')), ['scripts/lane.sh']);
	assert.deepEqual(unexplainedPaths(`${SECTION}\nAlso \`scripts/not-a-real-file.mjs\`.`), ['scripts/not-a-real-file.mjs']);
});
