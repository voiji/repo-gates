// The setup skill infers a plan from the repository, or lets the owner pick each option, and records the
// choices. The inference lives in lib/infer.js and is read through `init --plan-json`; the skill only shows it.
// So this file holds three things: the inference itself (each host shape, and the flag list it hands the
// installer, run through --dry-run), the Playwright missing-package row and the host's `.repo-gates.json`, and
// the skill's prose against the object it reads.
//
// Every host is a scratch git repository under mktemp. Playwright and bd are DETECTED, never run (a dependency in
// package.json; a stub `bd` first on PATH plus an empty .beads directory), as in planjson.test.js.
import './lib/home.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { LAYER_FLAGS } from '../lib/layers.js';
import { boardFor } from '../lib/plan.js';
import { PACKAGE_ANSWERS } from '../lib/infer.js';
import { PMS } from '../lib/plan.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLI = join(ROOT, 'bin', 'repo-gates.js');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

const NO_BD_PATH = (process.env.PATH ?? '')
	.split(delimiter)
	.filter((d) => d && !existsSync(join(d, 'bd')))
	.join(delimiter);
const BD_PATH = (() => {
	const dir = mkdtempSync(join(tmpdir(), 'rg-pick-bd-'));
	writeFileSync(join(dir, 'bd'), '#!/bin/sh\nexit 0\n');
	chmodSync(join(dir, 'bd'), 0o755);
	return `${dir}${delimiter}${NO_BD_PATH}`;
})();

/** A one-commit JS repo. `pkg` merges over a bare package.json; `files` maps a path to its text ('' for a marker); `lock` names the lockfile. */
function host({ pkg = {}, files = {}, lock = null } = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-choices-'));
	const body = { name: 'fx', version: '1.0.0', scripts: { test: 'echo ok' }, ...pkg };
	writeFileSync(join(dir, 'package.json'), JSON.stringify(body, null, 2));
	writeFileSync(join(dir, '.gitignore'), 'node_modules\n');
	if (lock) writeFileSync(join(dir, lock), '');
	for (const [f, text] of Object.entries(files)) {
		mkdirSync(dirname(join(dir, f)), { recursive: true });
		writeFileSync(join(dir, f), text);
	}
	git(dir, 'init', '-q', '-b', 'main');
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-q', '-m', 'before the install');
	return dir;
}

function run(dir, args, { bd = false } = {}) {
	const env = { ...process.env, PATH: bd ? BD_PATH : NO_BD_PATH };
	for (const k of ['HOOK_RECEIPTS_CUTOFF', 'PUBLISHED_REF', 'E2E_DEFAULT_PORT']) delete env[k];
	return spawnSync(process.execPath, [CLI, 'init', ...args], { cwd: dir, encoding: 'utf8', env });
}

function plan(dir, args = [], o) {
	const r = run(dir, ['--plan-json', ...args], o);
	let json;
	assert.doesNotThrow(() => {
		json = JSON.parse(r.stdout);
	}, `stdout is one JSON object:\n${r.stdout}\n${r.stderr}`);
	return { status: r.status, json, stderr: r.stderr };
}

const PW = { devDependencies: { '@playwright/test': '1.63.0' } };
const VT = { devDependencies: { vitest: '5.0.0' } };

/** Host shapes: the host, whether a `bd` is on PATH, and the layers inferred on with the evidence that decided each. */
const SHAPES = {
	bare: { make: () => host(), bd: false, on: {}, off: ['lanes', 'board', 'ai', 'drift', 'docledger'] },
	playwright: { make: () => host({ pkg: PW }), bd: false, on: { lanes: '@playwright/test dependency' } },
	'playwright config file': { make: () => host({ files: { 'playwright.config.ts': 'export default {};\n' } }), bd: false, on: { lanes: 'playwright.config.ts' } },
	'oxlint without its plugin': { make: () => host({ pkg: { devDependencies: { oxlint: '1.82.0' } } }), bd: false, on: {} },
	'no vitest': { make: () => host({ pkg: { devDependencies: { lefthook: '2.1.12', typescript: '5.9.3' } } }), bd: false, on: {} },
	bd: { make: () => host({ files: { '.beads/.keep': '' } }), bd: true, on: { board: '.beads/' } },
	'.beads without bd': { make: () => host({ files: { '.beads/.keep': '' } }), bd: false, on: {}, off: ['board'] },
	'CLAUDE.md': { make: () => host({ files: { 'CLAUDE.md': '# host\n' } }), bd: false, on: { ai: 'CLAUDE.md' } },
	'.claude directory': { make: () => host({ files: { '.claude/settings.json': '{}\n' } }), bd: false, on: { ai: '.claude/' } },
	vitest: { make: () => host({ pkg: VT }), bd: false, on: { drift: 'vitest dependency' } },
	'vitest config file': { make: () => host({ files: { 'vitest.config.ts': 'export default {};\n' } }), bd: false, on: { drift: 'vitest.config.ts' } },
	'every layer on disk': {
		make: () => host({ files: { '.beads/.keep': '', 'scripts/e2e-lease.sh': '', 'scripts/board-sync.mjs': '', '.claude/skills/earn-the-green/SKILL.md': '', 'tests/drift-referents.test.ts': '' } }),
		bd: true,
		on: { lanes: 'scripts/e2e-lease.sh', board: 'scripts/board-sync.mjs', ai: '.claude/skills/earn-the-green/SKILL.md', drift: 'tests/drift-referents.test.ts' },
	},
};

const LAYERS = Object.keys(LAYER_FLAGS);

for (const [name, shape] of Object.entries(SHAPES)) {
	test(`inferred plan, ${name}: each layer on or off with the evidence that decided it`, () => {
		const { json, status } = plan(shape.make(), [], { bd: shape.bd });
		assert.equal(status, 0);
		assert.equal(json.schema, 3);
		assert.deepEqual(Object.keys(json.inferred), [...LAYERS, 'packages', 'flags'], 'each layer, then packages and flags');
		for (const layer of LAYERS) {
			const got = json.inferred[layer];
			assert.equal(typeof got.evidence, 'string', `${layer}: evidence is a sentence or a path`);
			assert.ok(got.evidence.length > 0);
			if (layer in shape.on) {
				assert.equal(got.on, true, `${layer} is on`);
				assert.equal(got.evidence, shape.on[layer]);
			} else {
				assert.equal(got.on, false, `${layer} is off`);
			}
		}
		assert.deepEqual(
			json.inferred.flags,
			LAYERS.filter((l) => json.inferred[l].on).map((l) => LAYER_FLAGS[l]),
		);
	});

	test(`inferred.flags through --dry-run give the layers inferred names, ${name}`, () => {
		const dir = shape.make();
		const { json } = plan(dir, [], { bd: shape.bd });
		const flags = json.inferred.flags;
		const dry = run(dir, ['--dry-run', ...flags], { bd: shape.bd });
		assert.equal(dry.status, 0, `${dry.stdout}${dry.stderr}`);
		const line = (prefix) =>
			dry.stdout
				.split('\n')
				.find((l) => l.trim().startsWith(prefix))
				?.trim() ?? '';
		const onInReport = {
			lanes: /^lanes-e2e: (installed|kept)/.test(line('lanes-e2e:')),
			board: /^board: (installed|kept)/.test(line('board:')),
			ai: /^ai: (installed|kept)/.test(line('ai:')),
			// drift has no layer line: its guard test is written, or kept ("exists"), only when the layer is on.
			drift: dry.stdout.includes('tests/drift-referents.test.ts'),
			docledger: /^docledger: (installed|kept)/.test(line('docledger:')),
		};
		for (const layer of LAYERS) assert.equal(onInReport[layer], json.inferred[layer].on, `${layer}: --dry-run on ${flags.join(' ') || '(no flag)'}`);
		// The same flags, as a plan: the resolved layers are the inferred ones.
		const again = plan(dir, flags, { bd: shape.bd }).json;
		for (const layer of LAYERS) assert.equal(again.layers[layer].on, json.inferred[layer].on, `${layer} in --plan-json`);
	});
}

