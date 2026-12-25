// The ai layer: the process section, .claude/settings.json hooks, the five
// project skills and the memory-seed note, in scratch hosts.
//
// The bd host is a real `bd init` (its own .claude/settings.json and CLAUDE.md
// block), made ONCE into a template and copied per test, as test/board.test.js
// does; those tests skip, saying so, without bd on the PATH. The drift-guard
// test borrows this repo's own vitest read-only and skips without it (npm install).
import './lib/home.js';
import { BD_ON, bdSkip } from './lib/bd.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { before, test } from 'node:test';
import { borrow } from './lib/borrow.js';
import { bdEnv } from './lib/home.js';
import { loadManifest } from '../lib/manifest.js';
import { resolveSections } from '../lib/plan.js';
import { claudeHooks, mergeSettings } from '../lib/settings.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLI = join(ROOT, 'bin', 'repo-gates.js');
const SKILLS = ['earn-the-green', 'park-with-a-condition', 'one-fact-one-place', 'latent-affordances', 'ask-with-consequences'];
const UPSTREAM_TERMS = /\bpdf\b|libpdf|edit-text|glyph|superpowers|save==live|selective-strip|objectsInRect|same-line\.ts/i;

const cleanEnv = (extra = {}) => {
	const env = { ...bdEnv(), BD_NON_INTERACTIVE: '1' };
	for (const k of Object.keys(env)) {
		if (/^(BEADS_|BD_ACTOR$|BOARD_SYNC_|GIT_DIR$|GIT_WORK_TREE$|GIT_INDEX_FILE$|CLAUDE_PROJECT_DIR$|CLAUDE_CONFIG_DIR$)/.test(k)) delete env[k];
	}
	delete env.HOOK_RECEIPTS_CUTOFF;
	delete env.PUBLISHED_REF;
	return { ...env, ...extra };
};
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: cleanEnv() }).trim();
const commitAll = (cwd, msg) => {
	git(cwd, 'add', '-A');
	git(cwd, '-c', 'core.hooksPath=/dev/null', 'commit', '-q', '-m', msg);
};
/** HOME is a scratch directory, so a write to ~/.claude would be seen, not made. */
const init = (cwd, args = [], home = mkdtempSync(join(tmpdir(), 'rg-ai-home-'))) => {
	const r = spawnSync(process.execPath, [CLI, 'init', ...args], { cwd, encoding: 'utf8', env: cleanEnv({ HOME: home }) });
	return { status: r.status, out: r.stdout + r.stderr, stderr: r.stderr, home };
};
const read = (dir, rel) => readFileSync(join(dir, rel), 'utf8');

function host() {
	const dir = mkdtempSync(join(tmpdir(), 'rg-ai-'));
	writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'fx', version: '1.0.0', scripts: { test: 'echo ok' } }));
	writeFileSync(join(dir, '.gitignore'), 'node_modules\n');
	git(dir, 'init', '-q', '-b', 'main');
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	commitAll(dir, 'before the install');
	return dir;
}

let template = null;
before(() => {
	if (!BD_ON) return;
	template = host();
	execFileSync('bd', ['init', '--prefix', 'tst', '--skip-hooks', '--non-interactive', '--quiet'], { cwd: template, env: cleanEnv(), stdio: 'ignore' });
	if (git(template, 'status', '--porcelain')) commitAll(template, 'bd init');
});
function bdHost() {
	const dir = mkdtempSync(join(tmpdir(), 'rg-ai-bd-'));
	cpSync(template, dir, { recursive: true });
	return dir;
}

/** The commands registered under hooks.PreToolUse, in order. */
const preToolUse = (dir) => JSON.parse(read(dir, '.claude/settings.json')).hooks.PreToolUse.flatMap((g) => g.hooks.map((h) => h.command));
const OWED = '"$CLAUDE_PROJECT_DIR/.claude/hooks/block-owed-verification.sh"';
const GUARD = 'node "$CLAUDE_PROJECT_DIR/scripts/hooks/lane-first-guard.mjs"';

