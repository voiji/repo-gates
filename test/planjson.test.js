// `repo-gates init --plan-json` writes nothing and prints ONE JSON object: the facts a skill needs to
// infer a plan or ask about it, so it reads them instead of parsing the report's prose. The object is the
// installer's own plan (the same values --dry-run prints), so each host shape below is run twice, once for
// each, and the two must agree: same gate rows, same host-file lines, same layers.
//
// Every host is a scratch git repository under mktemp. Playwright and bd are DETECTED, never run (a
// dependency in package.json; a stub `bd` first on PATH plus an empty .beads directory), as in layers.test.js.
import './lib/home.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { OXC_PARSER } from '../lib/plan.js';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'repo-gates.js');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

/** PATH with every directory that holds a `bd` taken out. */
const NO_BD_PATH = (process.env.PATH ?? '')
	.split(delimiter)
	.filter((d) => d && !existsSync(join(d, 'bd')))
	.join(delimiter);
/** PATH with a stub `bd` first: the installer only asks whether an executable of that name is there. */
const BD_PATH = (() => {
	const dir = mkdtempSync(join(tmpdir(), 'rg-json-bd-'));
	writeFileSync(join(dir, 'bd'), '#!/bin/sh\nexit 0\n');
	chmodSync(join(dir, 'bd'), 0o755);
	return `${dir}${delimiter}${NO_BD_PATH}`;
})();

/** A one-commit JS repo; `pkg` is merged over a bare package.json, `beads` adds an empty .beads directory. */
function host({ pkg = {}, beads = false } = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-planjson-'));
	const body = { name: 'fx', version: '1.0.0', scripts: { test: 'echo ok' }, ...pkg };
	writeFileSync(join(dir, 'package.json'), JSON.stringify(body, null, 2));
	writeFileSync(join(dir, '.gitignore'), 'node_modules\n');
	if (beads) mkdirSync(join(dir, '.beads'));
	git(dir, 'init', '-q', '-b', 'main');
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-q', '-m', 'before the install');
	return dir;
}

const SHAPES = {
	bare: () => ({ dir: host(), bd: false }),
	playwright: () => ({ dir: host({ pkg: { devDependencies: { '@playwright/test': '1.63.0' } } }), bd: false }),
	bd: () => ({ dir: host({ beads: true }), bd: true }),
	'oxlint without its plugin': () => ({ dir: host({ pkg: { devDependencies: { oxlint: '1.82.0' } } }), bd: false }),
	'no vitest': () => ({ dir: host({ pkg: { devDependencies: { lefthook: '2.1.12', typescript: '5.9.3' } } }), bd: false }),
};

/** The installer, in `dir`. `bd` says whether a `bd` is on the PATH it sees. */
function run(dir, args, { bd = false, vars = {} } = {}) {
	const env = { ...process.env, PATH: bd ? BD_PATH : NO_BD_PATH };
	for (const k of ['HOOK_RECEIPTS_CUTOFF', 'PUBLISHED_REF', 'E2E_DEFAULT_PORT']) delete env[k];
	Object.assign(env, vars);
	return spawnSync(process.execPath, [CLI, 'init', ...args], { cwd: dir, encoding: 'utf8', env });
}

/** `--plan-json`: stdout must parse whole, as one object, and say nothing on stderr. */
function plan(dir, args = [], o) {
	const r = run(dir, ['--plan-json', ...args], o);
	let json;
	assert.doesNotThrow(() => {
		json = JSON.parse(r.stdout);
	}, `stdout is one JSON object:\n${r.stdout}\n${r.stderr}`);
	return { status: r.status, json, stderr: r.stderr, stdout: r.stdout };
}

/** Every file and directory under `dir`, .git/hooks included and the rest of .git left out, with each file's text. */
function snapshot(dir, sub = '') {
	const out = {};
	for (const e of readdirSync(join(dir, sub), { withFileTypes: true })) {
		const rel = sub ? `${sub}/${e.name}` : e.name;
		if (e.name === '.git' && !sub) {
			for (const h of existsSync(join(dir, '.git/hooks')) ? readdirSync(join(dir, '.git/hooks')) : []) out[`.git/hooks/${h}`] = true;
			continue;
		}
		if (e.isDirectory()) Object.assign(out, { [`${rel}/`]: true }, snapshot(dir, rel));
		else out[rel] = readFileSync(join(dir, rel), 'utf8');
	}
	return out;
}