test('nothing is inferred on whose prerequisite is not met: a .beads directory without bd leaves board off and says why', () => {
	const { json } = plan(SHAPES['.beads without bd'].make());
	assert.equal(json.inferred.board.on, false);
	assert.match(json.inferred.board.evidence, /`bd` is not on the PATH/);
	assert.ok(!json.inferred.flags.includes('--with-board'));
});

test('the shapes of test/planjson.test.js are all here, read from that file, so a new shape there is one here', () => {
	const theirs = [...readFileSync(join(ROOT, 'test', 'planjson.test.js'), 'utf8').matchAll(/^\t(?:'([^']+)'|(\w+)): \(\) => \(\{ dir:/gm)].map((m) => m[1] ?? m[2]);
	assert.ok(theirs.length >= 5, `read ${theirs}`);
	const mine = Object.keys(SHAPES);
	for (const name of theirs) assert.ok(mine.includes(name) || mine.includes(name.replace(/^bd$/, bd)), `planjson.test.js shape \`${name}\` has no counterpart: ${mine}`);
});

test('a host answer of on for the board where its prerequisite fails is not inferred on (the installer would refuse it), and the flags run clean; lanes and drift answers stand', () => {
	const dir = withChoices({ layers: { board: 'on', lanes: 'on', drift: 'on' } });
	const { json } = plan(dir);
	assert.equal(json.inferred.board.on, false);
	assert.match(json.inferred.board.evidence, /\.repo-gates\.json says on, but `bd` is not on the PATH/);
	assert.deepEqual([json.inferred.lanes.on, json.inferred.drift.on], [true, true]);
	assert.deepEqual(json.inferred.flags, ['--with-lanes', '--with-drift']);
	const dry = run(dir, ['--dry-run', ...json.inferred.flags]);
	assert.equal(dry.status, 0, dry.stderr);
	// With bd and .beads the same answer is honoured.
	const ok = withChoices({ layers: { board: 'on' } }, { files: { '.beads/.keep': '' } });
	const on = plan(ok, [], { bd: true }).json;
	assert.deepEqual([on.inferred.board.on, on.inferred.board.evidence], [true, '.repo-gates.json']);
	assert.equal(run(ok, ['--dry-run', ...on.inferred.flags], { bd: true }).status, 0);
});

test('a board kept from disk whose prerequisite fails stays on, without its flag (the flag would be a refusal)', () => {
	const dir = host({ files: { 'scripts/board-sync.mjs': '' } });
	const { json } = plan(dir, [], { bd: true });
	assert.equal(json.layers.board.prerequisites.met, false);
	assert.deepEqual([json.inferred.board.on, json.inferred.board.evidence], [true, 'scripts/board-sync.mjs']);
	assert.ok(!json.inferred.flags.includes('--with-board'));
	const dry = run(dir, ['--dry-run', ...json.inferred.flags], { bd: true });
	assert.equal(dry.status, 0, dry.stderr);
	assert.match(dry.stdout, /board: kept, found scripts\/board-sync\.mjs/);
});

test('a host that says off for a layer already on disk is not obeyed: the installer never removes a layer, and the evidence says so', () => {
	const dir = withChoices({ layers: { ai: 'off', drift: 'off' } }, { files: { '.claude/skills/earn-the-green/SKILL.md': '', 'tests/drift-referents.test.ts': '' } });
	const { json } = plan(dir);
	assert.equal(json.inferred.ai.on, true);
	assert.match(json.inferred.ai.evidence, /not honoured/);
	// drift is never kept from disk, so there `off` holds.
	assert.deepEqual([json.inferred.drift.on, json.inferred.drift.evidence], [false, '.repo-gates.json']);
});

test('a host with a plain package.json asks for core alone: no flag, every layer off, and the evidence names the missing fact', () => {
	const { json } = plan(SHAPES.bare.make());
	assert.deepEqual(json.inferred.flags, []);
	for (const l of LAYERS) assert.equal(json.inferred[l].on, false);
	assert.match(json.inferred.lanes.evidence, /Playwright not detected/);
});

test('the inference is computed once: the object the installer builds from the same facts equals inferred', async () => {
	const { inferPlan } = await import('../lib/infer.js');
	assert.equal(typeof inferPlan, 'function');
	const { json } = plan(SHAPES.playwright.make());
	// inferPlan is pure: the same facts give the same answer twice and change nothing it was given.
	const facts = {
		d: { playwright: true, playwrightWhy: '@playwright/test dependency', vitest: false, beads: false, bd: false, claudeMd: false, claudeDir: false },
		onDisk: Object.fromEntries(LAYERS.map((l) => [l, { found: false, marker: 'x' }])),
		boardMissing: ['`bd` is not on the PATH'],
		hostChoices: null,
		missing: [],
	};
	const frozen = JSON.stringify(facts);
	const a = inferPlan(facts);
	assert.deepEqual(inferPlan(facts), a);
	assert.equal(JSON.stringify(facts), frozen);
	assert.deepEqual(a.flags, ['--with-lanes']);
	assert.deepEqual(json.inferred.flags, ['--with-lanes']);
});

// ----------------------------------------------------------- the Playwright row ---

const PM_ROWS = [
	['bun', 'bun.lock', 'bun add -D @playwright/test', 'bunx playwright install'],
	['pnpm', 'pnpm-lock.yaml', 'pnpm add -D @playwright/test', 'pnpm exec playwright install'],
	['yarn', 'yarn.lock', 'yarn add -D @playwright/test', 'yarn playwright install'],
	['npm', 'package-lock.json', 'npm i -D @playwright/test', 'npx playwright install'],
];

test('Playwright row: present without Playwright, one command per package manager, the browser step and the config note', () => {
	for (const [pm, lock, command, browsers] of PM_ROWS) {
		const { json } = plan(host({ lock }));
		assert.equal(json.packageManager.name, pm);
		const row = json.missingPackages.find((m) => m.part === 'lanes');
		assert.ok(row, `${pm}: a lanes row`);
		assert.deepEqual(row.packages, ['@playwright/test']);
		assert.equal(row.command, command, pm);
		assert.equal(row.then.command, browsers, pm);
		assert.match(row.then.note, /few hundred MB/);
		assert.match(row.needs, /Playwright config and specs/);
		assert.match(row.needs, /red-arms/);
	}
	// The PMS table is where those commands come from: no manager is missing from the rows above.
	assert.deepEqual(
		PM_ROWS.map((r) => r[0]),
		PMS.map((p) => p.name),
	);
});

test('Playwright row: parts equal what the lanes layer leaves out, and every row carries its id', () => {
	const { json } = plan(host());
	const row = json.missingPackages.find((m) => m.part === 'lanes');
	assert.deepEqual(row.leaves, json.layers.lanes.partsLeftOut);
	assert.ok(row.leaves.length > 0);
	for (const m of json.missingPackages) assert.equal(m.id, m.packages.join(' '));
	// With the layer's own flag the same parts are what --with-lanes leaves out.
	assert.deepEqual(plan(host(), ['--with-lanes']).json.layers.lanes.partsLeftOut, row.leaves);
});

test('Playwright row: absent when Playwright is detected, by dependency or by config file', () => {
	for (const make of [() => host({ pkg: PW }), () => host({ files: { 'playwright.config.js': 'module.exports = {};\n' } })]) {
		assert.equal(
			plan(make()).json.missingPackages.find((m) => m.part === 'lanes'),
			undefined,
		);
	}
});

// ----------------------------------------------------------- .repo-gates.json ---

const FILE = '.repo-gates.json';
const withChoices = (choices, o = {}) => host({ ...o, files: { ...(o.files ?? {}), [FILE]: typeof choices === 'string' ? choices : JSON.stringify(choices) } });

test('.repo-gates.json: answers override inference, hostChoices carries them and the evidence names the file', () => {
	const dir = withChoices({ layers: { lanes: 'on', drift: 'on', ai: 'off' }, packages: { '@playwright/test': 'install' } }, { files: { 'CLAUDE.md': '# host\n' }, pkg: {} });
	const { json, status } = plan(dir);
	assert.equal(status, 0);
	assert.deepEqual(json.hostChoices, { file: FILE, layers: { lanes: 'on', drift: 'on', ai: 'off' }, packages: { '@playwright/test': 'install' }, unused: [], unusedWhy: {} });
	const l = json.inferred;
	// lanes and drift are on though neither prerequisite was detected; ai is off though CLAUDE.md is there.
	assert.deepEqual([l.lanes.on, l.drift.on, l.ai.on, l.board.on], [true, true, false, false]);
	for (const k of ['lanes', 'drift', 'ai']) assert.equal(l[k].evidence, FILE);
	assert.deepEqual(json.inferred.flags, ['--with-lanes', '--with-drift']);
	const pkg = json.inferred.packages.find((p) => p.id === '@playwright/test');
	assert.deepEqual([pkg.answer, pkg.evidence], ['install', FILE]);
	// A package nobody answered is `skip`: the inferred plan never installs one.
	const hooks = json.inferred.packages.find((p) => p.id === 'lefthook');
	assert.equal(hooks.answer, 'skip');
	assert.notEqual(hooks.evidence, FILE);
	assert.deepEqual(plan(dir, json.inferred.flags).json.layers.drift.on, true);
});

test('.repo-gates.json: an answer for a package the host no longer lacks is reported as unused, not refused', () => {
	const { json, status } = plan(withChoices({ packages: { vitest: 'self', '@playwright/test': 'skip' } }));
	assert.equal(status, 0);
	assert.deepEqual(json.hostChoices.unused, ['vitest']);
	assert.deepEqual(Object.keys(json.hostChoices.unusedWhy), ['vitest']);
});

// The drift layer adds its parser by default (owner ruling 2026-12-06): the oxc-parser row is the one package inferred
// mode installs, and only where the drift layer itself is inferred on. The host can still decline it.
const parserRow = (json) => json.inferred.packages.find((p) => p.id === 'oxc-parser');

test('inferred mode answers install for the oxc-parser row when the drift layer is inferred on, and skip for every other package', () => {
	const { json, status } = plan(host({ pkg: VT }), ['--with-drift']);
	assert.equal(status, 0);
	assert.equal(json.inferred.drift.on, true);
	assert.equal(parserRow(json).answer, 'install');
	assert.match(parserRow(json).evidence, /drift layer/);
	for (const p of json.inferred.packages.filter((x) => x.id !== 'oxc-parser')) assert.equal(p.answer, 'skip', p.id);
});

test('inferred mode answers skip for the oxc-parser row when the drift layer is inferred off, and says why', () => {
	const { json } = plan(host(), ['--with-drift']);
	assert.equal(json.inferred.drift.on, false);
	assert.equal(parserRow(json).answer, 'skip');
	assert.match(parserRow(json).evidence, /drift layer is off/);
});

test('.repo-gates.json: the host can still decline the oxc-parser row', () => {
	const { json } = plan(withChoices({ packages: { 'oxc-parser': 'skip' } }, { pkg: VT }), ['--with-drift']);
	assert.deepEqual([parserRow(json).answer, parserRow(json).evidence], ['skip', FILE]);
});

test('.repo-gates.json: an answer to the old typescript drift row is unused, with a reason that names the oxc-parser row', () => {
	const { json, status } = plan(withChoices({ packages: { typescript: 'skip', vitest: 'self' } }, { pkg: VT }), ['--with-drift']);
	assert.equal(status, 0);
	// Not mapped: the answer was given for another package, and a mapped `skip` would undo the default.
	assert.equal(parserRow(json).answer, 'install');
	assert.deepEqual(json.hostChoices.unused, ['typescript', 'vitest']);
	assert.match(json.hostChoices.unusedWhy.typescript, /oxc-parser/);
	assert.match(json.hostChoices.unusedWhy.vitest, /no longer lacks/);
	assert.equal(json.hostChoices.unusedWhy.typescript.includes('\n'), false, 'one line');
});

test("inferred mode answers skip for the oxc-parser row on a Node below the parser's floor, and says so", async () => {
	const { inferPlan } = await import('../lib/infer.js');
	const { OXC_PARSER_NODE, parserNodeFor } = await import('../lib/plan.js');
	// No pin in an empty directory: the installer's Node decides, passed in so the suite need not run on that Node.
	const bare = mkdtempSync(join(tmpdir(), 'rg-nopin-'));
	const facts = (node) => ({
		d: { playwright: false, vitest: true, vitestWhy: 'vitest dependency', beads: false, bd: false, claudeMd: false, claudeDir: false, parserNode: parserNodeFor(bare, {}, node) },
		onDisk: Object.fromEntries(LAYERS.map((l) => [l, { found: false, marker: 'x' }])),
		boardMissing: ['`bd` is not on the PATH'],
		hostChoices: null,
		missing: [{ id: 'oxc-parser', part: 'drift' }],
	});
	const old = inferPlan(facts('18.20.4')).packages[0];
	assert.equal(old.answer, 'skip');
	assert.ok(old.evidence.includes('18.20.4') && old.evidence.includes(OXC_PARSER_NODE), old.evidence);
	assert.match(old.evidence, /the host pins no Node, and the installer runs on Node 18\.20\.4/);
	assert.equal(inferPlan(facts('20.19.0')).packages[0].answer, 'install');
	assert.equal(inferPlan(facts('22.11.0')).packages[0].answer, 'skip');
	assert.equal(inferPlan(facts('24.0.0')).packages[0].answer, 'install');
});

// The parser gates run on the host's Node, so the host's own pin decides, not the Node that runs the installer.
const PARSER_NOTE = /parse with `oxc-parser`, which needs Node/;
const ADDS = /The setup skill adds it with the drift layer unless the owner declines it\./;
const DOES_NOT_ADD = /The setup skill does not add it by default/;
const count = (notes, re) => notes.filter((n) => re.test(n)).length;

for (const [name, o, source] of [
	['.nvmrc', { files: { '.nvmrc': 'v18.20.4\n' } }, '.nvmrc'],
	['.node-version', { files: { '.node-version': '16\n' } }, '.node-version'],
	['.tool-versions', { files: { '.tool-versions': 'python 3.12.0\nnodejs 18.20.4\n' } }, '.tool-versions'],
	['volta.node', { pkg: { volta: { node: '18.20.4' } } }, 'package.json volta.node'],
	['engines.node, an exact version', { pkg: { engines: { node: '21.7.0' } } }, 'package.json engines.node'],
]) {
	test(`the oxc-parser row is skip on a host that pins a Node below the parser's range in ${name}, whatever Node runs the installer`, () => {
		const dir = host({ ...o, pkg: { ...(o.pkg ?? {}), devDependencies: VT.devDependencies } });
		const { status, json } = plan(dir, ['--with-drift']);
		assert.equal(status, 0);
		const row = parserRow(json);
		assert.equal(row.answer, 'skip', row.evidence);
		assert.ok(row.evidence.startsWith(`${source} pins Node`), row.evidence);
		assert.equal(count(json.notes, PARSER_NOTE), 1, json.notes.join('\n---\n'));
		assert.ok(json.notes.find((n) => PARSER_NOTE.test(n)).includes(source));
		// One message per case: the left-out note says the skill does not add the parser, and nothing says it does.
		assert.equal(count(json.notes, DOES_NOT_ADD), 1, json.notes.join('\n---\n'));
		assert.equal(count(json.notes, ADDS), 0, json.notes.join('\n---\n'));
	});
}

for (const [name, o] of [
	['an alias in .nvmrc', { files: { '.nvmrc': 'lts/*\n' } }],
	['a range in engines.node', { pkg: { engines: { node: '>=18' } } }],
	['a bare major that straddles the floor in .nvmrc', { files: { '.nvmrc': '22\n' } }],
]) {
	test(`the oxc-parser row is install on a host whose Node pin cannot be decided (${name}), with one note naming the range`, async () => {
		const { OXC_PARSER_NODE } = await import('../lib/plan.js');
		const dir = host({ ...o, pkg: { ...(o.pkg ?? {}), devDependencies: VT.devDependencies } });
		const { status, json } = plan(dir, ['--with-drift']);
		assert.equal(status, 0);
		const row = parserRow(json);
		assert.equal(row.answer, 'install', row.evidence);
		assert.ok(row.evidence.includes(OXC_PARSER_NODE), row.evidence);
		assert.equal(count(json.notes, PARSER_NOTE), 1, json.notes.join('\n---\n'));
		assert.ok(json.notes.find((n) => PARSER_NOTE.test(n)).includes(OXC_PARSER_NODE));
		assert.equal(count(json.notes, ADDS), 1, json.notes.join('\n---\n'));
		assert.equal(count(json.notes, DOES_NOT_ADD), 0, json.notes.join('\n---\n'));
	});
}

test("a host pin in the parser's range decides install even where the installer's own Node is below it", async () => {
	const { parserNodeFor } = await import('../lib/plan.js');
	const dir = mkdtempSync(join(tmpdir(), 'rg-pin-'));
	writeFileSync(join(dir, '.nvmrc'), '22.12.0\n');
	assert.deepEqual(parserNodeFor(dir, {}, '18.20.4'), { verdict: 'in', version: '22.12.0', source: '.nvmrc' });
	// The order: .nvmrc, .node-version, .tool-versions, volta.node, engines.node. The first that holds a value decides.
	const pkg = { volta: { node: '18.20.4' }, engines: { node: '18.20.4' } };
	assert.equal(parserNodeFor(dir, pkg, '18.20.4').source, '.nvmrc');
	// .nvmrc wins over .node-version when both hold a value.
	writeFileSync(join(dir, '.node-version'), '18.20.4\n');
	assert.deepEqual(parserNodeFor(dir, pkg, '18.20.4'), { verdict: 'in', version: '22.12.0', source: '.nvmrc' });
	writeFileSync(join(dir, '.nvmrc'), '\n# no version\n');
	writeFileSync(join(dir, '.node-version'), '24\n');
	assert.deepEqual(parserNodeFor(dir, pkg, '18.20.4'), { verdict: 'in', version: '24', source: '.node-version' });
	const bare = mkdtempSync(join(tmpdir(), 'rg-pin-'));
	writeFileSync(join(bare, '.tool-versions'), 'node 20.19\n');
	assert.deepEqual(parserNodeFor(bare, pkg, '18.20.4'), { verdict: 'in', version: '20.19', source: '.tool-versions' });
	assert.equal(parserNodeFor(mkdtempSync(join(tmpdir(), 'rg-pin-')), pkg, '24.0.0').source, 'package.json volta.node');
	assert.equal(parserNodeFor(mkdtempSync(join(tmpdir(), 'rg-pin-')), { engines: { node: '24.1.0' } }, '18.20.4').verdict, 'in');
	assert.deepEqual(parserNodeFor(mkdtempSync(join(tmpdir(), 'rg-pin-')), {}, '24.0.0'), { verdict: 'in', version: '24.0.0', source: null });
});

test('a host that pins no Node and runs the installer on a supported one gets install, the skill line that adds it, and no Node note', () => {
	const { status, json } = plan(host({ pkg: VT }), ['--with-drift']);
	assert.equal(status, 0);
	assert.equal(parserRow(json).answer, 'install');
	assert.equal(count(json.notes, PARSER_NOTE), 0, json.notes.join('\n---\n'));
	assert.equal(count(json.notes, ADDS), 1, json.notes.join('\n---\n'));
});

test('.repo-gates.json: no file means hostChoices is null and inference alone decides', () => {
	const { json } = plan(host({ pkg: PW }));
	assert.equal(json.hostChoices, null);
	assert.equal(json.inferred.lanes.evidence, '@playwright/test dependency');
});

test('.repo-gates.json: a file that is not JSON, or holds an unknown key or value, is a refusal with its own code, nothing on stderr and nothing written', () => {
	const cases = {
		'host-choices-unreadable': ['{ not json', /\.repo-gates\.json/],
		'host-choices-invalid#top': [{ layres: {} }, /layres/],
		'host-choices-invalid#layer': [{ layers: { lanez: 'on' } }, /lanez/],
		'host-choices-invalid#layer value': [{ layers: { lanes: 'yes' } }, /lanes/],
		'host-choices-invalid#package value': [{ packages: { vitest: 'maybe' } }, /vitest/],
		'host-choices-invalid#not an object': [[], /object/],
		'host-choices-invalid#layers not an object': [{ layers: 'on' }, /layers/],
	};
	for (const [name, [content, message]] of Object.entries(cases)) {
		const dir = withChoices(content);
		const before = git(dir, 'status', '--porcelain');
		const { json, status, stderr } = plan(dir);
		assert.equal(status, 1, name);
		assert.equal(json.refusal.code, name.split('#')[0], name);
		assert.match(json.refusal.message, message, name);
		assert.equal(stderr, '', name);
		assert.equal(json.schema, 3);
		assert.equal(git(dir, 'status', '--porcelain'), before);
	}
	assert.notEqual(plan(withChoices('{ nope')).json.refusal.code, plan(withChoices({ layres: 1 })).json.refusal.code);
});

test('.repo-gates.json: a plain install ignores it, even a bad one, and writes the same files as without it', () => {
	const bad = withChoices('{ not json');
	const dry = run(bad, ['--dry-run']);
	assert.equal(dry.status, 0, dry.stderr);
	const good = withChoices({ layers: { lanes: 'on', board: 'on', ai: 'on', drift: 'on' } });
	const bare = host();
	const layersOf = (dir) =>
		run(dir, ['--dry-run'])
			.stdout.split('\n')
			.filter((l) => /^ {4}(core|lanes-e2e|board|ai):/.test(l));
	assert.deepEqual(layersOf(good), layersOf(bare), 'answers the plain install never read');
	assert.ok(!run(good, ['--dry-run']).stdout.includes('tests/drift-referents.test.ts'));
	// The installer never writes the file, and --plan-json leaves it as it was.
	const before = readFileSync(join(good, FILE), 'utf8');
	plan(good);
	assert.equal(readFileSync(join(good, FILE), 'utf8'), before);
	assert.equal(git(good, 'status', '--porcelain'), '');
});

// ------------------------------------------------- the stack, as facts of the object ---

test('the stack the skill used to test with a node -e snippet is now facts of the object: managers, lockfiles, declared, PnP, tsconfig', () => {
	const ts = { devDependencies: { typescript: '^5.0.0' } };
	const facts = (o) => plan(host(o)).json;
	const pm = (j) => j.packageManager;
	assert.deepEqual(pm(facts({ pkg: ts, lock: 'bun.lock', files: { 'tsconfig.json': '{}' } })).managers, ['bun']);
	assert.deepEqual(pm(facts({ pkg: ts, lock: 'bun.lock', files: { 'tsconfig.json': '{}', 'yarn.lock': '' } })).managers, ['bun', 'yarn']);
	assert.deepEqual(pm(facts({ pkg: ts, lock: 'bun.lock', files: { 'bun.lockb': '' } })).lockfiles, ['bun.lock', 'bun.lockb']);
	const none = facts({ pkg: { ...ts, packageManager: 'pnpm@10.0.0' } });
	assert.deepEqual([pm(none).lockfile, pm(none).managers, pm(none).declared], [null, [], 'pnpm@10.0.0']);
	assert.equal(pm(facts({ pkg: ts })).declared, null);
	// Plug-n-Play: yarn, a .pnp file and no node_modules.
	assert.equal(pm(facts({ pkg: ts, lock: 'yarn.lock', files: { '.pnp.cjs': '' } })).yarnPnp, true);
	assert.equal(pm(facts({ pkg: ts, lock: 'yarn.lock', files: { '.pnp.loader.mjs': '' } })).yarnPnp, true);
	assert.equal(pm(facts({ pkg: ts, lock: 'yarn.lock', files: { '.pnp.cjs': '', 'node_modules/.yarn-integrity': '' } })).yarnPnp, false);
	assert.equal(pm(facts({ pkg: ts, lock: 'yarn.lock' })).yarnPnp, false);
	assert.equal(pm(facts({ pkg: ts, lock: 'package-lock.json', files: { '.pnp.cjs': '' } })).yarnPnp, false, 'not a yarn host');
	// typescript the package, and a tsconfig.json, are separate facts.
	const a = facts({ pkg: ts, lock: 'package-lock.json', files: { 'tsconfig.json': '{}' } }).detected;
	assert.deepEqual([a.typescriptPackage, a.tsconfig], [true, true]);
	const b = facts({ lock: 'package-lock.json' }).detected;
	assert.deepEqual([b.typescriptPackage, b.tsconfig, b.typescript], [false, false, false]);
	assert.deepEqual([facts({ pkg: ts, lock: 'package-lock.json' }).detected.tsconfig], [false]);
});

// ------------------------------------------------------------------ the skill ---

const SKILL_DIR = join(ROOT, 'skills', 'setup-gates');
const SKILL = readFileSync(join(SKILL_DIR, 'SKILL.md'), 'utf8');
const REFS = Object.fromEntries(readdirSync(join(SKILL_DIR, 'reference')).map((f) => [f, readFileSync(join(SKILL_DIR, 'reference', f), 'utf8')]));
const ALL = [SKILL, ...Object.values(REFS)].join('\n');
const sect = (from, to) => new RegExp(`${from}[\\s\\S]*?(?=${to})`).exec(SKILL)?.[0] ?? '';
const STEP1 = sect('## Step 1 ', '## Step 2 ');
const STEP2 = sect('## Step 2 ', '## Step 3 ');
const flat = (s) => s.replace(/\s+/g, ' ');
const spans = (s) => [...s.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]);