/** Run a registered hook command the way Claude Code does: a shell, the
 *  payload on stdin, CLAUDE_PROJECT_DIR set to the project root, and a working
 *  directory that is the session's (`cwd`), not necessarily the root. */
function runHook(command, { project, cwd, payload }) {
	const r = spawnSync('sh', ['-c', command], {
		cwd,
		input: JSON.stringify(payload),
		encoding: 'utf8',
		env: cleanEnv({ CLAUDE_PROJECT_DIR: project }),
	});
	return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

// ------------------------------------------------------------ fresh host ---

test('fresh host: settings.json gets the verify-owed hook, the five skills land, no memory is written, the guard waits for lanes', () => {
	const dir = host();
	const r = init(dir, ['--with-ai']);
	assert.equal(r.status, 0, r.out);
	assert.deepEqual(preToolUse(dir), [OWED]);
	assert.ok(existsSync(join(dir, '.claude/hooks/block-owed-verification.sh')));
	assert.equal(existsSync(join(dir, 'scripts/hooks/lane-first-guard.mjs')), false);
	assert.match(r.out, /lane-first-guard was NOT installed/);
	for (const s of SKILLS) {
		const text = read(dir, `.claude/skills/${s}/SKILL.md`);
		assert.match(text, new RegExp(`^---\\nname: ${s}\\n`));
		assert.doesNotMatch(text, UPSTREAM_TERMS, `${s} carries a term of the project the gates came from`);
		assert.equal(text, readFileSync(join(ROOT, 'payload/skills', s, 'SKILL.md'), 'utf8'), `${s} is installed byte for byte`);
	}
	assert.equal(existsSync(join(r.home, '.claude')), false, 'nothing is written under ~/.claude');
	assert.match(r.out, /Memory seed NOT written/);
	assert.match(r.out, new RegExp(`~/\\.claude/projects/${git(dir, 'rev-parse', '--show-toplevel').replace(/[^A-Za-z0-9]/g, '-')}/memory/`));
	assert.match(r.out, /payload\/memory\/MEMORY\.md/);
	assert.match(r.out, /copy it there as MEMORY\.md only if no MEMORY\.md exists/);
	assert.doesNotMatch(r.out, /not to be placed|bd remember/);
});

test('with the board layer, the plan, the note and the process section name one home for facts: bd remember', { skip: bdSkip() }, () => {
	const dir = bdHost();
	const dry = init(dir, ['--with-ai', '--with-board', '--dry-run']);
	assert.equal(dry.status, 0, dry.out);
	const r = init(dir, ['--with-ai', '--with-board']);
	assert.equal(r.status, 0, r.out);
	for (const out of [dry.out, r.out]) {
		assert.match(out, /Memory seed NOT written, and not to be placed: with the board layer, facts go to `bd remember`/);
		assert.doesNotMatch(out, /copy it there as MEMORY\.md/);
	}
	const doc = read(dir, 'CLAUDE.md');
	assert.ok(doc.includes('   → update memory.\n   Here "update memory" means `bd remember`'), 'the board block follows "update memory"');
	assert.equal(existsSync(join(r.home, '.claude')), false, 'nothing is written under ~/.claude');
});

test('the memory note names CLAUDE_CONFIG_DIR where it is set: a second config directory keeps its memory there', () => {
	const dir = host();
	const config = mkdtempSync(join(tmpdir(), 'rg-ai-config-'));
	const r = spawnSync(process.execPath, [CLI, 'init', '--with-ai'], { cwd: dir, encoding: 'utf8', env: cleanEnv({ CLAUDE_CONFIG_DIR: config }) });
	assert.equal(r.status, 0, r.stdout + r.stderr);
	const slug = git(dir, 'rev-parse', '--show-toplevel').replace(/[^A-Za-z0-9]/g, '-');
	assert.ok(r.stdout.includes(`${config}/projects/${slug}/memory/`), r.stdout);
	assert.doesNotMatch(r.stdout, /~\/\.claude\/projects/);
	assert.equal(existsSync(join(config, 'projects')), false, 'nothing is written there: the skill places the seed');
});

test('the process section: no board text without the board layer, no lane text without lanes, no marker left', () => {
	const dir = host();
	assert.equal(init(dir, ['--with-ai']).status, 0);
	const doc = read(dir, 'CLAUDE.md');
	assert.doesNotMatch(doc, /\bbd\b|board|PARKED|needs-human/i);
	assert.doesNotMatch(doc, /lane\.sh|LANES\.md|Parallel lanes/);
	assert.doesNotMatch(doc, /e2e-freshness|e2e-full/);
	assert.doesNotMatch(doc, /<!-- \/?repo-gates:(?!process)[^>]*-->/);
	assert.doesNotMatch(doc, UPSTREAM_TERMS);
	assert.match(doc, /## Delivery loop/);
	assert.match(doc, /## Principles/);
	assert.match(doc, /block-owed-verification\.sh` refuses/);
	// The two process rules of 2026-12-13: the review-loop fork, and a red twice at low load.
	assert.match(doc, /\*\*Stop patching after the second bad fix round\.\*\*/);
	assert.match(doc, /\*\*A row that\s+goes red twice at low load gets a diagnosis, not a retry\.\*\*/);

	const lanes = host();
	assert.equal(init(lanes, ['--with-ai', '--with-lanes']).status, 0);
	const withLanes = read(lanes, 'CLAUDE.md');
	assert.match(withLanes, /## Parallel lanes/);
	assert.match(withLanes, /scripts\/lane\.sh prune --yes/);
	assert.doesNotMatch(withLanes, /\bbd\b|board rows|PARKED/);
	assert.match(withLanes, /LANES\.md`'s \*\*Needs a human\*\*/);
	assert.doesNotMatch(withLanes, /<!-- \/?repo-gates:(?!process)[^>]*-->/);
});

test('every process section carries the review focuses, with or without the lanes layer', () => {
	const focuses = [
		"**The reviewer's brief names each focus that the diff triggers.**",
		'   Security: a trust boundary or a sink',
		'   Performance: hot paths',
		'   Concurrency: threads, processes, async code',
		'   UI: components, markup, styles',
		'   A diff that triggers none of them gets a plain spec-and-quality review.',
	];
	for (const flags of [['--with-ai'], ['--with-ai', '--with-lanes']]) {
		const dir = host();
		assert.equal(init(dir, flags).status, 0);
		const doc = read(dir, 'CLAUDE.md');
		for (const line of focuses) assert.ok(doc.includes(line), `${flags.join(' ')}: ${line}`);
	}
});

test('every process section says who runs the loop when the agent was handed a brief', () => {
	const sentences = [
		'An agent that was handed a brief does what the brief bounds, and no more.',
		'(planning, review, the gate set, merging, pruning lanes) belongs to whoever\ndispatched that agent.',
		'orchestrator can call an audit, and the agent that built the change never does it.',
	];
	for (const flags of [['--with-ai'], ['--with-ai', '--with-lanes']]) {
		const dir = host();
		assert.equal(init(dir, flags).status, 0);
		const doc = read(dir, 'CLAUDE.md');
		const loop = doc.indexOf('## Delivery loop');
		for (const s of sentences) {
			const at = doc.indexOf(s);
			assert.ok(at > loop && at < doc.indexOf('1. **Classify the tier**'), `${flags.join(' ')}: before step 1 of the loop: ${s}`);
		}
	}
});

test('--no-ai writes no process section and no .claude; --no-ai --with-verify-owed keeps that one hook', () => {
	const dir = host();
	const r = init(dir, ['--no-ai']);
	assert.equal(r.status, 0, r.out);
	assert.equal(existsSync(join(dir, 'CLAUDE.md')), false);
	assert.equal(existsSync(join(dir, '.claude')), false);
	assert.doesNotMatch(r.out, /Memory seed/);

	const owed = host();
	assert.equal(init(owed, ['--no-ai', '--with-verify-owed']).status, 0);
	assert.deepEqual(preToolUse(owed), [OWED]);
	assert.equal(existsSync(join(owed, '.claude/skills')), false);
	assert.equal(existsSync(join(owed, 'CLAUDE.md')), false);
});

test('a plain install, without --with-ai, writes no project skill', () => {
	const dir = host();
	const r = init(dir);
	assert.equal(r.status, 0, r.out);
	for (const s of SKILLS) assert.equal(existsSync(join(dir, '.claude/skills', s)), false, s);
});

test('the manifest, the installer, the docs and the memory seed name the same five skills', () => {
	const fromManifest = loadManifest()
		.filter((r) => r.layer === 'ai' && r.payload.startsWith('skills/'))
		.map((r) => r.payload.split('/')[1]);
	assert.deepEqual([...fromManifest].sort(), [...SKILLS].sort());
	const cli = readFileSync(CLI, 'utf8');
	const loop = /for \(const s of \[([^\]]*)\]\) \{\n\t\tcopy\(`skills\//.exec(cli);
	assert.ok(loop, 'the installer copies the skills in one loop');
	assert.deepEqual([...loop[1].matchAll(/'([^']+)'/g)].map((m) => m[1]).sort(), [...SKILLS].sort());
	const help = /\.claude\/skills\/ {9}([\s\S]*?)\n {2}memory seed/.exec(cli)?.[1] ?? '';
	const reference = readFileSync(join(ROOT, 'docs/REFERENCE.md'), 'utf8');
	const withAi = /^- `--with-ai`: (.*)$/m.exec(reference)?.[1] ?? '';
	const seed = readFileSync(join(ROOT, 'payload/memory/MEMORY.md'), 'utf8');
	for (const s of SKILLS) {
		assert.ok(help.includes(s), `the installer's help names ${s}`);
		assert.ok(withAi.includes(`\`.claude/skills/${s}/SKILL.md\``), `REFERENCE.md's --with-ai list names ${s}`);
		assert.ok(seed.includes(`/${s} `), `the memory seed names /${s}`);
	}
	assert.ok(reference.includes('\nFive project skills go in `.claude/skills/`.'), "REFERENCE.md's ai-layer section says five");
	assert.ok(reference.includes('the PreToolUse hooks and five project skills'), "REFERENCE.md's --with-ai option says five");
	assert.ok(readFileSync(join(ROOT, 'README.md'), 'utf8').includes('five Claude Code skills'), 'the README layers table says five');
});

test('a second init is a no-op on every ai-layer file', () => {
	const dir = host();
	assert.equal(init(dir, ['--with-ai', '--with-lanes']).status, 0);
	const files = ['.claude/settings.json', 'CLAUDE.md', 'scripts/hooks/lane-first-guard.mjs', ...SKILLS.map((s) => `.claude/skills/${s}/SKILL.md`)];
	const before = files.map((f) => read(dir, f));
	const r = init(dir, ['--with-ai', '--with-lanes']);
	assert.equal(r.status, 0, r.out);
	assert.deepEqual(
		files.map((f) => read(dir, f)),
		before,
	);
	assert.match(r.out, /^ {4}\.claude\/settings\.json: present \(block-owed-verification\.sh, lane-first-guard\.mjs already registered\)$/m);
	assert.match(r.out, /CLAUDE\.md \(process section unchanged\)/);
	assert.doesNotMatch(r.out, /\+ \.claude\//);
});

test("an older install's relative verify-owed command counts as registered and is not added twice", () => {
	const dir = host();
	mkdirSync(join(dir, '.claude'));
	const old = '{\n  "hooks": {\n    "PreToolUse": [\n      { "matcher": "Bash", "hooks": [{ "type": "command", "command": ".claude/hooks/block-owed-verification.sh" }] }\n    ]\n  }\n}\n';
	writeFileSync(join(dir, '.claude/settings.json'), old);
	const r = init(dir, ['--with-ai']);
	assert.equal(r.status, 0, r.out);
	assert.equal(read(dir, '.claude/settings.json'), old);
	assert.match(r.out, /^ {4}\.claude\/settings\.json: present \(block-owed-verification\.sh already registered\)$/m);
});

// ----------------------------------------------------- settings.json merge ---

test('unparseable settings.json: the install is refused, the JSON to add is printed, and nothing is written', () => {
	const dir = host();
	mkdirSync(join(dir, '.claude'));
	const bad = '{\n  // a comment is not JSON\n  "hooks": {}\n}\n';
	writeFileSync(join(dir, '.claude/settings.json'), bad);
	const r = init(dir, ['--with-ai', '--with-lanes']);
	assert.equal(r.status, 1, r.out);
	assert.match(r.stderr, /^\.claude\/settings\.json: NOT edited \(it is not strict JSON \(.*\)\)\. Add: `hooks\.PreToolUse` \+=/m);
	assert.match(r.stderr, /did not touch it and wrote nothing/);
	const entries = [...r.stderr.matchAll(/^ {6}(\{.*\})[,]?$/gm)].map((m) => JSON.parse(m[1]));
	assert.deepEqual(
		entries.map((g) => g.hooks[0].command),
		[OWED, GUARD],
	);
	assert.equal(read(dir, '.claude/settings.json'), bad);
	assert.equal(git(dir, 'status', '--porcelain'), '?? .claude/', 'nothing else of the install was written');

	// --dry-run is refused the same way: the plan it would print cannot be carried out.
	const dry = init(dir, ['--with-ai', '--with-lanes', '--dry-run']);
	assert.equal(dry.status, 1, dry.out);
	assert.match(dry.stderr, /^\.claude\/settings\.json: NOT edited \(it is not strict JSON \(/m);
	assert.doesNotMatch(dry.out, /dry run — nothing written/);
	assert.equal(read(dir, '.claude/settings.json'), bad);
	assert.equal(git(dir, 'status', '--porcelain'), '?? .claude/');
});

test('mergeSettings inserts the entries and leaves every other byte of the file as it was', () => {
	const hooks = claudeHooks({ verifyOwed: true, laneFirst: true });
	/** The text with one contiguous insertion removed equals the original. */
	const onlyInserted = (orig, next) => {
		let i = 0;
		while (i < orig.length && orig[i] === next[i]) i++;
		return next.endsWith(orig.slice(i)) && next.length > orig.length;
	};
	const cases = [
		// tabs, a \u escape a re-serialisation would rewrite, a user hook, other keys
		'{\n\t"model": "x",\n\t"hooks": {\n\t\t"PreToolUse": [\n\t\t\t{ "matcher": "Read", "hooks": [{ "type": "command", "command": "echo \\u003e" }] }\n\t\t],\n\t\t"Stop": []\n\t},\n\t"env": {}\n}\n',
		'{\n  "hooks": {\n    "SessionStart": []\n  }\n}',
		'{"permissions":{"allow":[]}}',
		'{}\n',
		'{\n  "hooks": {\n    "PreToolUse": []\n  }\n}\n',
	];
	for (const orig of cases) {
		const m = mergeSettings(orig, hooks);
		assert.equal(m.refusal, undefined, orig);
		assert.ok(onlyInserted(orig, m.text), `not a pure insertion:\n${m.text}`);
		const json = JSON.parse(m.text);
		const cmds = json.hooks.PreToolUse.flatMap((g) => g.hooks.map((h) => h.command));
		assert.deepEqual(cmds.slice(-2), [OWED, GUARD], m.text);
		const again = mergeSettings(m.text, hooks);
		assert.equal(again.text, m.text, 'a second merge changes nothing');
		assert.equal(again.added.length, 0);
	}
	assert.match(mergeSettings('{"hooks": []}', hooks).refusal, /"hooks" is not an object/);
	assert.match(mergeSettings('{"hooks": {"PreToolUse": {}}}', hooks).refusal, /"hooks\.PreToolUse" is not an array/);
	assert.match(mergeSettings('[]', hooks).refusal, /top level is not an object/);
});

test("host where bd wrote .claude/settings.json: bd's entries survive byte-for-byte and ours are added once", { skip: bdSkip() }, () => {
	const dir = bdHost();
	const bdText = read(dir, '.claude/settings.json');
	assert.match(bdText, /"bd prime --hook-json"/, 'bd init wrote its SessionStart hook');
	const r = init(dir, ['--with-ai', '--with-lanes', '--with-board']);
	assert.equal(r.status, 0, r.out);
	const merged = read(dir, '.claude/settings.json');
	const json = JSON.parse(merged);
	assert.deepEqual(json.hooks.SessionStart, JSON.parse(bdText).hooks.SessionStart);
	assert.deepEqual(preToolUse(dir), [OWED, GUARD]);
	// bd's file ends `}\n  }\n}\n`: everything up to its hooks object's last
	// member is unchanged, and so is everything after the insertion.
	const cut = bdText.lastIndexOf(']') + 1;
	assert.ok(merged.startsWith(bdText.slice(0, cut)), merged);
	assert.ok(merged.endsWith(bdText.slice(cut)), merged);
	assert.match(r.out, /^ {4}\.claude\/settings\.json: added `hooks\.PreToolUse` \+=\n {6}\{.*block-owed-verification\.sh.*\},\n {6}\{.*lane-first-guard\.mjs.*\}$/m);
	// bd's CLAUDE.md block is kept, and the process section, appended after it,
	// carries the board text because the board layer is installed here.
	const doc = read(dir, 'CLAUDE.md');
	assert.match(doc, /BEGIN BEADS INTEGRATION[\s\S]*<!-- repo-gates:process -->/);
	assert.match(doc, /## Open work — read before picking up anything new/);
	assert.match(doc, /node scripts\/board-sync\.mjs --write/);
	assert.doesNotMatch(doc, /<!-- \/?repo-gates:(?!process)[^>]*-->/);

	commitAll(dir, 'install');
	const again = init(dir, ['--with-ai', '--with-lanes']);
	assert.equal(again.status, 0, again.out);
	assert.equal(git(dir, 'status', '--porcelain'), '', 'the second init changed nothing');
});

// With the beads Claude plugin enabled in ~/.claude/settings.json (the one key the
// developer's home carries), bd 1.3.4 writes `{"hooks": {}}`: no SessionStart entry.
test("host where the beads plugin is enabled and bd wrote an empty hooks object: init adds ours once, bd's file is otherwise intact, a second init changes nothing", { skip: bdSkip() }, (t) => {
	const plugin = mkdtempSync(join(tmpdir(), 'rg-ai-plugin-home-'));
	t.after(() => rmSync(plugin, { recursive: true, force: true }));
	mkdirSync(join(plugin, '.claude'));
	writeFileSync(join(plugin, '.claude/settings.json'), JSON.stringify({ enabledPlugins: { 'beads@beads-marketplace': true } }));
	const dir = host();
	execFileSync('bd', ['init', '--prefix', 'tst', '--skip-hooks', '--non-interactive', '--quiet'], { cwd: dir, env: cleanEnv({ HOME: plugin }), stdio: 'ignore' });
	if (git(dir, 'status', '--porcelain')) commitAll(dir, 'bd init');
	assert.deepEqual(JSON.parse(read(dir, '.claude/settings.json')), { hooks: {} }, 'bd wrote an empty hooks object');
	const r = init(dir, ['--with-ai', '--with-lanes', '--with-board']);
	assert.equal(r.status, 0, r.out);
	const json = JSON.parse(read(dir, '.claude/settings.json'));
	assert.deepEqual(Object.keys(json), ['hooks']);
	assert.deepEqual(Object.keys(json.hooks), ['PreToolUse']);
	assert.deepEqual(preToolUse(dir), [OWED, GUARD]);
	commitAll(dir, 'install');
	const again = init(dir, ['--with-ai', '--with-lanes']);
	assert.equal(again.status, 0, again.out);
	assert.equal(git(dir, 'status', '--porcelain'), '', 'the second init changed nothing');
});

// --------------------------------------------------------------- the hooks ---

test('lane-first-guard, run as registered: refuses a src/ edit in the main checkout, allows it in a lane and allows docs/', () => {
	const dir = host();
	assert.equal(init(dir, ['--with-ai', '--with-lanes']).status, 0);
	commitAll(dir, 'install');
	const lane = `${dir}-one`;
	git(dir, 'worktree', 'add', '-q', '-b', 'one', lane);
	const elsewhere = mkdtempSync(join(tmpdir(), 'rg-ai-cwd-'));
	const edit = (file_path) => ({ tool_name: 'Edit', cwd: elsewhere, tool_input: { file_path } });

	const main = runHook(GUARD, { project: dir, cwd: elsewhere, payload: edit(join(dir, 'src/a.ts')) });
	assert.equal(main.code, 2, main.stdout + main.stderr);
	assert.match(main.stderr, /BLOCKED: lane-first — this write targets a guarded path in the MAIN checkout\./);
	assert.match(main.stderr, /scripts\/lane\.sh new <lane>/);

	const inLane = runHook(GUARD, { project: dir, cwd: elsewhere, payload: edit(join(lane, 'src/a.ts')) });
	assert.equal(inLane.code, 0, inLane.stderr);
	assert.match(inLane.stdout, /\[lane-first\] allow: .* is a linked worktree \(a lane\)/);
	assert.equal(inLane.stderr, '');

	const docs = runHook(GUARD, { project: dir, cwd: elsewhere, payload: edit(join(dir, 'docs/plan.md')) });
	assert.equal(docs.code, 0);
	assert.match(docs.stdout, /docs\/plan\.md is outside src\/ and scripts\//);
});

test('block-owed-verification, run as registered: the installed CLAUDE.md does not trip it; a planted marker does', () => {
	const dir = host();
	assert.equal(init(dir, ['--with-ai']).status, 0);
	commitAll(dir, 'install');
	const push = { tool_name: 'Bash', tool_input: { command: 'git push' } };
	// The process section describes the marker. Spelled with its asterisks, the
	// hook read that description as an owed item and refused every push.
	const clean = runHook(OWED, { project: dir, cwd: dir, payload: push });
	assert.equal(clean.code, 0, clean.stderr);
	assert.equal(clean.stderr, '');

	mkdirSync(join(dir, 'docs'), { recursive: true });
	writeFileSync(join(dir, 'docs/owed.md'), '**VERIFY-OWED: the export, in a real browser\n');
	commitAll(dir, 'owe a verification');
	const owed = runHook(OWED, { project: dir, cwd: dir, payload: push });
	assert.equal(owed.code, 2);
	assert.match(owed.stderr, /BLOCKED: this repo carries an unresolved VERIFY-OWED marker\./);
	assert.match(owed.stderr, /docs\/owed\.md:1:/);
	assert.equal(runHook(OWED, { project: dir, cwd: dir, payload: { tool_name: 'Bash', tool_input: { command: 'git status' } } }).code, 0);

	// Started outside any repository, as Claude Code can start a hook in the home
	// directory: the repo is found from CLAUDE_PROJECT_DIR, so the block holds.
	const away = mkdtempSync(join(tmpdir(), 'rg-ai-away-'));
	const fromAway = runHook(OWED, { project: dir, cwd: away, payload: push });
	assert.equal(fromAway.code, 2, fromAway.stdout + fromAway.stderr);
	assert.match(fromAway.stderr, /BLOCKED: this repo carries an unresolved VERIFY-OWED marker\./);
	// Without CLAUDE_PROJECT_DIR the working directory is the fallback.
	const noProject = spawnSync(join(dir, '.claude/hooks/block-owed-verification.sh'), [], { cwd: dir, input: JSON.stringify(push), encoding: 'utf8', env: cleanEnv() });
	assert.equal(noProject.status, 2, noProject.stderr);
});

test('block-owed-verification judges the command that runs, not the text: git options do not hide a push, a mention does not make one', () => {
	const dir = host();
	assert.equal(init(dir, ['--with-ai']).status, 0);
	writeFileSync(join(dir, 'owed.md'), '**VERIFY-OWED: the export, in a real browser\n');
	commitAll(dir, 'owe a verification');
	const blocked = [
		'git push',
		'git  push origin main',
		'git -C . push',
		'git -C "a b" -c x.y=z --no-pager push',
		'git --git-dir=.git merge topic',
		'/usr/bin/git push',
		'git merge --no-ff topic',
		'git merge --abort && git push',
		'git add -A && git commit -m "x" && git push 2>&1 | tail -3',
		'git \\\n  push',
		'GIT_TRACE=1 git push',
		'sudo -n timeout 60 git push',
		'if true; then git push; fi',
		'(cd sub; git push)',
		'bash -lc "cd sub && git push"',
		"eval 'git push'",
		'echo "$(git push)"',
		'echo `git push`',
		"cat <<'EOF' > notes\ntext\nEOF\ngit push",
		'>log git push',
	];
	const allowed = [
		'git status',
		'git commit -m "docs: explain git push"',
		"git commit -m 'then git merge; git push'",
		'git commit -m "$(cat <<\'EOF\'\ndocs: say it\'s time\n\ngit push (then) git merge topic\nEOF\n)"',
		"git commit -F - <<-MSG\n\tgit push\n\tMSG\n",
		'git log --grep push',
		'git stash push',
		'git merge-base main topic',
		'git merge --abort',
		'git -C . merge --quit',
		'grep -rn "git push" docs',
		'ls # git push',
	];
	const code = (command) => runHook(OWED, { project: dir, cwd: dir, payload: { tool_name: 'Bash', tool_input: { command } } }).code;
	for (const c of blocked) assert.equal(code(c), 2, `must block: ${c}`);
	for (const c of allowed) assert.equal(code(c), 0, `must allow: ${c}`);
});

// ------------------------------------------------------- resolveSections ---

test('resolveSections: a block inside another of a different name is resolved too', () => {
	const text =
		'a\n<!-- repo-gates:lanes -->\nL\n<!-- repo-gates:board -->\nB\n<!-- /repo-gates:board -->\n<!-- repo-gates:no-board -->\nN\n<!-- /repo-gates:no-board -->\n<!-- /repo-gates:lanes -->\nz\n';
	assert.equal(resolveSections(text, { lanes: true, board: false }), 'a\nL\nN\nz\n');
	assert.equal(resolveSections(text, { lanes: true, board: true }), 'a\nL\nB\nz\n');
	assert.equal(resolveSections(text, { lanes: false, board: true }), 'a\nz\n');
	assert.throws(() => resolveSections('<!-- repo-gates:pre-push -->\nx\n', {}), /unresolved layer marker/);
});

// ------------------------------------------------------------- drift guard ---

const { dir: MODULES, skip: NO_VITEST } = borrow(['.bin/vitest']);
const VITEST = join(MODULES ?? '', '.bin', 'vitest');

test('the installed drift guard is green over an install with the ai layer and lanes', { skip: NO_VITEST }, () => {
	const dir = host();
	assert.equal(init(dir, ['--with-ai', '--with-drift', '--with-lanes']).status, 0);
	git(dir, 'add', '-A');
	symlinkSync(MODULES, join(dir, 'node_modules'));
	const out = join(dir, '.vitest-out.json');
	const run = spawnSync(VITEST, ['run', 'tests/drift-referents.test.ts', '--reporter=default', '--reporter=json', `--outputFile=${out}`], { cwd: dir, encoding: 'utf8', env: cleanEnv() });
	const j = JSON.parse(readFileSync(out, 'utf8'));
	assert.equal(j.numFailedTests, 0, (run.stdout + run.stderr).slice(0, 6000));
	assert.ok(j.numPassedTests > 30 && j.numPassedTests === j.numTotalTests, `${j.numPassedTests} of ${j.numTotalTests}`);
});