/** The lines of one indented block of the text report: the heading `title`, then each line indented under it. */
function block(text, title) {
	const lines = text.split('\n');
	const at = lines.findIndex((l) => l.trim() === title || l.trim().startsWith(title));
	if (at < 0) return [];
	const out = [];
	for (const l of lines.slice(at + 1)) {
		// An entry that spans lines (a host-file entry with several values) continues on lines indented deeper, as written.
		if (/^ {5,}\S/.test(l) && out.length) out[out.length - 1] += `\n${l}`;
		else if (/^ {4}\S/.test(l)) out.push(l.slice(4));
		else break;
	}
	return out;
}

const KEYS = ['schema', 'source', 'packageManager', 'detected', 'layers', 'inferred', 'hostChoices', 'missingPackages', 'hostFiles', 'gates'];

test('shape: schema 3 and every required key, on a bare host', () => {
	const { dir } = SHAPES.bare();
	const { status, json } = plan(dir);
	assert.equal(status, 0);
	assert.equal(json.schema, 3);
	for (const k of KEYS) assert.ok(k in json, `key ${k}`);
	assert.equal(json.refusal, undefined);

	assert.equal(typeof json.source.version, 'string');
	assert.ok('sha' in json.source && 'uncommitted' in json.source && 'reason' in json.source);
	assert.match(json.source.line, /^source: repo-gates /);

	assert.deepEqual(json.packageManager, { name: 'npm', lockfile: null, exec: 'npx', run: 'npm run', lockfiles: [], managers: [], declared: null, yarnPnp: false });
	assert.equal(json.detected.playwright, false);
	assert.equal(json.detected.bd, false);
	assert.equal(json.detected.vitest, false);
	for (const v of Object.values(json.detected)) assert.ok(['boolean', 'string', 'object'].includes(typeof v));

	assert.deepEqual(Object.keys(json.layers), ['lanes', 'board', 'ai', 'drift', 'docledger']);
	for (const [name, flag] of [
		['lanes', '--with-lanes'],
		['board', '--with-board'],
		['ai', '--with-ai'],
		['drift', '--with-drift'],
		['docledger', '--with-docledger'],
	]) {
		const l = json.layers[name];
		assert.equal(l.flag, flag);
		assert.equal(l.on, false, `${name} is off with no flag`);
		assert.equal(typeof l.onDisk.found, 'boolean');
		assert.equal(typeof l.onDisk.marker, 'string');
		assert.equal(typeof l.prerequisites.met, 'boolean');
		assert.ok(Array.isArray(l.partsLeftOut));
	}
	assert.equal(json.layers.board.prerequisites.met, false);
	assert.match(json.layers.board.prerequisites.reason, /`bd` is not on the PATH/);
	assert.equal(json.layers.ai.prerequisites.met, true);
	assert.equal(json.layers.ai.prerequisites.reason, null);

	assert.ok(json.gates.length >= 1);
	for (const g of json.gates) assert.ok(typeof g.name === 'string' && typeof g.cmd === 'string');
	assert.ok(json.gates.some((g) => g.name === 'ci-skips'));
	assert.ok(json.hostFiles.some((h) => h.file === 'package.json' && h.status === 'edit'));

	// A bare host has no lefthook: the hooks are inert until it is a dependency.
	const lefthook = json.missingPackages.find((m) => m.part === 'hooks');
	assert.deepEqual(lefthook.packages, ['lefthook']);
	assert.equal(lefthook.command, 'npm i -D lefthook');
});

test('shape: a Playwright host says what --with-lanes leaves out when it is absent, and nothing when present', () => {
	const bare = plan(SHAPES.bare().dir).json;
	assert.equal(bare.layers.lanes.prerequisites.met, false);
	assert.match(bare.layers.lanes.prerequisites.reason, /Playwright/);
	assert.ok(bare.layers.lanes.partsLeftOut.includes('scripts/e2e-full.sh'));

	const { dir } = SHAPES.playwright();
	const { json } = plan(dir, ['--with-lanes']);
	assert.equal(json.detected.playwright, true);
	assert.equal(json.layers.lanes.on, true);
	assert.equal(json.layers.lanes.prerequisites.met, true);
	assert.deepEqual(json.layers.lanes.partsLeftOut, []);
	assert.ok(json.gates.some((g) => g.name === 'e2e-freshness'));
});