test('the skill names the tool that asks (AskUserQuestion) and the plain-text way elsewhere', () => {
	assert.match(STEP2, /AskUserQuestion/);
	assert.match(flat(STEP2), /(elsewhere|other (hosts|clients|agents))[^.]*plain text[^.]*(wait|answer)/i);
});

test('the one question and its two answers are in step 2, and the picked mode is one set of checkboxes over layers and packages', () => {
	const s = flat(STEP2);
	assert.match(s, /Install inferred plan/);
	assert.match(s, /Choose each option/);
	assert.match(s, /ONE AskUserQuestion call that holds every question/);
	assert.match(s, /`multiSelect` true/);
	assert.match(s, /groups of at most four/);
	assert.match(s, /two to four options/, 'the fallback for a group of one is stated');
	assert.match(s, /ticked package is `install`, an unticked one is `skip`/);
	assert.match(s, /I will do it myself/);
	assert.match(s, /skip (the )?part/i);
	assert.match(s, /"its layer is off"/);
	assert.match(s, /"needs <after>"/);
});

test('the three package answers are the ones the installer reads from .repo-gates.json', () => {
	assert.deepEqual(PACKAGE_ANSWERS, ['install', 'skip', 'self']);
	for (const a of PACKAGE_ANSWERS) assert.ok(spans(STEP2).includes(a), `step 2 names the answer \`${a}\``);
});

