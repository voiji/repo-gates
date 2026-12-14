// The /setup-gates skill (skills/setup-gates/) is prose an agent runs
// command by command. It names repo-gates flags, environment variables and host
// paths. Nothing else links those names to the installer, so a rename in bin/ or
// lib/ would leave the skill telling an agent to run something that does not
// exist. These tests hold the skill to the code mechanically.
import './lib/home.js';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { PMS } from '../lib/plan.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SKILL_DIR = join(ROOT, 'skills', 'setup-gates');
const SKILL = readFileSync(join(SKILL_DIR, 'SKILL.md'), 'utf8');
const REFS = readdirSync(join(SKILL_DIR, 'reference')).map((f) => ({ f: `reference/${f}`, text: readFileSync(join(SKILL_DIR, 'reference', f), 'utf8') }));
const DOCS = [{ f: 'SKILL.md', text: SKILL }, ...REFS];
const ALL = DOCS.map((d) => d.text).join('\n');

const PLAN_EXEC = readFileSync(join(ROOT, 'lib', 'plan.js'), 'utf8');
const BIN = readFileSync(join(ROOT, 'bin', 'repo-gates.js'), 'utf8');
const LIB = readdirSync(join(ROOT, 'lib'))
	.map((f) => readFileSync(join(ROOT, 'lib', f), 'utf8'))
	.join('\n');
const CODE = `${BIN}\n${LIB}`;
const HELP = execFileSync(process.execPath, [join(ROOT, 'bin', 'repo-gates.js'), '--help'], { encoding: 'utf8' });

const PAYLOAD_FILES = execFileSync('git', ['ls-files', 'payload'], { cwd: ROOT, encoding: 'utf8' })
	.split('\n')
	.filter(Boolean)
	.map((f) => f.slice('payload/'.length));
const PAYLOAD_TEXT = PAYLOAD_FILES.map((f) => readFileSync(join(ROOT, 'payload', f), 'utf8')).join('\n');

/** Shell code in the skill: fenced sh blocks (a list item indents them) and inline backtick spans. */
const fenced = (text, lang = 'sh') => [...text.matchAll(new RegExp(`^ *\`\`\`${lang}\n([\\s\\S]*?)^ *\`\`\`$`, 'gm'))].map((m) => m[1]).join('\n');
const spans = (text) => [...text.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]);

test('the skill has its frontmatter: name setup-gates, equal to its directory name, and a description that says when to use it', () => {
	const fm = /^---\nname: setup-gates\ndescription: (.+)\n---\n/.exec(SKILL);
	assert.ok(fm, 'SKILL.md must open with --- / name: setup-gates / description: … / ---');
	assert.equal('setup-gates', SKILL_DIR.split('/').pop(), 'the directory name and the frontmatter name agree');
	assert.match(fm[1], /^Use when /);
	assert.ok(!fm[1].includes(': ') && !fm[1].includes(' #'), 'the description is a plain YAML scalar and cannot hold a colon-space or a space-hash');
});