test('shape: a bd host meets the board prerequisite, and --with-board turns the layer on', () => {
	const { dir, bd } = SHAPES.bd();
	const off = plan(dir, [], { bd }).json;
	assert.equal(off.detected.bd, true);
	assert.equal(off.detected.beads, true);
	assert.equal(off.layers.board.prerequisites.met, true);
	assert.equal(off.layers.board.on, false);
	const on = plan(dir, ['--with-board'], { bd }).json;
	assert.equal(on.layers.board.on, true);
	assert.ok(on.gates.some((g) => g.name === 'board-sync'));
});

test('shape: oxlint without @oxlint/plugins is a missing package with the exact command', () => {
	const { dir } = SHAPES['oxlint without its plugin']();
	const { json } = plan(dir);
	assert.equal(json.detected.oxlint, true);
	const m = json.missingPackages.find((x) => x.part === 'slop-gate');
	assert.deepEqual(m.packages, ['@oxlint/plugins']);
	assert.equal(m.command, 'npm i -D --save-exact @oxlint/plugins@1.82.0');
	assert.ok(!json.gates.some((g) => g.name === 'slop-check'));
});

test('shape: --with-drift on a host without vitest and with typescript but no lefthook entry lists vitest', () => {
	const { dir } = SHAPES['no vitest']();
	const { json } = plan(dir, ['--with-drift']);
	assert.equal(json.layers.drift.on, true);
	assert.equal(json.layers.drift.prerequisites.met, false);
	assert.match(json.layers.drift.prerequisites.reason, /vitest/);
	const m = json.missingPackages.find((x) => x.part === 'drift' && x.packages.includes('vitest'));
	assert.equal(m.command, 'npm i -D vitest');
	// lefthook is a dependency here: no hooks entry.
	assert.equal(
		json.missingPackages.find((x) => x.part === 'hooks'),
		undefined,
	);
});

test('shape: --with-drift without the oxc-parser package names it, exact, with the gates it leaves out', () => {
	const { dir } = SHAPES.bare();
	const { json } = plan(dir, ['--with-drift']);
	const m = json.missingPackages.find((x) => x.part === 'drift' && x.packages.includes('oxc-parser'));
	assert.equal(m.command, `npm i -D --save-exact oxc-parser@${OXC_PARSER}`);
	assert.equal(json.detected.oxcParser, false);
	assert.deepEqual(json.layers.drift.partsLeftOut, ['mirrors', 'test-clones', 'type-laundering']);
});