test('the layers the picked question offers are the layers of the object, read from a real --plan-json', () => {
	const { json } = plan(host());
	const named = LAYERS.filter((l) => new RegExp(`\`${l}\``).test(STEP2));
	assert.deepEqual(named, Object.keys(json.layers), 'step 2 names every layer the object has');
	assert.deepEqual(
		Object.keys(json.layers),
		LAYERS.filter((l) => l in json.inferred),
	);
	// And no layer name of the question is one the object lacks: the layer checkbox line lists backticked names only.
	const line = flat(STEP2).match(/1\. The layers [^.]*\./)?.[0] ?? '';
	for (const name of spans(line)) assert.ok(name in json.layers, `\`${name}\` is a layer of the object`);
	assert.ok(spans(line).length === LAYERS.length, line);
});

test('every JSON key the skill reads in steps 1 and 2 is in a real --plan-json, read from the object and not from a copied list', () => {
	const ok = plan(host({ pkg: PW })).json;
	const missing = plan(host()).json; // a host with a missing-package row
	const refusal = plan(host(), ['--with-ai', '--no-ai']).json;
	const sample = { ...ok, missingPackages: missing.missingPackages, hostChoices: plan(withChoices({ packages: { vitest: 'self' } })).json.hostChoices };
	const roots = new Set(['inferred', 'layers', 'hostChoices', 'missingPackages', 'packageManager', 'detected', 'hooks', 'refusal', 'hostFiles', 'stack']);
	const paths = [
		...new Set(
			spans(`${STEP1}\n${STEP2}`)
				.map((x) => x.replace(/\[\]/g, ''))
				.filter((s) => /^[a-zA-Z]+(\[\])?(\.(<[a-z]+>|[a-zA-Z]+(\[\])?))*$/.test(s) && roots.has(s.split(/[.[]/)[0])),
		),
	];
	assert.ok(paths.length >= 12, `read ${paths.length} key paths: ${paths}`);
	const resolve = (obj, segs) => {
		if (!segs.length) return true;
		const [seg, ...rest] = segs;
		if (Array.isArray(obj)) return obj.some((x) => resolve(x, segs));
		if (obj === null || typeof obj !== 'object') return false;
		if (/^<[a-z]+>$/.test(seg)) return Object.values(obj).some((v) => resolve(v, rest));
		return seg in obj && resolve(obj[seg], rest);
	};
	const bad = paths.filter((p) => !(resolve(sample, p.split('.')) || resolve(refusal, p.split('.'))));
	assert.deepEqual(bad, []);
	for (const needed of [
		'inferred.flags',
		'inferred.<name>',
		'inferred.packages',
		'hostChoices',
		'refusal',
		'missingPackages',
		'packageManager.name',
		'stack.verdict',
		'stack.reasons',
		'layers.<name>.removable',
	]) {
		assert.ok(paths.includes(needed) || paths.some((p) => p.startsWith(`${needed}.`)), `the skill reads \`${needed}\``);
	}
});

test('step 1 runs --plan-json with every layer flag off, ends on a refusal key, and treats a crash as a STOP, not a refusal', () => {
	const s = flat(STEP1);
	assert.match(s, /init --plan-json/);
	assert.doesNotMatch(s.slice(s.indexOf('init --plan-json'), s.indexOf('init --plan-json') + 80), /--with-/);
	assert.match(s, /`refusal`/);
	assert.match(s, /crash[^.]*STOP[^.]*not a refusal/i);
	assert.match(s, /installer (now )?reports [^.]*itself/i);
});

test("no web-app-only refusal remains: a TypeScript repository without Playwright takes core plus the owner's picks", () => {
	assert.doesNotMatch(SKILL.split('\n').slice(0, 5).join('\n'), /web app/i, 'the frontmatter');
	assert.doesNotMatch(ALL, /ask whether this is a web app/i);
	assert.doesNotMatch(ALL, /refuse \(out of scope\)/i);
	assert.doesNotMatch(STEP1, /web app/i);
	assert.doesNotMatch(ALL, /Refuses any other stack/);
	assert.doesNotMatch(ALL, /Playwright NO/);
	assert.match(flat(STEP1 + STEP2), /without Playwright[^.]*core/i);
});

test('the Never list says a package is installed only after its own yes, by the exact command of the row', () => {
	const never = sect('## Never', '## Variables');
	assert.doesNotMatch(never, /Never install tools/);
	const s = flat(never);
	assert.match(s, /only after (the owner's )?yes[^.]*package/i);
	assert.match(s, /`command`/);
	assert.match(s, /nothing else/i);
});

test('inferred mode installs one package, oxc-parser with the drift layer: every other missing package in it is skip part, and the table says so', () => {
	const s = flat(STEP2);
	assert.match(s, /Inferred mode installs one package, `oxc-parser`/);
	assert.match(s, /skip part/);
	assert.match(flat(SKILL), /every package of inferred mode but `oxc-parser`, is named, not installed/);
});

test('step 2 shows the installer command and its --dry-run for approval, and the owner approves once, at its end', () => {
	assert.match(flat(STEP2), /--dry-run/);
	assert.match(flat(SKILL), /approves ONCE, at the end of step 2/);
	assert.match(flat(STEP2), /Ask once|ask once/);
});

test('the receipt carries a choices block: per layer and per package, the answer, inferred or picked, and the evidence', () => {
	const receipt = /Write the receipt[\s\S]*?```\n([\s\S]*?)```/.exec(SKILL)?.[1] ?? '';
	assert.match(receipt, /^choices:/m);
	assert.match(receipt, /layer <name>[^\n]*<on \| off>[^\n]*<inferred \| picked>[^\n]*evidence/);
	assert.match(receipt, /package <id>[^\n]*<install \| skip \| self>[^\n]*<inferred \| picked>[^\n]*evidence/);
});

test('rerun.md says how the skill decides to ask again: every recorded evidence still holds, else only the row that changed', () => {
	const s = flat(REFS['rerun.md']);
	assert.match(s, /last receipt/);
	assert.match(s, /every recorded evidence still holds/i);
	assert.match(s, /asks nothing/i);
	assert.match(s, /only about (that|the) row/i);
	assert.match(s, /repo-gates-receipt\.md/);
});

test('.repo-gates.json is written by the skill only when the owner asks, from the answers given', () => {
	const s = flat(STEP2);
	assert.match(s, /\.repo-gates\.json/);
	assert.match(s, /only (when|if) the owner asks/i);
	assert.match(s, /from the answers (the owner )?gave|from the answers given/i);
});

test('the refusals the installer reports itself are named by code in refusals.md, and a code the installer never gives is not', () => {
	const src = [readFileSync(join(ROOT, 'bin', 'repo-gates.js'), 'utf8'), ...readdirSync(join(ROOT, 'lib')).map((f) => readFileSync(join(ROOT, 'lib', f), 'utf8'))].join('\n');
	const codes = new Set([...src.matchAll(/(?:refuse|bad)\('([a-z-]+)'/g)].map((m) => m[1]));
	for (const c of ['host-choices-unreadable', 'host-choices-invalid']) assert.ok(codes.has(c), `${c} is given by the installer`);
	const named = [...REFS['refusals.md'].matchAll(/`(host-choices-[a-z-]+)`/g)].map((m) => m[1]);
	for (const c of named) assert.ok(codes.has(c), `${c} in refusals.md is not an installer code`);
	for (const c of ['host-choices-unreadable', 'host-choices-invalid']) assert.ok(named.includes(c), `refusals.md names ${c}`);
});

test('step 1e sends a missing package that is a row of missingPackages to the step 2 table, and stops only on a tool that is not a row', () => {
	const e = flat(/\*\*1e\.[\s\S]*?(?=## Step 2)/.exec(SKILL)?.[0] ?? '');
	assert.match(e, /is a row of `missingPackages`[^.]*is not a STOP/);
	assert.match(e, /goes to the step 2 table/);
	assert.match(e, /not a row[^.]*is a STOP/);
	assert.doesNotMatch(flat(REFS['preflight.md']), /it installs nothing, and this skill does not either/);
	assert.match(flat(REFS['preflight.md']), /a row of `missingPackages` goes to the step 2 table/);
	assert.match(flat(REFS['tailor.md']), /`pnpm-workspace\.yaml`: that is the owner's own pnpm setting/);
	// Every package of the rows 1e names is one a real plan can hold as a row.
	const rowParts = new Set(plan(host()).json.missingPackages.map((m) => m.packages[0]));
	for (const p of ['lefthook', '@playwright/test']) assert.ok(rowParts.has(p), p);
});

test('step 3 writes .repo-gates.json after the approval and commits it before the install, and compares the package dry run by part', () => {
	const s3 = flat(/## Step 3[\s\S]*?## Step 4/.exec(SKILL)[0]);
	assert.match(s3, /\.repo-gates\.json[^.]*write it from the answers given and commit it as its own commit/);
	assert.match(s3, /committed before the install/);
	assert.match(s3, /differences allowed are those of the part the row names/);
	assert.match(s3, /Anything else: STOP/);
	assert.match(flat(STEP2), /step 3 writes it, and commits it before the install/);
});

// ============================================================ fix round 1 ===

// ---- L3: a lanes layer kept from disk without Playwright names the Playwright parts it leaves out

test("L3: a lanes layer kept from disk without Playwright names the Playwright parts, and they equal the Playwright row's leaves", () => {
	// A host that ran --with-lanes without Playwright: lane.sh and the marker are on disk.
	const dir = host({ files: { 'scripts/e2e-lease.sh': '', 'scripts/lane.sh': '' } });
	const { json } = plan(dir);
	const row = json.missingPackages.find((m) => m.part === 'lanes');
	assert.deepEqual(json.layers.lanes.partsLeftOut, row.leaves);
	assert.match(json.layers.lanes.line, /kept, found scripts\/e2e-lease\.sh/);
	assert.match(json.layers.lanes.line, /left out: .*e2e-full\.sh/);
	// The same equality holds flagged on, and not on disk (the case that already held).
	for (const flags of [['--with-lanes'], []]) assert.deepEqual(plan(host(), flags).json.layers.lanes.partsLeftOut, row.leaves);
	// Without lane.sh the lane tooling is left out too: the Playwright parts come first and are still all there.
	const noTooling = plan(host({ files: { 'scripts/e2e-lease.sh': '' } })).json;
	assert.deepEqual(noTooling.layers.lanes.partsLeftOut.slice(0, row.leaves.length), row.leaves);
	assert.ok(noTooling.layers.lanes.partsLeftOut.includes('scripts/lane.sh'));
	// With Playwright there is no row and nothing of it is left out.
	const pw = plan(host({ pkg: PW, files: { 'scripts/e2e-lease.sh': '', 'scripts/lane.sh': '' } })).json;
	assert.deepEqual(pw.layers.lanes.partsLeftOut, []);
});

// ---- L4: one fact, one place

test('L4: the board rule of lib/infer.js is boardFor(d) of lib/plan.js: the evidence of an off board is its `missing`, and no second copy of the test is in infer.js', async () => {
	const src = readFileSync(join(ROOT, 'lib', 'infer.js'), 'utf8');
	assert.match(src, /\bboardFor\b/);
	assert.doesNotMatch(src, /d\.beads\s*&&\s*d\.bd|d\.bd\s*&&\s*d\.beads/);
	const { inferPlan } = await import('../lib/infer.js');
	for (const d of [
		{ bd: true, beads: true },
		{ bd: true, beads: false },
		{ bd: false, beads: true },
		{ bd: false, beads: false },
	]) {
		const facts = {
			d: { ...d, playwright: false, vitest: false, claudeMd: false, claudeDir: false },
			onDisk: Object.fromEntries(LAYERS.map((l) => [l, { found: false, marker: 'x' }])),
			boardMissing: boardFor(d).missing,
			hostChoices: null,
			missing: [],
		};
		const b = inferPlan(facts).layers.board;
		assert.equal(b.on, boardFor(d).on, JSON.stringify(d));
		assert.equal(b.evidence, boardFor(d).on ? '.beads/' : boardFor(d).missing.join(', and '), JSON.stringify(d));
	}
});

test('L4: CLAUDE.md is tested in one function that detect() and the installer both call, and no second existsSync of it is left', () => {
	const files = { 'lib/plan.js': readFileSync(join(ROOT, 'lib', 'plan.js'), 'utf8'), 'bin/repo-gates.js': readFileSync(join(ROOT, 'bin', 'repo-gates.js'), 'utf8') };
	for (const f of readdirSync(join(ROOT, 'lib'))) files[`lib/${f}`] = readFileSync(join(ROOT, 'lib', f), 'utf8');
	const copies = Object.entries(files).flatMap(([f, text]) => [...text.matchAll(/existsSync\(join\(root, 'CLAUDE\.md'\)\)/g)].map(() => f));
	assert.deepEqual(copies, ['lib/plan.js'], 'one test of CLAUDE.md, in lib/plan.js');
	assert.match(files['bin/repo-gates.js'], /\bhasClaudeMd\(/);
	assert.match(files['lib/plan.js'], /export function hasClaudeMd\b/);
	assert.match(files['lib/plan.js'], /claudeMd: hasClaudeMd\(root\)/);
	// Behaviour: the doc that gets the process section is CLAUDE.md where it exists, in the dry run and in the object.
	const dir = host({ files: { 'CLAUDE.md': '# host\n', 'AGENTS.md': '# other\n' } });
	assert.equal(plan(dir).json.detected.claudeMd ?? true, true);
	assert.match(run(dir, ['--dry-run', '--with-ai']).stdout, /CLAUDE\.md/);
});

// ---- L2: a layer on disk cannot be unticked

test('L2: layers.<name>.removable is false for lanes, board and ai on disk and true otherwise, and drift is always removable', () => {
	const kept = plan(SHAPES['every layer on disk'].make(), [], { bd: true }).json;
	for (const l of ['lanes', 'board', 'ai']) assert.equal(kept.layers[l].removable, false, l);
	assert.equal(kept.layers.drift.removable, true, 'drift is never kept from disk');
	const bare = plan(host()).json;
	for (const l of LAYERS) assert.equal(bare.layers[l].removable, true, l);
	// A layer the host's answer cannot remove: the object says so with the field, not only in an evidence string.
	const answered = plan(withChoices({ layers: { ai: 'off' } }, { files: { '.claude/skills/earn-the-green/SKILL.md': '' } })).json;
	assert.equal(answered.layers.ai.removable, false);
	assert.equal(answered.inferred.ai.on, true);
});

test('L2: the skill shows a kept layer as kept, does not offer it, takes inferred.flags for layers left as inferred, and step 7 never writes off for a kept layer', () => {
	const s = flat(STEP2);
	assert.match(s, /`layers\.<name>\.removable`/);
	assert.match(s, /removable` false is on disk\. The installer never removes one, so the table shows it as kept, and the question does not offer it/);
	assert.match(s, /left as inferred[^.]*`inferred\.flags`/);
	const step7 = flat(/## Step 7[\s\S]*?## When init refuses/.exec(SKILL)[0]);
	assert.match(step7, /never writes `off` for a kept layer/i);
	assert.doesNotMatch(step7, /a layer picked `off` that the plan would infer on stays `off`/);
	// The skill reads the field, so it is in a real object.
	assert.ok('removable' in plan(host()).json.layers.lanes);
	// N2 (re-audit): the step 2 table, the first place the owner sees a layer, marks a kept layer by the field.
	const row = flat(/- each layer, `lanes`, `board`, `ai`, `drift` and `docledger`[\s\S]*?(?=\n- each missing package)/.exec(SKILL)[0]);
	assert.match(row, /`layers\.<name>\.removable` false[^;]*mark it "kept"/);
});

// ---- L1: a tool row applies to a tool the host declares

test('L1: every tool row of preflight.md says when it applies, by a key of the object, and the keys are in a real --plan-json', () => {
	const table = /\| command \| expected output \|[^\n]*\n\|[-| ]+\|\n((?:\|.*\n)+)/.exec(REFS['preflight.md'] + '\n');
	assert.ok(table, 'the tool table of preflight.md was read wrong');
	const header = /\| command \|[^\n]*/
		.exec(REFS['preflight.md'])[0]
		.split('|')
		.slice(1, -1)
		.map((c) => c.trim());
	const at = header.indexOf('applies when');
	assert.ok(at >= 0, `the table has an "applies when" column: ${header}`);
	const rows = table[1]
		.split('\n')
		.filter(Boolean)
		.map((r) =>
			r
				.split('|')
				.slice(1, -1)
				.map((c) => c.trim()),
		);
	assert.ok(rows.length >= 10);
	const { json } = plan(host());
	const resolve = (obj, segs) => segs.every((k) => (obj = obj?.[k]) !== undefined);
	for (const r of rows) {
		const keys = spans(r[at]).filter((k) => /^[a-zA-Z]+(\.[a-zA-Z<>]+)+$/.test(k));
		assert.ok(keys.length >= 1 || /always/.test(r[at]), `row ${r[0]} names a key or says always: ${r[at]}`);
		for (const k of keys) assert.ok(resolve(json, k.replace(/<name>/, 'lanes').split('.')), `${k} is a key of the object (row ${r[0]})`);
	}
	// The tools a bare TypeScript library lacks are declared nowhere: their rows do not apply, and none of them is a layer's need.
	const lib = plan(host({ pkg: { devDependencies: { typescript: '5.9.3' } }, files: { 'tsconfig.json': '{}' } })).json;
	for (const k of ['oxlint', 'vitest', 'playwright', 'biome', 'lefthook']) assert.equal(lib.detected[k], false, k);
	const e = flat(/\*\*1e\.[\s\S]*?(?=## Step 2)/.exec(SKILL)[0]);
	assert.match(e, /A row applies to a tool the host declares/);
	assert.match(e, /undeclared tool that no layer (in the plan )?needs is skipped/);
	assert.match(e, /does not stop/);
	// N1 (re-audit): the order to run the rows names the rule, and the old "run all" order is gone.
	assert.match(e, /Run each row that applies\./);
	assert.doesNotMatch(e, /Run all of them/);
});

// ---- L5: the stack verdict is code

const TS = { devDependencies: { typescript: '^5.0.0' } };
const noPm = (extra) => ({ ...TS, ...extra });
// The 13 shapes of the snippet test this replaces: [name, pkg, files, verdict, reason pattern or null]
const STACK_SHAPES = [
	['bun', TS, ['bun.lock', 'tsconfig.json'], 'supported', null],
	['pnpm', TS, ['pnpm-lock.yaml', 'tsconfig.json'], 'supported', null],
	['yarn', TS, ['yarn.lock', 'tsconfig.json'], 'supported', null],
	['npm', TS, ['package-lock.json', 'tsconfig.json'], 'supported', null],
	['two managers', TS, ['bun.lock', 'yarn.lock', 'tsconfig.json'], 'refused', /^lockfiles of more than one package manager are present: bun\.lock, yarn\.lock$/],
	['no typescript', {}, ['pnpm-lock.yaml', 'tsconfig.json'], 'refused', /^typescript is not a dependency$/],
	['no tsconfig', TS, ['package-lock.json'], 'refused', /^no tsconfig\.json$/],
	[
		'no lockfile, declared pnpm',
		noPm({ ['package' + 'Manager']: 'pnpm@10.0.0' }),
		['tsconfig.json'],
		'stop',
		/^packageManager is pnpm but there is no lockfile yet \(repo-gates picks the package manager by lockfile\): the owner runs pnpm install, then start over$/,
	],
	[
		'yarn pnp',
		TS,
		['yarn.lock', '.pnp.cjs', 'tsconfig.json'],
		'refused',
		/^yarn Plug-n-Play host \(no node_modules, so plain node and CI cannot import typescript\): the owner sets nodeLinker: node-modules in \.yarnrc\.yml and reinstalls$/,
	],
	['yarn pnp loader', TS, ['yarn.lock', '.pnp.loader.mjs', 'tsconfig.json'], 'refused', /Plug-n-Play/],
	['yarn pnp with node_modules', TS, ['yarn.lock', '.pnp.cjs', 'node_modules/.yarn-integrity', 'tsconfig.json'], 'supported', null],
	['yarn with node_modules', TS, ['yarn.lock', 'node_modules/.yarn-integrity', 'tsconfig.json'], 'supported', null],
	[
		'pm unknown',
		noPm({ ['package' + 'Manager']: 'deno@1.0.0' }),
		['tsconfig.json'],
		'stop',
		/^packageManager is deno@1\.0\.0, which is not bun, pnpm, yarn or npm, and there is no lockfile: the owner installs with a supported package manager first, then start over$/,
	],
	['no lockfile, no field', TS, ['tsconfig.json'], 'stop', /^no lockfile and no packageManager field: the owner installs with their package manager first, then start over$/],
	['several reasons', {}, ['bun.lock', 'yarn.lock'], 'refused', /typescript is not a dependency/],
	['no lockfile and no typescript is a refusal, not a stop', {}, ['tsconfig.json'], 'refused', /no lockfile/],
];

test('L5: `stack` of the object is the verdict the old node -e gave, on the 13 shapes of its test and three more', () => {
	for (const [name, pkg, files, verdict, reason] of STACK_SHAPES) {
		const dir = host({ pkg, files: Object.fromEntries(files.map((f) => [f, f.endsWith('/') ? '' : ''])) });
		const { json } = plan(dir);
		assert.deepEqual(Object.keys(json.stack), ['verdict', 'reasons'], name);
		assert.equal(json.stack.verdict, verdict, `${name}: ${JSON.stringify(json.stack)}`);
		if (reason)
			assert.ok(
				json.stack.reasons.some((r) => reason.test(r)),
				`${name}: ${json.stack.reasons}`,
			);
		else assert.deepEqual(json.stack.reasons, [], name);
	}
	assert.ok(STACK_SHAPES.length >= 13);
	// supported names its manager nowhere in the reasons: `packageManager.name` does.
	assert.ok(['supported', 'refused', 'stop'].includes(plan(host()).json.stack.verdict));
});

test('L5: the skill reads stack.verdict and prints stack.reasons, and combines no fact in prose', () => {
	const s = flat(/\*\*1b\.[\s\S]*?(?=\*\*1c\.)/.exec(SKILL)[0]);
	assert.match(s, /`stack\.verdict`/);
	assert.match(s, /`stack\.reasons`/);
	for (const v of ['supported', 'refused', 'stop']) assert.match(s, new RegExp(`\`${v}\``), v);
	for (const gone of ['packageManager.managers', 'detected.typescriptPackage', 'detected.tsconfig', 'packageManager.yarnPnp', 'packageManager.declared']) {
		assert.ok(!s.includes(`\`${gone}\``), `1b no longer combines \`${gone}\` itself`);
	}
	assert.match(s, /Do not guess a manager/);
	assert.match(s, /packageManager\.name/);
});

// ---- L6: lefthook missing is said in one line, from the row

test('L6: the lefthook row names what is left out and carries the one line the table prints', () => {
	const { json } = plan(host());
	const row = json.missingPackages.find((m) => m.id === 'lefthook');
	assert.deepEqual(row.leaves, ['the local git hooks', 'the hook receipts']);
	assert.equal(row.line, 'the hooks are installed inactive, with no local hook and no receipts, until lefthook is installed');
	// The facts behind it: no hook action, receipts off for want of lefthook.
	assert.equal(json.hooks.action, 'none');
	assert.equal(json.hooks.receipts.reason, 'lefthook-not-dependency');
	// With lefthook a dependency there is no row.
	assert.equal(
		plan(host({ pkg: { devDependencies: { lefthook: '2.1.12' } } })).json.missingPackages.find((m) => m.id === 'lefthook'),
		undefined,
	);
	// The skill prints the line of the row, in inferred mode too, and has no sentence of its own for it.
	const s = flat(STEP2);
	assert.match(s, /`line`[^.]*row/);
	assert.match(s, /`line`[\s\S]{0,200}inferred mode/i);
	assert.ok(!ALL.includes(row.line), "the line is the row's, not prose of the skill");
});

test('a Node pin file that cannot be read (a directory) is skipped, not a crash', async () => {
	const { hostNodePin } = await import('../lib/plan.js');
	const dir = mkdtempSync(join(tmpdir(), 'rg-pin-'));
	mkdirSync(join(dir, '.nvmrc'));
	writeFileSync(join(dir, '.node-version'), '24\n');
	assert.deepEqual(hostNodePin(dir, {}), { source: '.node-version', version: '24' });
	const only = mkdtempSync(join(tmpdir(), 'rg-pin-'));
	mkdirSync(join(only, '.tool-versions'));
	assert.equal(hostNodePin(only, {}), null);
});