test('the skill names all seven steps of the run order, in order', () => {
	const STEPS = ['Preflight', 'Plan', 'Install', 'Tailor', 'Seed', 'Prove', 'Hand off'];
	const found = [...SKILL.matchAll(/^## Step (\d) — (.+)$/gm)].map((m) => [Number(m[1]), m[2]]);
	assert.deepEqual(
		found.map(([n]) => n),
		[1, 2, 3, 4, 5, 6, 7],
	);
	for (const [n, title] of found) assert.ok(title.startsWith(STEPS[n - 1]), `step ${n} is "${title}", want it to start "${STEPS[n - 1]}"`);
});

test('every reference file the skill links exists, and every reference file is linked', () => {
	const linked = new Set([...ALL.matchAll(/\]\((reference\/[\w.-]+)\)/g)].map((m) => m[1]));
	for (const l of linked) assert.ok(existsSync(join(SKILL_DIR, l)), `${l} is linked but missing`);
	assert.deepEqual([...linked].sort(), REFS.map((r) => r.f).sort());
});

/** Flags of the other tools the skill drives, by tool, so a flag that is in none of these, nor in repo-gates, nor in a payload script is a typo. */
const OTHER_FLAGS = {
	git: [
		'--porcelain',
		'--untracked-files',
		'--verify',
		'--git-dir',
		'--git-common-dir',
		'--show-scope',
		'--show-origin',
		'--get',
		'--path-format',
		'--git-path',
		'--short',
		'--show-toplevel',
		'--format',
		'--no-local',
		'--hard',
		'--no-ff',
		'--no-verify',
		'--unset',
		'--squash',
	],
	bd: ['--prefix', '--non-interactive', '--skip-hooks', '--version', '--beads', '--json'],
	bun: ['--frozen-lockfile'],
	oxlint: ['--deny-warnings', '--fix'],
	shell: ['--help'],
	// `--strict` is `--strictPort` cut at its capital by flagsIn.
	vite: ['--port', '--strictPort', '--strict'],
};

test('every flag the skill names exists: repo-gates flags in its --help, the others in the tool that takes them', () => {
	const known = new Set(Object.values(OTHER_FLAGS).flat());
	const flagsIn = (s) => [...s.matchAll(/(?<![\w-])--[a-z][a-z-]*/g)].map((m) => m[0]);
	/** A whole flag, not a prefix of a longer one: `--with-lane` is not `--with-lanes`. */
	const has = (text, flag) => new RegExp(`(?<![\\w-])${flag}(?![\\w-])`).test(text);
	const problems = [];
	for (const { f, text } of DOCS) {
		// A line that runs the installer: each flag on it must be one the installer documents.
		for (const line of fenced(text)
			.split('\n')
			.filter((l) => l.includes('bin/repo-gates.js'))) {
			// From the installer to the end of its command: the next redirect, pipe or list operator.
			const args = line.slice(line.indexOf('bin/repo-gates.js')).split(/\s(?:[<>|;]|&&|2>)/)[0];
			for (const flag of flagsIn(args)) if (!has(HELP, flag)) problems.push(`${f}: \`${flag}\` on an installer line is not in repo-gates --help: ${line.trim()}`);
		}
		for (const flag of new Set([...flagsIn(fenced(text)), ...spans(text).flatMap(flagsIn)])) {
			if (!has(HELP, flag) && !has(PAYLOAD_TEXT, flag) && !known.has(flag)) problems.push(`${f}: \`${flag}\` is in neither repo-gates --help, a payload script, nor OTHER_FLAGS`);
		}
	}
	assert.deepEqual(problems, []);
});

test("every environment variable the skill names is read by bin/ or lib/, or is one of the skill's own, declared in its Variables table", () => {
	const declared = new Set([.../## Variables\n([\s\S]*?)\n## /.exec(SKILL)[1].matchAll(/^\| `([A-Z][A-Z0-9_]*)` \|/gm)].map((m) => m[1]));
	assert.ok(declared.has('REPO_GATES_DIR') && declared.has('BASE'), 'the Variables table was read wrong');
	assert.deepEqual(
		[...declared].filter((v) => v.endsWith('_DIR') && v !== 'REPO_GATES_DIR'),
		[],
		'the skill needs no checkout of another project',
	);
	const named = new Set();
	for (const { text } of DOCS) {
		const code = `${fenced(text)}\n${spans(text).join('\n')}`;
		for (const m of code.matchAll(/\$\{?([A-Z][A-Z0-9_]*)/g)) named.add(m[1]);
		for (const m of code.matchAll(/(?:^|[\s;(&|`])([A-Z][A-Z0-9_]*)=/gm)) named.add(m[1]);
	}
	const inCode = (n) => new RegExp(`\\b${n}\\b`).test(CODE);
	const problems = [...named].filter((n) => !declared.has(n) && !inCode(n));
	assert.deepEqual(problems, [], "named in the skill, read nowhere in bin/ or lib/, and not declared as the skill's own");
	const OWN = ['R', 'LOG', 'MEM', 'P', 'BASE', 'REPO_GATES_DIR', 'HOME']; // the names the skill sets for itself
	assert.deepEqual(
		[...declared].filter((d) => !OWN.includes(d) && !inCode(d)),
		[],
		"declared in the Variables table, not one of the skill's own, and read nowhere in bin/ or lib/",
	);
	for (const d of declared) assert.ok(named.has(d) || ALL.includes(`$${d}`), `${d} is declared in the Variables table but never used`);
});

test('the skill names every environment variable the installer reads', () => {
	const read = new Set([...CODE.matchAll(/process\.env\.([A-Z][A-Z0-9_]*)/g)].map((m) => m[1]));
	read.delete('PATH');
	assert.ok(read.has('HOOK_RECEIPTS_CUTOFF') && read.has('E2E_DEFAULT_PORT'), 'bin/ and lib/ were read wrong');
	for (const v of read) assert.ok(ALL.includes(v), `the installer reads ${v} and the skill does not say what to do with it`);
});

/**
 * Host paths the skill names that are neither shipped in payload/ nor written by
 * the installer: files the skill or `bd init` creates. Each needs a reason, and
 * an entry the skill no longer names fails, so the list cannot quietly grow.
 */
const WRITTEN_OUTSIDE_THE_INSTALLER = {
	'docs/reviews/.gitkeep': 'the skill keeps the report directory tracked without a .md the gates would judge (step 4)',
	'docs/lanes/.gitkeep': 'the same, for lane reports',
	'docs/owed.md': 'the VERIFY-OWED plant, written in the throwaway clone only (step 6)',
	'tests/setup/temp-dirs.ts': 'the vitest setup file the installer note asks for (step 4)',
	'tests/e2e/global-setup.ts': 'the Playwright globalSetup the installer note asks for (step 4)',
	'scripts/red-arms/': 'where a red-arm manifest goes, written by the skill only when the owner asks for a first red arm (step 5, seed.md)',
	'.manifest.json': 'the file-name tail of that manifest, split off by the `<id>` placeholder',
	'.agents/': 'written by bd init, measured with bd 1.3.4',
	'.codex/': 'written by bd init, measured with bd 1.3.4',
	'.cursor/': 'written by bd init, measured with bd 1.3.4',
	'AGENTS.md': 'written by bd init (and read by the installer as the process-section doc)',
	'docs/specs/': "the host's own spec folder, which tailor.md looks for before it adds a line to the process section",
	'docs/plans/': 'the same, for plans',
	'src/responsive.css': 'the breakpoints recipe CSS file, written in the throwaway clone only (step 6, prove.md)',
	'src/App.css': "the Vite template's own CSS file, named in prove.md as the file a lower-case app.css overwrites; the skill never writes it",
	'tsconfig.node.json': "the Vite template's own tsconfig, named in tailor.md as a nodenext host; the skill never writes it",
	'repo-gates-receipt.md': "the receipt the skill writes in the host's git directory (step 7); a re-run reads it (rerun.md)",
};

/** Tokens shaped like a path that name something else. */
const NOT_PATHS = {
	'setup/repo-gates': 'the install branch the skill creates (git switch -c), not a file',
	'setup/repo-gates-2': 'the next name step 2 tries when the first branch exists, not a file',
};

const PATHISH = /^(?:\.{0,2}[\w@-][\w.@-]*\/)+(?:[\w.@-]+)?$|^\.?[\w-]+(?:\.[\w-]+)*\.(?:json|ya?ml|md|sh|mjs|js|ts|lock|lockb)$/;

test('every host path the skill names is shipped in payload/, written by the installer, or listed with a reason', () => {
	const problems = [];
	const used = new Set();
	for (const { f, text } of DOCS) {
		const tokens = new Set([...spans(text), ...fenced(text, '\\w*').split(/[\s"'()=;|&<>,]+/)].map((t) => t.replace(/[.,:]$/, '')));
		for (const t of tokens) {
			if (Object.hasOwn(NOT_PATHS, t)) used.add(t);
			if (Object.hasOwn(NOT_PATHS, t) || !PATHISH.test(t) || /[<$~*{}]/.test(t) || t.startsWith('/') || t.startsWith('node_modules/') || t.startsWith('--')) continue;
			const p = t.replace(/^\.\//, '');
			const bare = p.replace(/\/$/, '');
			const ok =
				existsSync(join(SKILL_DIR, p)) || // a reference file
				existsSync(join(ROOT, 'payload', bare)) || // shipped
				existsSync(join(ROOT, bare)) || // repo-gates' own (bin/, test/, payload/MANIFEST.json)
				CODE.includes(bare) || // the installer writes or reads it
				Object.hasOwn(WRITTEN_OUTSIDE_THE_INSTALLER, p);
			if (Object.hasOwn(WRITTEN_OUTSIDE_THE_INSTALLER, p)) used.add(p);
			if (!ok) problems.push(`${f}: ${t}`);
		}
	}
	assert.deepEqual(problems, [], 'a path that is in no payload file, no installer string, and not listed with a reason');
	assert.deepEqual(
		[...Object.keys(WRITTEN_OUTSIDE_THE_INSTALLER), ...Object.keys(NOT_PATHS)].filter((k) => !used.has(k)),
		[],
		'listed, but the skill no longer names it: delete the entry',
	);
});

test('the prove step maps each installed gate to its manifest row exactly as the installer copies it', () => {
	const manifest = JSON.parse(readFileSync(join(ROOT, 'payload', 'MANIFEST.json'), 'utf8'));
	const gateRows = new Set(manifest.filter((r) => r.gate).map((r) => r.payload));
	// copy('<payload>', '<installed>') where the two differ, as bin/repo-gates.js writes them.
	const moved = Object.fromEntries([...BIN.matchAll(/copy\('([^'$]+)', '([^'$]+)'/g)].filter(([, a, b]) => a !== b && gateRows.has(a)).map(([, a, b]) => [a, b]));
	const prove = REFS.find((r) => r.f === 'reference/prove.md').text;
	const at = JSON.parse(/const at=(\{[^}]*\})/.exec(prove)[1]);
	assert.deepEqual(at, moved);
	assert.ok(Object.keys(moved).length >= 1, 'bin/repo-gates.js was read wrong');
});

test("the gate rows the prove step names by hand are the installer's", () => {
	const prove = REFS.find((r) => r.f === 'reference/prove.md').text;
	const plan = readFileSync(join(ROOT, 'lib', 'plan.js'), 'utf8');
	for (const [name, file] of [
		['slop-check', 'tools/oxlint/anti-slop/index.ts'],
		['e2e-discovery', 'scripts/e2e-integrity.sh'],
	]) {
		assert.ok(prove.includes(`\`${name}\` is \`${file}\``), `prove.md should map ${name} to ${file}`);
		assert.match(plan, new RegExp(`name: '${name}'`));
	}
	assert.match(plan, /name: 'slop-check', cmd: `\$\{pm\.exec\} oxlint`/);
	assert.match(plan, /name: 'e2e-discovery', cmd: 'bash scripts\/e2e-integrity\.sh'/);
});

test('the skill never tells an agent to run `bunx --bun` (the installer writes plain bunx)', () => {
	assert.doesNotMatch(ALL, /bunx --bun/);
	assert.match(PLAN_EXEC, /exec: 'bunx'/);
});

test("every package the preflight names as a prerequisite is one the installer's notes name", () => {
	const preflight = REFS.find((r) => r.f === 'reference/preflight.md').text;
	const named = ['@types/node', 'bun-types', '@types/bun'];
	for (const pkg of named) {
		assert.ok(preflight.includes(pkg), `preflight.md should name ${pkg}`);
		assert.ok(BIN.includes(pkg), `${pkg} is a preflight prerequisite but bin/repo-gates.js never names it in a note`);
	}
	// And the other way: the node-types note's own package list is the one the preflight checks.
	const note = /Add `@types\/node` as a dev dependency[\s\S]*?bun-types[\s\S]*?@types\/bun/.exec(BIN);
	assert.ok(note, "the installer's node-types note was read wrong");
});

test("the skill's step 3 acts on the installer's biome note: its command and its files.includes entry are in the note", () => {
	assert.ok(BIN.includes('biome check --write'), "the installer's biome note no longer carries the format command");
	assert.ok(readFileSync(join(ROOT, 'lib', 'hostedit.js'), 'utf8').includes("arrayEntry('files.includes'"), 'the biome host-files line no longer names files.includes');
	const step3 = /## Step 3[\s\S]*?## Step 4/.exec(SKILL)[0];
	assert.match(step3, /`biome:` note/);
	assert.match(step3, /files\.includes/);
	assert.match(step3.replace(/\s+/g, ' '), /`biome\.json: added`/);
	assert.match(step3.replace(/\s+/g, ' '), /`NOT edited \(…\)\. Add: …`/);
});

test("the skill acts on the installer's oxlint note: the marker and the ignorePatterns key are in the note, and the plan and the comm check name the edit", () => {
	const lib = readFileSync(join(ROOT, 'lib', 'oxlint.js'), 'utf8');
	for (const needle of ["'ignorePatterns'", 'oxlint config: the `ignorePatterns` entries']) assert.ok(lib.includes(needle), `the installer's oxlint line no longer carries ${needle}`);
	const step2 = /## Step 2[\s\S]*?## Step 3/.exec(SKILL)[0];
	const step3 = /## Step 3[\s\S]*?## Step 4/.exec(SKILL)[0];
	assert.match(step2.replace(/\s+/g, ' '), /`NOT edited` line under `host files:`/);
	assert.match(step3, /`ignorePatterns` array/);
	assert.match(step3.replace(/\s+/g, ' '), /`<config>: added` means the installer inserted the `ignorePatterns`/);
	assert.match(step3.replace(/\s+/g, ' '), /One exception, host files the skill edited by hand from a `NOT edited` line[\s\S]*oxlint config/);
	assert.match(step3.replace(/\s+/g, ' '), /lint ERROR \(not a format change\) in a file the installer wrote, once the oxlint config holds the note's entries/);
});

test('the red-arm manifest the seed step describes lists exactly the fields the recorder reads', () => {
	const seed = REFS.find((r) => r.f === 'reference/seed.md').text;
	const recorder = ['record-red-arm.mjs', 'red-arm-record.mjs'].map((f) => readFileSync(join(ROOT, 'payload', 'scripts', f), 'utf8')).join('\n');
	const table = /^\| field \| holds \|\n\|[-| ]+\|\n((?:\|.*\n)+)/m.exec(seed);
	assert.ok(table, 'the manifest field table in seed.md was read wrong');
	const documented = table[1]
		.split('\n')
		.filter(Boolean)
		.flatMap((row) => [...row.split('|')[1].matchAll(/`([\w.]+)`/g)].map((m) => m[1]));
	assert.ok(documented.includes('expected_failure_text') && documented.includes('mutate.broken_from'));
	for (const field of documented) {
		const [top, sub] = field.split('.');
		assert.ok(recorder.includes(`manifest.${top}`), `seed.md documents ${field}, which the recorder never reads`);
		if (sub) assert.ok(new RegExp(`\\b${sub}\\b`).test(recorder), `seed.md documents ${field}, which the recorder never reads`);
	}
	const read = new Set([...recorder.matchAll(/manifest\.(\w+)/g)].map((m) => m[1]).filter((n) => n !== 'json'));
	for (const top of read)
		assert.ok(
			documented.some((d) => d.split('.')[0] === top),
			`the recorder reads manifest.${top} and seed.md does not list it`,
		);
});

// Claims the skill makes about the code, held mechanically.

test('the "This project" template names no directory the repository may lack', () => {
	const tailor = REFS.find((r) => r.f === 'reference/tailor.md').text;
	const template = fenced(tailor, 'md');
	assert.match(template, /^## This project$/m, 'the template block was not found');
	assert.doesNotMatch(template, /docs\/(specs|plans)/);
});

test('the vitest setup snippet in tailor.md is printed already formatted: three lines, a blank line before the call', () => {
	const tailor = REFS.find((r) => r.f === 'reference/tailor.md').text;
	const snippet = fenced(tailor, 'ts').split('// tests/e2e/global-setup.ts')[0];
	assert.equal(snippet.trim(), 'import { afterAll } from "vitest";\nimport { dropTempDirs } from "../helpers/temp-dir";\n\nafterAll(dropTempDirs);');
	assert.ok(PAYLOAD_FILES.includes('tests/helpers/temp-dir.ts'), 'the helper the snippet imports is not shipped');
	assert.match(PAYLOAD_TEXT, /export (async )?function dropTempDirs|export const dropTempDirs/);
});

test('the biome ignore entry: the skill and the installer note both say the folder form, and neither the /** form', () => {
	const entry = '!tools/oxlint/anti-slop';
	assert.ok(SKILL.includes(`\`${entry}\``), 'SKILL.md does not give the folder form');
	assert.ok(readFileSync(join(ROOT, 'lib', 'hostedit.js'), 'utf8').includes(`'${entry}'`), 'the installer does not give the folder form');
	assert.ok(!ALL.includes(`${entry}/**\`` + '`') && !/files\.includes[^\n]*anti-slop\/\*\*/.test(ALL));
});

test('the seed how-to names the lease form the lease script documents, and the red-arm no-record reading agrees in both places', () => {
	const seed = REFS.find((r) => r.f === 'reference/seed.md').text;
	assert.match(seed, /bash scripts\/e2e-lease\.sh with <holder> -- <the playwright command/);
	assert.match(readFileSync(join(ROOT, 'payload', 'scripts', 'e2e-lease.sh'), 'utf8'), /e2e-lease\.sh with <holder> -- <cmd\.\.\.>/);
	// The gate's own words for the no-record state, and the skill's reading of them.
	const gate = readFileSync(join(ROOT, 'payload', 'scripts', 'check-red-arms.mjs'), 'utf8');
	assert.match(gate, /exists, so there is nothing to seed around/);
	assert.match(gate, /check-red-arms FAILED\./);
	for (const [f, text] of [
		['SKILL.md', SKILL],
		['reference/seed.md', seed],
	]) {
		assert.ok(text.includes('not seeded: no red arm recorded'), `${f} lacks the shared wording`);
		assert.ok(text.includes('check-red-arms') && /FAILED/.test(text), `${f} does not say the exit 1 / FAILED line is not red`);
	}
});

test('step 2 and step 3 carry the rehearsal and lefthook-box sentences', () => {
	assert.match(SKILL, /the clone has no `node_modules`[^.]*`oxc-parser` version/);
	assert.match(SKILL, /core\.hooksPath is set locally to … Skipping hook sync/);
	assert.match(SKILL, /not\s+an error/);
});

test('prove.md: the green-seen rule, the stamp-first check-gates order, and the ci-skips gate-row how-to', () => {
	const prove = REFS.find((r) => r.f === 'reference/prove.md').text;
	assert.match(prove, /exit 0, the gate's own measuring line, and a last line that is not `SKIP:`/);
	assert.match(prove, /prints no\s+output of its own on green/);
	assert.match(prove, /stamp first/);
	assert.match(prove, /its name to `NAMES` and its command to `CMDS`/);
	// The measuring line the skill quotes is the one the gate prints.
	assert.match(readFileSync(join(ROOT, 'payload', 'scripts', 'check-breakpoints.mjs'), 'utf8'), /`breakpoints: \$\{/);
});

test("step 1d says bd's shims in the default hooks dir are chained, and a bd shim with lines outside its section is refused", () => {
	const m = /\*\*1d\.[\s\S]*?\*\*1e\./.exec(SKILL);
	assert.ok(m, 'step 1d not found');
	const text = m[0].replace(/\s+/g, ' ');
	assert.match(text, /bd's shims there \(`bd hooks install`\) are chained, not refused/);
	assert.match(text, /unless a shim has a line outside bd's section/);
	assert.match(text, /except lefthook's own wrapper/);
});

test("the skill's package manager table (lockfiles, install, frozen, run, exec) equals PMS in lib/plan.js, row by row and in order", () => {
	const table = /^\| manager \|[^\n]*\n\|[-| ]+\|\n((?:\|.*\n)+)/m.exec(SKILL);
	assert.ok(table, 'the package manager table in SKILL.md was read wrong');
	const cell = (c) => c.trim().replace(/^`|`$/g, '');
	const rows = table[1]
		.split('\n')
		.filter(Boolean)
		.map((r) => r.split('|').slice(1, -1).map(cell));
	assert.deepEqual(
		rows,
		PMS.map((p) => [p.name, p.locks.join(', '), p.install, p.frozen, p.run, p.exec]),
	);
	// Step 1b no longer carries its own copy of the lockfile names: the installer's plan holds them (packageManager.lockfiles).
	assert.doesNotMatch(SKILL, /node -e/);
});

test('no line of the skill tells an agent to run a bun or bunx command unconditionally, bar the listed lines', () => {
	// Each allowed line is named by a distinctive fragment and the reason it may name bun.
	const ALLOWED = {
		'| bun | bun.lock, bun.lockb |': "the per-manager table row: bun's own commands, checked against PMS",
		'bun-types': 'a package name that satisfies node types, a fact about the package',
		'@types/bun': 'the same',
		'| `bun --version` |': 'the preflight row of the docledger layer, run only when that layer is on: its checker is a Bun script',
	};
	// A known subcommand anywhere it is not part of a longer word (prose, list items and `run:` lines included), and any
	// `bun <word>` or `bunx` straight after a backtick, a `$ ` prompt or a shell joiner. A line that merely starts with "bun" is not a command.
	const KNOWN =
		/(?<![\w@/-])(?:bun\s+(?:install|i|run|add|remove|rm|dedupe|x|create|init|pm|why|audit|patch|test|dev|update|build|link|unlink|publish|exec|outdated|upgrade|ci|repl|info)\b|bun\s+(?:-|\.)|bunx\b)/;
	const COMMAND = /(?:[`|;&(]|\$\s)\s*(?:bunx\b|bun\s+[a-z])/;
	const problems = [];
	for (const { f, text } of DOCS) {
		for (const line of text.split('\n')) {
			const bare = line.replace(/bun-types|@types\/bun/g, '');
			if (!KNOWN.test(bare) && !COMMAND.test(bare)) continue;
			if (Object.keys(ALLOWED).some((k) => line.includes(k))) continue;
			problems.push(`${f}: ${line.trim()}`);
		}
	}
	assert.deepEqual(problems, []);
	for (const k of Object.keys(ALLOWED)) assert.ok(ALL.includes(k), `ALLOWED lists "${k}" but the skill no longer holds it`);
});

test('the skill names no tracker id of this repository', () => {
	const ids = ALL.match(/rg-[0-9a-z]{3}/g) ?? [];
	assert.deepEqual(ids, []);
});

test('step 1c names the lefthook example stub as the one untracked file that is not a STOP', () => {
	const step = (SKILL.match(/\*\*1c\.[\s\S]*?\n\*\*1d\./)?.[0] ?? '').replace(/\s+/g, ' ');
	assert.match(step, /untracked `lefthook\.yml`/);
	assert.match(step, /example stub/);
	assert.match(step, /`# EXAMPLE USAGE:`/);
	assert.match(step, /every line is blank or a comment/);
	assert.match(step, /leave it for `init`/);
	assert.match(step, /Any other status output is still a STOP/);
});

test('the skill STOPS on a source: sha that differs from the preflight sha, and on uncommitted changes, and takes no carve-out', () => {
	const step3 = /## Step 3[\s\S]*?## Step 4/.exec(SKILL)[0].replace(/\s+/g, ' ');
	const bullet = (head) => {
		const i = step3.indexOf(head);
		assert.ok(i >= 0, `step 3 no longer reads the source: line shape ${head}`);
		const j = step3.indexOf('- `source:', i + head.length);
		return step3.slice(i, j < 0 ? undefined : j);
	};
	const sha = bullet('- `source: repo-gates <sha>`:');
	assert.match(sha, /differs from the preflight sha[^.]*STOP/, 'a differing sha must STOP');
	assert.match(sha, /both shas/, 'the STOP must say both shas');
	assert.doesNotMatch(sha, /carry on|approved a dry run|carve/i, 'no way past the STOP');
	assert.match(bullet('- `source: repo-gates <sha> + <n> uncommitted changes'), /STOP/, 'uncommitted changes must STOP');
	assert.match(step3, /receipt take the sha from this line, never from step 1/);
});