test('the package manager names its lockfile, exec prefix and run prefix', () => {
	const dir = host();
	writeFileSync(join(dir, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-q', '-m', 'lock');
	const { json } = plan(dir);
	assert.deepEqual(json.packageManager, {
		name: 'pnpm',
		lockfile: 'pnpm-lock.yaml',
		exec: 'pnpm exec',
		run: 'pnpm run',
		lockfiles: ['pnpm-lock.yaml'],
		managers: ['pnpm'],
		declared: null,
		yarnPnp: false,
	});
	// pnpm needs the workspace file first or `pnpm add -D lefthook` exits 1.
	const m = json.missingPackages.find((x) => x.part === 'hooks');
	assert.equal(m.command, 'pnpm add -D lefthook');
	assert.equal(m.before.file, 'pnpm-workspace.yaml');
});

// --------------------------------------------------- agreement with --dry-run ---

/** Gate rows, host-file lines and layer lines of the text report. */
function reportOf(text) {
	return {
		gates: block(text, 'gate set').map((l) => {
			const [, name, cmd] = /^(\S+)\s+(.*)$/.exec(l);
			return { name, cmd };
		}),
		hostFiles: block(text, 'host files:'),
		layers: block(text, 'layers:'),
	};
}

for (const [shape, make] of Object.entries(SHAPES)) {
	test(`agrees with --dry-run, same flags: ${shape}`, () => {
		for (const flags of [[], ['--all'], ['--with-lanes', '--with-ai', '--with-drift']]) {
			const { dir, bd } = make();
			const dry = run(dir, ['--dry-run', ...flags], { bd });
			const json = plan(dir, flags, { bd });
			// A refusal (--all on a host whose layers cannot all come) must be one in both.
			if (dry.status !== 0) {
				assert.equal(json.status, 1, shape + flags);
				assert.ok(json.json.refusal);
				continue;
			}
			assert.equal(json.status, 0, json.stdout);
			const want = reportOf(dry.stdout);
			assert.deepEqual(json.json.gates, want.gates, `gate rows, ${flags}`);
			assert.deepEqual(
				json.json.hostFiles.map((h) => h.line),
				want.hostFiles,
				`host-file lines, ${flags}`,
			);
			const layerLines = ['lanes', 'board', 'ai', 'docledger'].map((k) => json.json.layers[k].line);
			assert.deepEqual(want.layers, ['core: installed', ...layerLines], `layers, ${flags}`);
			assert.equal(
				json.json.source.line,
				dry.stdout.split('\n').find((l) => l.startsWith('source:')),
			);
			assert.equal(json.json.packageManager.name, /manager\s+(\S+)/.exec(dry.stdout)[1]);
			const detected = /detected\s+(.*)/.exec(dry.stdout)[1];
			const names = detected === 'nothing' ? [] : detected.split(', ');
			for (const n of names) assert.equal(json.json.detected[n], true, `detected ${n}`);
		}
	});
}

// ----------------------------------------------------- nothing written, refusal ---

test('writes nothing: the tree, the git hooks and git status are as they were, with every layer asked for', () => {
	const { dir, bd } = SHAPES.bd();
	const before = snapshot(dir);
	const { status, json } = plan(dir, ['--all', '--with-drift', '--force'], { bd });
	assert.equal(status, 0);
	assert.equal(json.layers.board.on, true);
	assert.deepEqual(snapshot(dir), before);
	assert.equal(git(dir, 'status', '--porcelain'), '');
});

test('a refusal is JSON with a `refusal` key and exit 1, and writes nothing', () => {
	const { dir } = SHAPES.bare();
	const before = snapshot(dir);
	const { status, json, stderr } = plan(dir, ['--with-board']);
	assert.equal(status, 1);
	assert.equal(json.schema, 3);
	assert.equal(typeof json.refusal.code, 'string');
	assert.match(json.refusal.message, /--with-board: `bd` is not on the PATH/);
	assert.equal(stderr, '');
	assert.equal(json.gates, undefined, 'a refusal carries no plan');
	assert.deepEqual(snapshot(dir), before);

	// The same flags without --plan-json refuse on stderr, as they always did.
	const text = run(dir, ['--with-board']);
	assert.equal(text.status, 1);
	assert.match(text.stderr, /--with-board: `bd` is not on the PATH/);
	assert.equal(text.stdout, '');
});

test('a refusal is told from a crash: a contradiction and a host with no package.json both answer in JSON', () => {
	const contra = plan(SHAPES.bare().dir, ['--with-ai', '--no-ai']);
	assert.equal(contra.status, 1);
	assert.match(contra.json.refusal.message, /contradict/);

	const empty = mkdtempSync(join(tmpdir(), 'repo-gates-planjson-nopkg-'));
	git(empty, 'init', '-q');
	const nopkg = plan(empty);
	assert.equal(nopkg.status, 1);
	assert.match(nopkg.json.refusal.message, /no package\.json/);
	assert.notEqual(nopkg.json.refusal.code, contra.json.refusal.code);
});

// ------------------------------------------------------------ fix round 1 ---

test('ai without the lanes parts names the lane-first-guard hook it leaves out; with them, nothing', () => {
	const { dir } = SHAPES.bare();
	const without = plan(dir, ['--with-ai']).json;
	assert.equal(without.layers.ai.on, true);
	assert.deepEqual(without.layers.ai.partsLeftOut, ['scripts/hooks/lane-first-guard.mjs']);
	assert.ok(
		without.notes.some((n) => n.includes('lane-first-guard was NOT installed')),
		'the note says the same',
	);
	assert.deepEqual(plan(dir, ['--with-ai', '--with-lanes']).json.layers.ai.partsLeftOut, []);
	assert.deepEqual(plan(dir).json.layers.ai.partsLeftOut, [], 'ai off: nothing is left out of it');
});

test('hooks: the owner, the action and the summary the report prints, and the receipts decision', () => {
	// A bare host: lefthook is not a dependency, nothing installs, receipts are off and say why.
	const bare = plan(SHAPES.bare().dir).json;
	assert.equal(bare.hooks.owner, 'default');
	assert.equal(bare.hooks.action, 'none');
	assert.equal(typeof bare.hooks.summary, 'string');
	assert.deepEqual(bare.hooks.receipts, { on: false, reason: 'lefthook-not-dependency', cutoff: null, publishedRef: null });

	// lefthook a dependency: hooks install, receipts are on, the cutoff is derived (null) and the ref is the default.
	const lh = plan(host({ pkg: { devDependencies: { lefthook: '2.1.12' } } })).json;
	assert.equal(lh.hooks.action, 'lefthook-install');
	assert.deepEqual(lh.hooks.receipts, { on: true, reason: null, cutoff: null, publishedRef: 'origin/main' });

	// --no-lefthook: receipts off, because of the flag.
	const no = plan(host({ pkg: { devDependencies: { lefthook: '2.1.12' } } }), ['--no-lefthook']).json;
	assert.equal(no.hooks.receipts.on, false);
	assert.equal(no.hooks.receipts.reason, 'no-lefthook-flag');

	// A lefthook.yml with its own commit-msg block: receipts off, because of that block.
	const own = host({ pkg: { devDependencies: { lefthook: '2.1.12' } } });
	writeFileSync(join(own, 'lefthook.yml'), 'commit-msg:\n  commands:\n    mine:\n      run: echo hi\n');
	git(own, 'add', '-A');
	git(own, 'commit', '-q', '-m', 'own lefthook.yml');
	assert.equal(plan(own).json.hooks.receipts.reason, 'commit-msg-block');

	// A pinned cutoff is carried, as the gate will hold it.
	const sha = git(own, 'rev-parse', 'HEAD');
	const pinned = host({ pkg: { devDependencies: { lefthook: '2.1.12' } } });
	const head = git(pinned, 'rev-parse', 'HEAD');
	const r = plan(pinned, [], { vars: { HOOK_RECEIPTS_CUTOFF: head, PUBLISHED_REF: 'origin/trunk' } }).json.hooks.receipts;
	assert.deepEqual(r, { on: true, reason: null, cutoff: head, publishedRef: 'origin/trunk' });
	assert.notEqual(sha, head);
});

test('hooks: bd owning the hooks is reported as the owner, with its layout', () => {
	const dir = host({ pkg: { devDependencies: { lefthook: '2.1.12' } } });
	for (const hook of ['post-checkout', 'post-merge', 'pre-commit', 'pre-push', 'prepare-commit-msg']) {
		const body = `#!/usr/bin/env sh\n# --- BEGIN BEADS INTEGRATION v1.3.4 ---\n# This section is managed by beads. Do not remove these markers.\nif command -v bd >/dev/null 2>&1; then\n  bd hooks run ${hook} "$@"\nfi\n# --- END BEADS INTEGRATION v1.3.4 ---\n`;
		writeFileSync(join(dir, '.git/hooks', hook), body);
		chmodSync(join(dir, '.git/hooks', hook), 0o755);
	}
	const { json } = plan(dir);
	assert.equal(json.hooks.owner, 'bd');
	assert.equal(json.hooks.action, 'bd-chain');
	assert.equal(json.hooks.layout, 'default');
});

test('hooks: the summary is the one the --dry-run report prints', () => {
	for (const make of Object.values(SHAPES)) {
		const { dir, bd } = make();
		const dry = run(dir, ['--dry-run'], { bd });
		assert.equal(plan(dir, [], { bd }).json.hooks.summary, /^ {2}hooks {8}(.*)$/m.exec(dry.stdout)[1]);
	}
});

test('pnpm ignored builds with lefthook already a dependency: a host-file note row for pnpm-workspace.yaml', () => {
	const dir = host({ pkg: { devDependencies: { lefthook: '2.1.12' } } });
	writeFileSync(join(dir, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-q', '-m', 'lock');
	const { json } = plan(dir);
	const row = json.hostFiles.find((h) => h.file === 'pnpm-workspace.yaml');
	assert.equal(row.status, 'note');
	assert.match(row.entry, /allowBuilds/);
	assert.match(row.entry, /lefthook: false/);
	assert.equal(typeof row.reason, 'string');
	assert.match(row.line, /^pnpm-workspace\.yaml: NOT edited \(/);
	assert.deepEqual(
		json.missingPackages.map((m) => m.part),
		['lint', 'slop-gate', 'format', 'lanes'],
		'no lefthook is missing, so the workspace entry is not a missing package: the linter, formatter and Playwright rows are',
	);
	// Once the file allows it, the row is gone.
	writeFileSync(join(dir, 'pnpm-workspace.yaml'), 'allowBuilds:\n  lefthook: false\n');
	assert.equal(
		plan(dir).json.hostFiles.find((h) => h.file === 'pnpm-workspace.yaml'),
		undefined,
	);
	// And where lefthook is not a dependency the workspace entry is `before` of the missing package, not a row.
	const bare = host();
	writeFileSync(join(bare, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n');
	assert.equal(
		plan(bare).json.hostFiles.find((h) => h.file === 'pnpm-workspace.yaml'),
		undefined,
	);
});

test('node-types: a TypeScript host without node types is told @types/node, with the files that need it', () => {
	const dir = host({ pkg: { devDependencies: { typescript: '5.9.3', vitest: '5.0.0', lefthook: '2.1.12' } } });
	const { json } = plan(dir);
	const m = json.missingPackages.find((x) => x.part === 'node-types');
	assert.deepEqual(m.packages, ['@types/node']);
	assert.equal(m.command, 'npm i -D @types/node');
	assert.ok(m.files.includes('tests/helpers/temp-dir.ts'), JSON.stringify(m.files));
	// With node types declared the entry is gone.
	const typed = host({ pkg: { devDependencies: { typescript: '5.9.3', vitest: '5.0.0', lefthook: '2.1.12', '@types/node': '26.5.0' } } });
	assert.equal(
		plan(typed).json.missingPackages.find((x) => x.part === 'node-types'),
		undefined,
	);
});

test('every refusal code answers in JSON with exit 1 and NOTHING on stderr, and git keeps its own stderr line without --plan-json', () => {
	const noGit = mkdtempSync(join(tmpdir(), 'repo-gates-planjson-nogit-'));
	const noPkg = mkdtempSync(join(tmpdir(), 'repo-gates-planjson-nopkg-'));
	git(noPkg, 'init', '-q');
	const badPkg = host();
	writeFileSync(join(badPkg, 'package.json'), '{ not json');
	const husky = host({ pkg: { devDependencies: { lefthook: '2.1.12' } } });
	git(husky, 'config', 'core.hooksPath', '.husky/_');
	const badSettings = host();
	mkdirSync(join(badSettings, '.claude'));
	writeFileSync(join(badSettings, '.claude/settings.json'), '{ "hooks": { "PreToolUse": 5 } }');
	const pw = host({ pkg: { devDependencies: { '@playwright/test': '1.63.0' } } });
	const cases = {
		'not-a-git-repository': [noGit, [], {}],
		'no-package-json': [noPkg, [], {}],
		'host-unreadable': [badPkg, [], {}],
		'ai-contradiction': [host(), ['--with-ai', '--no-ai'], {}],
		'board-prerequisite': [host(), ['--with-board'], {}],
		'hooks-owner': [husky, [], {}],
		'settings-not-mergeable': [badSettings, ['--with-ai'], {}],
		'hook-receipts-cutoff': [host({ pkg: { devDependencies: { lefthook: '2.1.12' } } }), [], { HOOK_RECEIPTS_CUTOFF: 'no-such-ref' }],
		'e2e-port': [pw, ['--with-lanes'], { E2E_DEFAULT_PORT: 'abc' }],
	};
	for (const [code, [dir, flags, vars]] of Object.entries(cases)) {
		const r = plan(dir, flags, { vars });
		assert.equal(r.status, 1, code);
		assert.equal(r.json.refusal.code, code);
		assert.equal(r.stderr, '', `${code}: stderr is empty`);
		// Without --plan-json the refusal is as it was: on stderr, nothing on stdout.
		const text = run(dir, flags, { vars });
		assert.equal(text.status, 1, code);
		assert.equal(text.stdout, '', code);
		assert.ok(text.stderr.trim().length > 0, `${code}: the text mode still says why`);
	}
	assert.match(run(noGit, []).stderr, /not a git repository/);
});

// ---- the linter and formatter offered to a host without one (lib/plan.js lintFormatRows; owner ruling 2026-12-06) ----

test('a host with no linter is offered oxlint (and the anti-slop package after it), a host with no formatter oxfmt; each row on its own', () => {
	const ids = (pkg) =>
		plan(host({ pkg: { devDependencies: pkg } }))
			.json.missingPackages.map((m) => m.id)
			.filter((id) => ['oxlint', '@oxlint/plugins', 'oxfmt'].includes(id));
	assert.deepEqual(ids({}), ['oxlint', '@oxlint/plugins', 'oxfmt'], 'nothing lints or formats: both offered');
	assert.deepEqual(ids({ prettier: '3.10.1' }), ['oxlint', '@oxlint/plugins'], 'prettier formats: only the linter');
	assert.deepEqual(ids({ '@biomejs/biome': '2.5.12' }), [], 'biome lints and formats');
	// eslint may format through a plugin detection cannot see: a second formatter beside it would undo its layout.
	assert.deepEqual(ids({ eslint: '9.0.0' }), [], 'eslint: no linter row, and no oxfmt row');
	// oxlint already there: the existing exact-version @oxlint/plugins row (lib/oxlint.js), not the `after` one.
	const ox = plan(host({ pkg: { devDependencies: { oxlint: '1.82.0' } } })).json.missingPackages;
	assert.deepEqual(
		ox.filter((m) => m.packages[0] === '@oxlint/plugins').map((m) => [m.command, m.after]),
		[['npm i -D --save-exact @oxlint/plugins@1.82.0', undefined]],
	);
	assert.equal(
		ox.find((m) => m.id === 'oxlint'),
		undefined,
	);
});

test('the oxlint and oxfmt rows: the command, what they bring back, the fix pass; the plugin row waits for oxlint', () => {
	const rows = plan(host()).json.missingPackages;
	const by = (id) => rows.find((m) => m.id === id);
	assert.deepEqual(
		{ ...by('oxlint') },
		{
			id: 'oxlint',
			part: 'lint',
			packages: ['oxlint'],
			command: 'npm i -D oxlint',
			leaves: ['the oxlint gate', 'the pre-commit oxlint fixer', 'the pre-merge-commit lint job'],
			fix: 'npx oxlint --fix',
			layers: [],
		},
	);
	assert.deepEqual(by('oxfmt').fix, 'npx oxfmt --write .');
	assert.deepEqual(by('oxfmt').layers, []);
	assert.equal(by('@oxlint/plugins').command, null, "its version must equal oxlint's, unknown before oxlint is installed");
	assert.equal(by('@oxlint/plugins').after, 'oxlint');
	// Inferred mode installs nothing: every one of them is `skip` there.
	const inferred = plan(host()).json.inferred.packages.filter((p) => ['oxlint', '@oxlint/plugins', 'oxfmt'].includes(p.id));
	assert.deepEqual(
		inferred.map((p) => p.answer),
		['skip', 'skip', 'skip'],
	);
});

test('every missing-package row names the layers that bring it ([] for core), so one plan with every layer on can be asked at once', () => {
	const dir = host({ pkg: { devDependencies: { typescript: '5.9.3' } } });
	writeFileSync(join(dir, 'tsconfig.json'), '{}\n');
	const { json } = plan(dir, ['--with-lanes', '--with-drift']);
	for (const m of json.missingPackages) assert.ok(Array.isArray(m.layers), `${m.id} has layers`);
	const layersOf = (id) => json.missingPackages.find((m) => m.id === id)?.layers;
	assert.deepEqual(layersOf('vitest'), ['drift']);
	assert.deepEqual(layersOf('@playwright/test'), ['lanes']);
	assert.deepEqual(layersOf('lefthook'), []);
	assert.deepEqual(layersOf('oxlint'), []);
	// Only drift's test imports node: modules here (no vitest, so no core helper; no Playwright, so no e2e file).
	assert.deepEqual(layersOf('@types/node'), ['drift']);
	assert.equal(json.missingPackages.filter((m) => m.id === 'vitest').length, 1, 'one vitest row, not one per mention');
});
