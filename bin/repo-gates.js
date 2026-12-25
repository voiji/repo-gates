#!/usr/bin/env node
// repo-gates — add a stamp-based pre-push gate, a merge-commit hook, and the
// process spine that goes with them, to any JS/TS repo.
//
// Safe to re-run: nothing already present is overwritten without --force, and
// every skip is reported. --dry-run prints the plan and writes nothing.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RECORD, looseEqual, readRecord, recordText, sameFiles, templateHash, tracked } from '../lib/installed.js';
import {
	addGateRows,
	missingLefthookJobs,
	browserReach,
	browserReachArray,
	bgGateLine,
	driftGuardCmd,
	ciSkipArrays,
	ciSteps,
	detect,
	formatterPlan,
	gatesArray,
	gatesFor,
	lefthookBlocks,
	receiptsOff,
	tempDirHelpers,
	tempDirHelpersArray,
	vitestBrings,
} from '../lib/plan.js';
import {
	OXC_PARSER,
	PARSER_FILES,
	PARSER_GATES,
	PARKED_SUPPRESSION_CANDIDATES,
	parserNodeNote,
	parserSkillLine,
	hasClaudeMd,
	lintFormatRows,
	resolveSections,
	suppressionFilesArray,
} from '../lib/plan.js';
import { DOCLEDGER_MARKER, OLD_DOCLEDGER_SCRIPT, resolveLayers } from '../lib/layers.js';
import { applyHostEdit, biomeEdit, bdOwnedPaths, gatesHostEdit, nodeTypesEdit, noteLine, settingsHostEdit } from '../lib/hostedit.js';
import { oxlintPlan } from '../lib/oxlint.js';
import { decideHooks, declaredHooks, readHooksState } from '../lib/hooks.js';
import { claudeHooks } from '../lib/settings.js';
import { sourceFacts, sourceLineOf } from '../lib/source.js';
import { addCommand } from '../lib/pkg-json.js';
import { readHostChoices } from '../lib/infer.js';
import { HOOKS_INACTIVE, PNPM_ALLOW_BUILDS, detectedLine, driftFacts, nodeTypesFiles, nodeTypesTests, planJson, pnpmBuildsBlocked, pnpmWorkspaceEdit, refusalJson } from '../lib/plan-json.js';

const PAYLOAD = join(dirname(fileURLToPath(import.meta.url)), '..', 'payload');
const MARKER = ['<!-- repo-gates:process -->', '<!-- /repo-gates:process -->'];

const HELP = `repo-gates — one command to install this repo's shipping gates.

  npx repo-gates init [options]
  bunx repo-gates init [options]

Core is the default. Three more layers are each by their own flag (--with-lanes,
--with-board, --with-ai); detecting Playwright or bd turns none on, it only prints
the flag. A layer already on disk is kept at a re-run, with no flag, and never removed.

Core (always):
  scripts/gates.sh          the gate set, as a COMMAND (not a hook); --ci for CI
  scripts/check-gates.sh    pre-push stamp check, milliseconds, fails closed
  scripts/check-ci-skips.mjs  the ci-skips gate: no browser gate unskipped in CI,
                            no check script or check:/lint: script that no gate runs
  .github/workflows/gates.yml  CI: install, then bash scripts/gates.sh --ci
  tools/oxlint/anti-slop/   the anti-slop oxlint plugin + .oxlintrc.json + a slop-check
                            gate (if oxlint and @oxlint/plugins are dependencies)
  scripts/check-temp-dirs.mjs  tests may not mint their own temp directory; with
                            tests/helpers/temp-dir.ts (if vitest is present) and
                            tests/e2e/temp-dir.ts (if playwright is present)
  lefthook.yml              pre-commit fixers, pre-merge-commit lint, pre-push stamp
  biome, eslint, prettier, oxfmt, oxlint
                            each one the repo has gets a gate row (biome-check, lint-check,
                            prettier-check, oxfmt-check, oxlint-check), a pre-commit fixer
                            where it can write, and a merge-time job. Never asked: found.
                            Two formatters: one is wired (biome, then oxfmt, then prettier)
                            and the install says which
  hook receipts             a commit-msg trailer + the hook-receipts gate (if lefthook
                            is a dependency; cutoff = the install commit, or pin one
                            with env HOOK_RECEIPTS_CUTOFF; published ref = env
                            PUBLISHED_REF, default origin's HEAD branch)
  package.json              a "gates" script

lanes-e2e layer (--with-lanes):
  scripts/lane.sh + git-guard.sh + e2e-lease.sh + LANES.md
  and, when playwright is present (without it a line says which parts were left out):
  scripts/e2e-integrity.sh  playwright discovery set-check
  scripts/e2e-full.sh       the full sweep, sole writer of the e2e stamp, with the
                            e2e-freshness gate and tests/e2e/lease-check.ts
                            (dev-server port = env E2E_DEFAULT_PORT)
  scripts/check-red-arms.mjs, record-red-arm.mjs, red-arm-record.mjs, docs/oracles/
                            red-arm registry gate and recorder (and scripts/lib/spec-set.mjs: which files are the specs)

board layer (--with-board; needs bd on the PATH and a .beads directory, else exit 1
and nothing is written; bd init is yours):
  the board-sync + parked-items gates (scripts/board-sync.mjs,
  scripts/check-parked-items.mjs), docs/PARKED.md, an EMPTY docs/board.jsonl +
  scripts/board-baseline.json, and the review-undone + lane-pending gates over
  docs/reviews/ and docs/lanes/ (review-undone also runs at pre-merge-commit)

ai layer (--with-ai):
  CLAUDE.md               the process section (scale, acceptance criteria, gate set, merge-locally,
                          and the board and lanes parts only when those are installed)
  .claude/settings.json   PreToolUse hooks merged into what is there, never overwritten:
                          .claude/hooks/block-owed-verification.sh, and with the lanes
                          layer scripts/hooks/lane-first-guard.mjs
  .claude/skills/         delivery-loop, earn-the-green, park-with-a-condition,
                          one-fact-one-place, latent-affordances, ask-with-consequences
  memory seed             NOT written: Claude Code keeps project memory outside the repo;
                          the install prints where the seed goes. With the board layer,
                          there is no seed: facts go to bd remember

Options:
  --with-lanes        the lanes-e2e layer, whole
  --with-board        the board layer, whole (exit 1, nothing written, without its prerequisite)
  --with-ai           the ai layer, whole
  --with-drift        tests/drift-referents.test.ts (needs vitest) + the mirrors /
                      test-clones / type-laundering / breakpoints gates in
                      scripts/gates.sh (the first three need the typescript
                      package importable; breakpoints does not), and the
                      baseline-commits gate that guards their baselines
  --with-docledger    a "Last step of a lane: docledger" section in LANES.md: a lane
                      reviews its docs and comments with docledger before it merges.
                      The docledger-step gate row and pre-merge-commit job refuse a
                      lane that changes code with no \`docledger: reviewed <sha>\` line.
                      Needs the lane parts (--with-lanes). Once LANES.md holds the
                      section, a re-run keeps it without the flag. --all does not add it
  --with-verify-owed  .claude/hooks/block-owed-verification.sh + a PreToolUse hook
                      (--with-ai installs it too; this flag installs it alone)
  --all               every layer whose prerequisite is present, plus drift and
                      verify-owed (not docledger); one line for each layer left out and why
  --no-ai             accepted so old commands run; changes nothing (ai is off by
                      default), removes nothing, and leaves the ai files of a host
                      that has them as they are on that run
  --doc <path>        which doc gets the process section (default CLAUDE.md/AGENTS.md)
  --no-lefthook       do not write or touch lefthook.yml
  --dry-run           print the plan, write nothing
  --plan-json         print the plan as ONE JSON object (nothing else on stdout), write nothing: the
                      facts a script needs to pick flags (schema, source, packageManager, detected,
                      layers, inferred, hostChoices, missingPackages, hostFiles, gates). \`inferred\` is
                      the plan the repository itself asks for, and the \`.repo-gates.json\` of the host,
                      when it has one, answers over it. A refusal is JSON with a \`refusal\` key and
                      exit 1. Takes the same flags as init and agrees with --dry-run on them
  --force             overwrite files that already exist
  --refresh <path>    overwrite that one installed file with this payload's version (repeatable);
                      a re-run names each kept file that is older than the payload.
                      scripts/lib/ts-decls.mjs and the mirrors, test-clones and
                      type-laundering checks are one unit: any one refreshes all four
  -h, --help
`;

// ------------------------------------------------------------------- argv ---

const argv = process.argv.slice(2);
if (argv.includes('-h') || argv.includes('--help') || argv.length === 0) {
	process.stdout.write(HELP);
	process.exit(0);
}
const cmd = argv[0];
if (cmd !== 'init') {
	process.stderr.write(`unknown command '${cmd}'. Try: repo-gates init\n`);
	process.exit(1);
}
const has = (f) => argv.includes(f);
const all = has('--all');
// --plan-json is a dry run whose report is a JSON object: the install below runs whole, writes nothing, and
// what it computed is printed once as that object instead of as prose. A refusal answers in JSON too, so a
// program can tell it from a crash (a crash prints no object).
const planOnly = has('--plan-json');
function refuse(code, message, text = `${message}\n`) {
	if (planOnly) process.stdout.write(`${JSON.stringify(refusalJson(code, message))}\n`);
	else process.stderr.write(text);
	process.exit(1);
}
const opts = {
	// The layers (lanes, board, ai) are decided below, once detect() has run: a flag, or the layer already on disk.
	drift: all || has('--with-drift'),
	dryRun: has('--dry-run') || planOnly,
	force: has('--force'),
	// --refresh <path> (repeatable, or --refresh=<path>): overwrite that one installed file.
	refresh: new Set(argv.flatMap((a, i) => (a === '--refresh' && argv[i + 1] ? [argv[i + 1]] : a.startsWith('--refresh=') ? [a.slice(10)] : []))),
	lefthook: !has('--no-lefthook'),
	doc: argv[argv.indexOf('--doc') + 1] && has('--doc') ? argv[argv.indexOf('--doc') + 1] : null,
};
// The parser gates' four files are one unit (PARSER_FILES): a refresh of any one of them refreshes all four.
if (PARSER_FILES.some((f) => opts.refresh.has(f))) for (const f of PARSER_FILES) opts.refresh.add(f);

// ------------------------------------------------------------------- root ---

let root;
try {
	// Under --plan-json git's own `fatal:` line stays off stderr: the refusal below is the answer, as JSON.
	root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8', ...(planOnly ? { stdio: ['ignore', 'pipe', 'ignore'] } : {}) }).trim();
} catch {
	refuse('not-a-git-repository', 'not a git repository — these are git hooks; run `git init` first.');
}

let d;
try {
	d = detect(root);
} catch (e) {
	refuse(/^no package\.json/.test(e.message) ? 'no-package-json' : 'host-unreadable', e.message);
}

// ------------------------------------------------------- .repo-gates.json ---
// The owner's answers to the inferred plan. Only --plan-json reads them (the skill shows them); a plain install never
// does, so the flags stay the one input that writes. A file it cannot read or understand is refused, with nothing written.
const hostChoices = (() => {
	if (!planOnly) return null;
	const { choices, error } = readHostChoices(root);
	if (error) refuse(error.code, error.message);
	return choices;
})();

// --------------------------------------------------------------- layers ---
// Core always. lanes-e2e, board and ai each by their own flag, or because an earlier run left them on disk.
// Decided before ANY file is written: a board flag whose prerequisite is missing is refused here (so a refusal, and
// --dry-run, leave the repository exactly as it was), and nothing below reads Playwright or bd to pick a layer.
// The doc that gets the process section, and the section an earlier install left in it (read by its marker comments only).
const docRel = opts.doc ?? (hasClaudeMd(root) ? 'CLAUDE.md' : existsSync(join(root, 'AGENTS.md')) ? 'AGENTS.md' : 'CLAUDE.md');
const heldSection = (() => {
	const abs = join(root, docRel);
	if (!existsSync(abs)) return '';
	const text = readFileSync(abs, 'utf8');
	const a = text.indexOf(MARKER[0]);
	const b = text.indexOf(MARKER[1], a);
	return a >= 0 && b > a ? text.slice(a, b) : '';
})();
const layers = resolveLayers({ lanes: has('--with-lanes'), board: has('--with-board'), ai: has('--with-ai'), docledger: has('--with-docledger'), noAi: has('--no-ai'), all }, d, root, heldSection);
if (layers.refusal) refuse(layers.refusalCode, layers.refusal);
opts.lanes = layers.lanes;
opts.laneParts = layers.laneParts;
opts.board = layers.board;
opts.ai = layers.ai;
// The docledger section of LANES.md: --with-docledger, or already on disk, and the lane parts. Never --all (lib/layers.js says why).
opts.docledger = layers.docledger;
// The hook follows the ai layer or its own flag (and --all); it no longer rides a default.
opts.verifyOwed = all || has('--with-verify-owed') || layers.ai;

const gates = gatesFor(d, opts);
const board = { on: layers.board, missing: layers.boardMissing };
const helpers = tempDirHelpers(d);
const ci = ciSteps(d);
// The branch CI runs on for a push: the remote's default when git knows it,
// else whichever of main/master exists here, else the branch this repository is
// on when it is the only local branch, else `main`. A workflow keyed on a branch
// that does not exist never runs, and says nothing about it. `guess` is set when
// the owner's own branch was not read: the last two. A name outside SAFE_BRANCH
// cannot be written safely into board.mjs (a JS string) and gates.yml (a flow
// list), so it is never used: the only-branch name falls through, an origin/HEAD
// name becomes `main` with a guess that says so.
const SAFE_BRANCH = /^[A-Za-z0-9._/-]+$/;
const ciBranch = (() => {
	const ref = (args) => {
		try {
			return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
		} catch {
			return '';
		}
	};
	const remote = ref(['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']).replace(/^origin\//, '');
	if (remote && SAFE_BRANCH.test(remote)) return { name: remote, guess: '' };
	if (remote) {
		// JSON.stringify escapes control characters, so the name is safe to print.
		return { name: 'main', guess: `the remote's default branch is named ${JSON.stringify(remote)}, which cannot be written safely into those files; edit them by hand` };
	}
	const known = ['main', 'master'].find((b) => ref(['rev-parse', '--verify', '-q', `refs/heads/${b}`]));
	if (known) return { name: known, guess: '' };
	const head = ref(['symbolic-ref', '--quiet', 'HEAD']);
	if (head.startsWith('refs/heads/') && SAFE_BRANCH.test(head.slice('refs/heads/'.length)) && ref(['for-each-ref', '--format=%(refname)', 'refs/heads']) === head) {
		return { name: head.slice('refs/heads/'.length), guess: 'it is the only branch here' };
	}
	return { name: 'main', guess: 'this repo has no origin/HEAD, no main or master, and no single branch to take' };
})();
const gatesCmd = `${d.pm.run} gates`;
const notes = [];
const hostLines = []; // one line per host file the install edited or left a note for (lib/hostedit.js)
const hostEdits = []; // the edits those lines report, in the same order: --plan-json carries both
const missing = []; // a part left out for want of a package the host lacks, beside the note that says so: --plan-json
function hostEdit(e) {
	hostEdits.push(e);
	hostLines.push(applyHostEdit(e, opts.dryRun));
}
const done = [];
const skipped = [];

// --------------------------------------------------- hooks-path owner ---
// Decided before ANY file is written: an owner repo-gates does not recognise
// is refused here, so a refusal leaves the repository exactly as it was.
const hooks = (() => {
	const yml = join(root, 'lefthook.yml');
	const existing = opts.lefthook && existsSync(yml) ? readFileSync(yml, 'utf8') : '';
	const blocks = opts.lefthook ? Object.keys(lefthookBlocks(d, opts)) : [];
	const declared = [...new Set([...declaredHooks(existing), ...blocks])];
	return decideHooks(readHooksState(root), { lefthook: opts.lefthook, installable: Boolean(d.deps.lefthook), declared });
})();
if (hooks.action === 'refuse') refuse('hooks-owner', hooks.refusal, hooks.refusal);
notes.push(...hooks.notes);

// ------------------------------------------------- .claude/settings.json ---
// Also decided before any write: a host file that cannot be merged is a note
// (lib/hostedit.js) that also stops the install, because the hook scripts are
// installed to be registered. Nothing of the install is written.
const claude = { wanted: claudeHooks({ verifyOwed: opts.verifyOwed, laneFirst: opts.ai && opts.laneParts }) };
claude.edit = settingsHostEdit(root, claude.wanted);
if (claude.edit?.status === 'note') {
	const stopped =
		`${noteLine(claude.edit.file, claude.edit.reason, claude.edit.entry)}\n` +
		'repo-gates did not touch it and wrote nothing of the install; add the entry by hand (hooks.PreToolUse is a list; keep what is there), then re-run,\n' +
		'or re-run without --with-ai and --with-verify-owed (and --all) to install everything else.\n';
	refuse('settings-not-mergeable', stopped, stopped);
}

// ---------------------------------------------------------- hook receipts ---
// The two constants the installed gate carries. Decided here, once, because a
// wrong cutoff exempts history: an explicit HOOK_RECEIPTS_CUTOFF must name a
// commit, a cutoff already pinned in an installed copy is KEPT (so --force
// cannot move it), and otherwise it is left EMPTY — the gate then derives it as
// the commit that lands this install, whose sha does not exist yet.
const receipts = { off: receiptsOff(d, opts), on: false, cutoff: '', publishedRef: 'origin/main', guess: '' };
receipts.on = receipts.off === null;
if (receipts.on) {
	const rev = (...args) => {
		try {
			return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
		} catch {
			return '';
		}
	};
	const asked = process.env.HOOK_RECEIPTS_CUTOFF;
	const installed = join(root, 'scripts/check-hook-receipts.mjs');
	const old = existsSync(installed) ? readFileSync(installed, 'utf8') : '';
	const kept = /^const CUTOFF = '([0-9a-f]{40})';/m.exec(old)?.[1];
	if (asked) {
		receipts.cutoff = rev('rev-parse', '--verify', '--quiet', `${asked}^{commit}`);
		if (!receipts.cutoff) {
			refuse('hook-receipts-cutoff', `HOOK_RECEIPTS_CUTOFF='${asked}' names no commit in ${root}.`);
		}
	} else {
		receipts.cutoff = kept ?? '';
	}
	receipts.publishedRef = process.env.PUBLISHED_REF || /^const PUBLISHED_REF = '([^'@]+)';/m.exec(old)?.[1] || rev('symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD');
	if (!receipts.publishedRef) {
		receipts.publishedRef = 'origin/main';
		receipts.guess = ' (a guess: this repo has no origin/HEAD; set PUBLISHED_REF=<ref> at init to name it)';
	}
	// Without --force the installed file is kept, so the gate uses the ref it holds, not the one named here.
	const heldRef = /^const PUBLISHED_REF = '([^'@]+)';/m.exec(old)?.[1];
	if (heldRef && heldRef !== receipts.publishedRef && !opts.force) {
		receipts.guess = ` (the installed scripts/check-hook-receipts.mjs holds ${heldRef} and the gate uses that, not ${receipts.publishedRef}; edit PUBLISHED_REF there, or re-run with --force)`;
	}
}

// ------------------------------------------------------- e2e freshness ---
// The dev server's default port is the HOST's to state: E2E_DEFAULT_PORT at
// install, else the value an installed scripts/app-identity.mjs already holds
// (so --force cannot erase it), else empty, which every reader treats as
// unstated and never guesses past.
const e2e = { on: d.playwright && opts.lanes, port: '', reach: [] };
if (e2e.on) {
	const asked = process.env.E2E_DEFAULT_PORT;
	if (asked && !/^\d{1,5}$/.test(asked)) {
		refuse('e2e-port', `E2E_DEFAULT_PORT='${asked}' is not a port number.`);
	}
	const installed = join(root, 'scripts/app-identity.mjs');
	const old = existsSync(installed) ? readFileSync(installed, 'utf8') : '';
	e2e.port = asked || /^export const DEFAULT_PORT = '(\d+)';/m.exec(old)?.[1] || '';
	e2e.reach = browserReach(d);
}

// -------------------------------------------------------------- utilities ---

const read = (rel) => readFileSync(join(PAYLOAD, rel), 'utf8');
const fill = (s) =>
	s
		.replaceAll('@@GATES@@', gatesArray(gates))
		.replaceAll('@@CI_SKIPS@@', ciSkipArrays(gates))
		.replaceAll('@@BG_GATE@@', bgGateLine(gates))
		.replaceAll('@@BROWSER_REACH@@', () => browserReachArray(e2e.reach))
		.replaceAll('@@APP_NAME@@', () => JSON.stringify(d.pkg.name || basename(root)))
		.replaceAll('@@E2E_DEFAULT_PORT@@', e2e.port)
		.replaceAll('@@GATES_CMD@@', gatesCmd)
		.replaceAll('@@TEMP_DIR_HELPERS@@', () => tempDirHelpersArray(helpers))
		.replaceAll('@@PM_INSTALL@@', d.pm.install)
		.replaceAll('@@PM_CI_INSTALL@@', ci.install)
		.replaceAll('@@CI_SETUP@@', ci.setup)
		.replaceAll('@@CI_BRANCH@@', () => ciBranch.name)
		.replaceAll('@@PM_RUN@@', d.pm.run)
		// npm alone needs `--` before flags meant for the script; pnpm, yarn and bun pass them through.
		.replaceAll('@@PM_ARGS_SEP@@', d.pm.name === 'npm' ? '-- ' : '')
		.replaceAll('@@PM_EXEC@@', d.pm.exec)
		.replaceAll('@@HOOK_RECEIPTS_CUTOFF@@', receipts.cutoff)
		.replaceAll('@@PUBLISHED_REF@@', () => receipts.publishedRef);

function put(rel, content, { exec = false } = {}) {
	// Several parts share a file (git-env.mjs, ratchet.mjs); the first one to
	// ask decides it, and a second ask is not a second report line.
	if (done.includes(rel) || skipped.some((l) => l.startsWith(`${rel} (`))) return;
	const abs = join(root, rel);
	if (existsSync(abs) && !opts.force && !opts.refresh.has(rel)) {
		skipped.push(`${rel} (exists — --force to overwrite)`);
		return;
	}
	if (!opts.dryRun) {
		mkdirSync(dirname(abs), { recursive: true });
		writeFileSync(abs, content);
		if (exec) chmodSync(abs, 0o755);
	}
	done.push(rel);
}

// Several parts share a file (a lib, the lease); the first copy call writes it
// and the rest are no-ops, so the report names it once.
const copied = new Set();
/** The layer that wrote a file, for the files only a layer writes; a core file has no entry. Read by the @types/node row. */
const fileLayer = new Map();
// The record of what was installed (lib/installed.js): the entries a host had, the entries
// this run leaves, and the kept files it finds older than this payload.
const recordBefore = readRecord(root);
const recordAfter = { ...(recordBefore ?? {}) };
const staleFiles = [];
const unrecordedFiles = [];
function copy(rel, dest = rel, { layer, ...o } = {}) {
	if (copied.has(dest)) return;
	copied.add(dest);
	if (layer) fileLayer.set(dest, layer);
	const template = read(rel);
	put(dest, fill(template), o);
	if (!tracked(dest)) return;
	const hash = templateHash(template);
	if (done.includes(dest)) {
		recordAfter[dest] = hash;
		return;
	}
	// Kept. With an entry, the hash says it all; without one (installed before the record
	// existed), a loose compare is the best there is, and the entry is adopted either way.
	const was = recordBefore?.[dest];
	if (was === hash) return;
	if (was) {
		staleFiles.push(dest);
		return;
	}
	if (!looseEqual(readFileSync(join(root, dest), 'utf8'), fill(template))) unrecordedFiles.push(dest);
	recordAfter[dest] = hash;
}

// ------------------------------------------------------------- tier 1 ------

if (d.typescriptDep && !d.tsconfig && !gates.some((g) => g.name === 'type-check')) {
	notes.push(
		'`typescript` is a dependency but there is no tsconfig.json and no typecheck /\n' +
			'    check:types / check script, so no type-check gate was derived (`tsc --noEmit`\n' +
			'    with no tsconfig prints help and exits 1). Add a tsconfig.json or a script.',
	);
}

if (gates.every((g) => g.name === 'ci-skips')) {
	notes.push(
		'No gates were detected (no lint config, no tsconfig, no test or build script).\n' +
			'    scripts/gates.sh is still installed, with ci-skips as its ONLY row — add\n' +
			'    your own, or it stamps every commit while checking nothing about the code,\n' +
			'    which is worse than no gate.',
	);
}

const gatesShExisted = existsSync(join(root, 'scripts/gates.sh'));
copy('scripts/gates.sh', 'scripts/gates.sh', { exec: true });
// Whether scripts/gates.sh runs a command once this run is done: the plan's rows on a
// fresh install or --force, the host's own CMDS (with any rows added below) on a re-run.
let gatesShRuns = (cmd) => gates.some((g) => g.cmd === cmd);
// A re-run keeps an existing gates.sh, but a gate the plan now derives (a linter
// added since, say) must still reach it: add the missing rows, remove nothing.
if (gatesShExisted && !opts.force) {
	const abs = join(root, 'scripts/gates.sh');
	const merged = addGateRows(readFileSync(abs, 'utf8'), gates);
	gatesShRuns = (cmd) => merged.runs.includes(cmd);
	if (merged.added.length) {
		if (!opts.dryRun) writeFileSync(abs, merged.text);
		done.push(`scripts/gates.sh (+ ${merged.added.join(', ')})`);
	}
	if (merged.refused) {
		notes.push(
			`scripts/gates.sh exists, and this run did NOT add its missing rows, because ${merged.refused}.\n` +
				`    Compare its rows with the \`gates\` list of \`init --plan-json\` and add any missing row by hand.`,
		);
	}
	if (merged.held.length) {
		// The exact entries for each held row: --plan-json `gates` carries no CI skip reason, so this note is where it is written.
		const entries = merged.held.map((name) => {
			const g = gates.find((x) => x.name === name);
			return (
				`\n      ${name}: NAMES gets ${name}, CMDS gets "${g.cmd}"` +
				(g.ciSkip ? `,\n        CI_SKIP_NAMES gets ${name}, and CI_SKIP_WHY gets, at the same position:\n        "${g.ciSkip}"` : '') +
				(g.bg ? `,\n        and BG_ROW names ${name}` : '')
			);
		});
		notes.push(
			`scripts/gates.sh lacks ${merged.held.join(', ')}, and this run did NOT add ${merged.held.length > 1 ? 'them' : 'it'}:\n` +
				'    such a row also needs an entry in CI_SKIP_NAMES/CI_SKIP_WHY or BG_ROW. Add it by hand, or\n' +
				'    re-run with --force, which rewrites every installed file from the payload.' +
				'\n    Each name in NAMES and its command in CMDS sit at the same index:' +
				entries.join(''),
		);
	}
}
copy('scripts/check-gates.sh', 'scripts/check-gates.sh', { exec: true });
copy('scripts/lib/git-env.sh', 'scripts/lib/git-env.sh');
copy('scripts/lib/gate-names.mjs', 'scripts/lib/gate-names.mjs');
copy('scripts/check-ci-skips.mjs', 'scripts/check-ci-skips.mjs');
// Default, with no prerequisite to detect: on a host that is not GitHub the
// file is inert. An existing workflow of this name is kept (put() skips it).
copy('ci/gates.yml', '.github/workflows/gates.yml');
if (e2e.on) copy('scripts/e2e-integrity.sh', 'scripts/e2e-integrity.sh', { exec: true });
// Red arms (lanes-e2e): the recorder spawns `playwright test`, so it needs
// Playwright. check-red-arms is copied only with its gate row (see gatesFor).
if (e2e.on) {
	copy('scripts/check-red-arms.mjs', 'scripts/check-red-arms.mjs');
	copy('scripts/record-red-arm.mjs', 'scripts/record-red-arm.mjs');
	copy('scripts/red-arm-record.mjs', 'scripts/red-arm-record.mjs');
	copy('scripts/red-arm-allowlist.json', 'scripts/red-arm-allowlist.json');
	copy('docs/oracles/README.md', 'docs/oracles/README.md');
	copy('scripts/lib/ratchet.mjs', 'scripts/lib/ratchet.mjs');
	copy('scripts/lib/spec-set.mjs', 'scripts/lib/spec-set.mjs');
	// --with-drift installs this import too; copy it once.
	if (!opts.drift) copy('scripts/lib/git-env.mjs', 'scripts/lib/git-env.mjs');
}

// --- the anti-slop oxlint plugin (core; prerequisite decided in lib/oxlint.js) ---
{
	const ox = oxlintPlan(d, root, PAYLOAD);
	for (const f of ox.files) copy(f);
	if (ox.config) copy(ox.config);
	for (const e of ox.hostEdits) hostEdit(e);
	const biomeLine = biomeEdit(d, root, { bd: bdOwnedPaths(root), plugin: ox.files.length > 0 });
	if (biomeLine) hostEdit(biomeLine);
	notes.push(...ox.notes);
	missing.push(...ox.missing);
}

// --- a linter and a formatter for a host that has none: offered, never installed (lib/plan.js) ---
for (const row of lintFormatRows(d)) {
	missing.push({ ...row, layers: [] });
	// The `after` row (the anti-slop plugin's package) has no command yet: the oxlint note names it.
	if (!row.command) continue;
	const plugin = row.part === 'lint' ? '\n    With oxlint added, a re-run also offers `@oxlint/plugins`, for the anti-slop plugin.' : '';
	notes.push(
		`No ${row.part === 'lint' ? 'linter' : 'formatter'} detected, so ${row.leaves.join(', ')} are NOT installed.\n` +
			`    repo-gates recommends ${row.packages.join(' and ')}. Add it, run \`${row.fix}\` over the tree\n` +
			`    once (a tree never checked by it is red at the install commit without that), then re-run:\n      ${row.command}${plugin}`,
	);
}

// --- temp-dirs: the ban, plus one helper per detected test runner ---
if (helpers.length) {
	copy('scripts/check-temp-dirs.mjs', 'scripts/check-temp-dirs.mjs');
	for (const h of helpers) copy(h.path, h.path);
	if (!opts.drift) {
		copy('scripts/lib/git-env.mjs', 'scripts/lib/git-env.mjs');
		copy('scripts/lib/repo-root.mjs', 'scripts/lib/repo-root.mjs');
	}
	notes.push(
		'The temp-dirs gate FAILS until every test gets its temp directory from the\n' +
			'    installed helper instead of calling mkdtemp/tmpdir itself (with no test file\n' +
			'    yet it passes and says it holds nothing). Two lines are yours to add,\n' +
			'    because repo-gates does not edit a runner config:' +
			(d.vitest ? '\n      vitest: `afterAll(dropTempDirs)` in a file listed in test.setupFiles\n' + '        (until then only the process-exit backstop removes anything)' : '') +
			(d.playwright ? '\n      playwright: call `createE2eTempRoot()` first in globalSetup and return its\n' + '        `drop` (until then each worker mints and removes its own root)' : ''),
	);
}

// --- baseline-commits: installed with the baselines it guards ---
if (opts.drift || e2e.on || d.commitBaseline || board.on) {
	copy('scripts/check-baseline-commits.mjs', 'scripts/check-baseline-commits.mjs');
	if (!opts.drift && !helpers.length) copy('scripts/lib/git-env.mjs', 'scripts/lib/git-env.mjs');
}

// --- e2e freshness (lanes-e2e; prerequisite: Playwright) ---
if (e2e.on) {
	copy('scripts/check-e2e-freshness.mjs', 'scripts/check-e2e-freshness.mjs');
	copy('scripts/e2e-full.sh', 'scripts/e2e-full.sh', { exec: true });
	copy('scripts/e2e-environment.mjs', 'scripts/e2e-environment.mjs');
	copy('scripts/app-identity.mjs', 'scripts/app-identity.mjs');
	copy('scripts/app-identity.d.mts', 'scripts/app-identity.d.mts');
	copy('scripts/e2e-baseline.json', 'scripts/e2e-baseline.json');
	copy('scripts/lib/browser-reach.mjs', 'scripts/lib/browser-reach.mjs');
	copy('scripts/lib/ratchet.mjs', 'scripts/lib/ratchet.mjs');
	copy('scripts/lib/git-env.mjs', 'scripts/lib/git-env.mjs');
	copy('scripts/e2e-lease.sh', 'scripts/e2e-lease.sh', { exec: true });
	copy('tests/e2e/lease-check.ts', 'tests/e2e/lease-check.ts', { layer: 'lanes' });
	notes.push(
		'e2e freshness: `bash scripts/e2e-full.sh` is the only writer of the e2e stamp, and the\n' +
			'    e2e-freshness gate reads it. scripts/e2e-baseline.json ships UNSEEDED, so until a\n' +
			'    first sweep is recorded the row reads `skip` and says how to seed: commit this\n' +
			'    install, run `bash scripts/e2e-full.sh`, then\n' +
			'    `node scripts/check-e2e-freshness.mjs --write --raise-baseline`, and commit the seed.\n' +
			"    It is a CI skip (the stamp lives in a worktree's git dir).",
		'Playwright globalSetup: add the lease check yourself (repo-gates does not edit it):\n' +
			"      import { assertLeaseHeldByThisRun } from './lease-check';\n" +
			'      assertLeaseHeldByThisRun();   // first, before any server check or warmup\n' +
			'    and name that file in playwright.config as `globalSetup`.\n' +
			"    Until then a bare `playwright test` can run beside another lane's sweep.",
		(e2e.port
			? `Dev-server port: DEFAULT_PORT = '${e2e.port}' in scripts/app-identity.mjs.`
			: 'Dev-server port: DEFAULT_PORT in scripts/app-identity.mjs is EMPTY (no E2E_DEFAULT_PORT\n' + '    at install). Until you state it, e2e-full needs E2E_PORT and the lease does not reap.') +
			'\n    Point playwright.config at it, with `const port = process.env.E2E_PORT || DEFAULT_PORT;`:\n' +
			'      use.baseURL                      `http://localhost:${port}`\n' +
			'      webServer.port                   Number(port)   (or webServer.url)\n' +
			`      webServer.command                \`${d.pm.run} dev ${d.pm.name === 'npm' ? '-- ' : ''}--port \${port} --strictPort\`\n` +
			'                                       (your dev script, and its own port flag if it is not Vite)\n' +
			'      webServer.reuseExistingServer    false, or true: both work\n' +
			"    Playwright's webServer starts the dev server on every path (e2e-full.sh, a leased\n" +
			'    `playwright test`, record-red-arm) and no script starts one, so the command must listen\n' +
			'    on that port, or Playwright times out on a port nothing serves. With false, a server\n' +
			'    already up on the port stops the run and names the port; with true Playwright adopts it.\n' +
			'    APP_MARKERS there ships empty; fill it so a foreign server on the port is refused by\n' +
			'    e2e-full.sh by its response, not only by its cwd.',
		'What counts as a browser-reachable change (WATCHED in scripts/lib/browser-reach.mjs) was\n' +
			`    derived from what exists now: ${e2e.reach.map(([p]) => p).join(' ')}\n` +
			'    A path added later is not watched until you add it there, with its reason.',
	);
}

if (receipts.on) {
	copy('scripts/hook-receipt.sh', 'scripts/hook-receipt.sh', { exec: true });
	copy('scripts/check-hook-receipts.mjs', 'scripts/check-hook-receipts.mjs');
	copy('scripts/hook-receipt-exceptions.json', 'scripts/hook-receipt-exceptions.json');
	copy('scripts/lib/hook-receipts-selfcheck.mjs', 'scripts/lib/hook-receipts-selfcheck.mjs');
	copy('scripts/lib/git-reachable.mjs', 'scripts/lib/git-reachable.mjs');
	// The parts above copy the same file; one copy call, so one report line.
	if (!opts.drift && !helpers.length && !d.commitBaseline) copy('scripts/lib/git-env.mjs', 'scripts/lib/git-env.mjs');
	notes.push(
		receipts.cutoff
			? `Hook receipts: every commit AFTER ${receipts.cutoff.slice(0, 8)} is owed a Hook-Receipt trailer.\n` +
					`    It and earlier commits are not asked. Exceptions must be ancestors of ${receipts.publishedRef}${receipts.guess}.\n` +
					'    Both are constants in scripts/check-hook-receipts.mjs; move them there, in a diff.'
			: 'Hook receipts: no cutoff is pinned, so the gate DERIVES it — the commit that\n' +
					'    first adds scripts/hook-receipt.sh, i.e. the one that lands this install.\n' +
					'    Every commit after that one is owed a Hook-Receipt trailer; it and earlier\n' +
					'    commits are not asked. Until the install is committed the gate prints a\n' +
					'    SKIP and checks nothing. To pin it, set CUTOFF in\n' +
					`    scripts/check-hook-receipts.mjs. Exceptions must be ancestors of ${receipts.publishedRef}${receipts.guess}.`,
	);
} else if (opts.lefthook) {
	notes.push(
		receipts.off === 'commit-msg-block'
			? 'lefthook.yml already has a commit-msg block without scripts/hook-receipt.sh, so\n' +
					'    hook receipts were NOT installed: no trailer would be written and the gate\n' +
					'    would refuse every commit. Add the receipt job by hand, then re-run.'
			: 'Hook receipts were NOT installed: lefthook is not a dependency here, so no\n' +
					'    commit-msg hook would run and the gate would refuse every commit. Add\n' +
					'    lefthook, then re-run to get the receipt trailer and its gate.',
	);
}

// --- lefthook.yml: create, or append only the top-level keys it is missing ---
// The gate jobs a layer puts in the pre-merge-commit block (lefthookBlocks, lib/plan.js), and what a
// merge can land while a host's own block lacks one.
const MERGE_GATE_JOBS = [
	{ name: 'review-undone', on: board.on, script: 'scripts/check-review-undone.mjs', what: 'an undone review item' },
	{ name: 'docledger-step', on: opts.docledger, script: 'scripts/check-docledger-step.mjs', what: 'an unrecorded docledger step' },
];
if (opts.lefthook) {
	const blocks = lefthookBlocks(d, opts);
	const abs = join(root, 'lefthook.yml');
	const existing = existsSync(abs) ? readFileSync(abs, 'utf8') : null;
	// The example file lefthook's postinstall writes where there is none (the same 42 lines in
	// lefthook 2.1.12 and 2.2.4 on npm 10 and 11, yarn 1.22.22 and bun 1.4.4). It defines nothing, so it is
	// "no lefthook.yml yet": first line exactly its own, every other line blank or a comment.
	const stub = existing !== null && /^# EXAMPLE USAGE:\r?\n/.test(existing) && existing.split(/\r?\n/).every((l) => /^\s*(#.*)?$/.test(l));
	if (existing === null || stub) {
		const body = `${Object.values(blocks).join('\n\n')}\n`;
		if (!stub) {
			put('lefthook.yml', body);
		} else {
			if (!opts.dryRun) writeFileSync(abs, body);
			done.push('lefthook.yml');
			const tracked = execFileSync('git', ['ls-files', 'lefthook.yml'], { cwd: root, encoding: 'utf8' }).trim() !== '';
			notes.push(
				"lefthook.yml was lefthook's example stub (first line `# EXAMPLE USAGE:`, every line a comment), which\n" +
					"    lefthook's postinstall writes when there is none. It held no configuration and was replaced." +
					(tracked ? '\n    It is tracked, so the replacement shows as a modification of a tracked file.' : ''),
			);
		}
	} else {
		const unwritten = Object.entries(blocks).filter(([key]) => !new RegExp(`^${key}:`, 'm').test(existing));
		const present = Object.keys(blocks).filter((key) => new RegExp(`^${key}:`, 'm').test(existing));
		if (unwritten.length && !opts.dryRun) {
			writeFileSync(abs, `${existing.replace(/\n*$/, '\n')}\n${unwritten.map(([, v]) => v).join('\n\n')}\n`);
		}
		if (unwritten.length) done.push(`lefthook.yml (+ ${unwritten.map(([k]) => k).join(', ')})`);
		if (present.length) {
			// Never rewrite a hook someone already configured — print it instead and
			// let a human merge it. A silently replaced pre-commit is a bad trade.
			notes.push(
				`lefthook.yml already defines ${present.join(', ')} — left untouched.\n` +
					`    Merge by hand if wanted; the block repo-gates would have written is in\n` +
					`    the package under payload/, or re-run with --no-lefthook to stay quiet.`,
			);
			// The jobs repo-gates' block has and the host's lacks, as exact YAML. The merge gate
			// jobs have their own note below, which also says what stays uncovered without them.
			const lacking = missingLefthookJobs(existing, blocks).filter((j) => !MERGE_GATE_JOBS.some((m) => m.name === j.name));
			if (lacking.length) {
				notes.push(
					"lefthook.yml lacks these jobs that repo-gates' blocks have. Add each one under its\n" +
						"    hook block's `commands:`, as printed (each job at four spaces):\n" +
						[...new Set(lacking.map((j) => j.hook))].map((hook) => [`    under \`${hook}:\`:`, ...lacking.filter((j) => j.hook === hook).map((j) => j.yaml)].join('\n')).join('\n'),
				);
			}
		}
		// The host's own pre-merge-commit block is kept, so a layer's merge gate job
		// is not in it: name the exact lines, and what is uncovered until then.
		for (const job of MERGE_GATE_JOBS) {
			if (!job.on || !present.includes('pre-merge-commit') || existing.includes(job.script)) continue;
			notes.push(
				`lefthook.yml has its own pre-merge-commit block, so ${job.name} is NOT in it. Add\n` +
					"    these two lines under that block's `commands:`, as printed (the job at four spaces):\n" +
					`    ${job.name}:\n` +
					`      run: node ${job.script}\n` +
					`    Until they are added, ${job.what} is caught by the gate run (the\n` +
					`    ${job.name} row), but NOT at merge time: a merge can land it.`,
			);
		}
	}
	if (!/^ {4}lint:$/m.test(blocks['pre-merge-commit'] ?? '')) {
		// HONEST DEGRADATION, not a fake hook. `pre-merge-commit` is the only local
		// hook that ever sees the tree a merge produces, and with no linter here
		// there is nothing cheap enough to put in it. Saying so beats installing a
		// hook that runs `true` and reads as coverage.
		// What "linter" means here is what the merge hook can run: biome, eslint or oxlint. Any oxlint
		// gets a lint job (plainOxlint, lib/plan.js), so only a host with none of the three reaches this.
		// And with no lefthook dependency nothing runs a pre-merge-commit hook at all.
		const noLint = 'No linter detected';
		// What the block runs besides a lint: the format check, and the layers' merge gate jobs.
		const mergeRuns = [/^ {4}format:$/m.test(blocks['pre-merge-commit'] ?? '') && 'the format check', ...MERGE_GATE_JOBS.filter((j) => j.on).map((j) => j.name)].filter(Boolean).join(' and ');
		notes.push(
			(blocks['pre-merge-commit']
				? d.deps.lefthook
					? `${noLint}, so the pre-merge-commit hook lints NOTHING (it runs only\n` + `    ${mergeRuns}) — nothing local will lint the tree a merge produces.`
					: `${noLint}, and lefthook is not a dependency, so no pre-merge-commit hook runs\n` +
						`    (the one in lefthook.yml would lint NOTHING: it runs only ${mergeRuns}) — nothing\n` +
						'    local will lint the tree a merge produces.'
				: `${noLint}, so NO pre-merge-commit hook was written — nothing\n` + '    local will check the tree a merge produces.') +
				' Two branches can each add one\n' +
				`    individually-clean change that together is broken. Mitigate by merging\n` +
				`    locally and running \`${gatesCmd}\` on the merge commit before pushing.`,
		);
	}
	// Measured on pnpm 10.34.9, 11.29.0 and 12.12.0 with lefthook 2.1.12: lefthook's postinstall is a
	// build script, 11 and 12 exit 1 on an install that ignores one (10 warns, exit 0), and the one change that
	// clears it on all three is `allowBuilds: lefthook: false` in pnpm-workspace.yaml. The installer prints it and
	// writes nothing: the file may hold other keys, and what a build script may run is the owner's decision.
	const pnpmBuilds = pnpmBuildsBlocked(d, root);
	const pnpmFile = [
		'pnpm-workspace.yaml (create it if it is absent; if it has an allowBuilds key, add the lefthook line under it):',
		...PNPM_ALLOW_BUILDS.map((l) => `    ${l}`),
		"That skips lefthook's postinstall, which only runs `lefthook install -f`; this installer runs `lefthook install`",
		'itself. A `pnpm.onlyBuiltDependencies` key in package.json did not clear it on pnpm 11 or 12.12.0; `lefthook: true`',
		'clears it but lets that postinstall write a lefthook.yml stub and hooks. Measured on pnpm 10.34.9, 11.29.0 and 12.12.0.',
	];
	if (d.deps.lefthook && pnpmBuilds) {
		// Also a host-file row, in the note shape: the owner has an entry to add, and a missed one fails the install.
		hostEdit(pnpmWorkspaceEdit(root));
		notes.push(
			'pnpm: with lefthook as a dependency, `pnpm install` and `pnpm install --frozen-lockfile` exit 1 on pnpm 11.29.0 and 12.12.0\n' +
				"    with ERR_PNPM_IGNORED_BUILDS (Ignored build scripts: lefthook), and the CI workflow's frozen install fails\n" +
				'    the same way; pnpm 10 only warns. The one change that clears it, on all three, goes in\n' +
				`    ${pnpmFile.join('\n    ')}`,
		);
	}
	if (!d.deps.lefthook) {
		const add = addCommand(d.pm, ['lefthook']);
		missing.push({
			part: 'hooks',
			layers: [],
			packages: ['lefthook'],
			command: add,
			...HOOKS_INACTIVE,
			// On pnpm the workspace entry comes first: the add itself exits 1 on pnpm 11 and 12 without it.
			...(pnpmBuilds ? { before: { file: 'pnpm-workspace.yaml', add: PNPM_ALLOW_BUILDS } } : {}),
		});
		// On pnpm the file comes first: the add itself exits 1 on pnpm 11 and 12 without it.
		const lead = pnpmBuilds
			? `      1. this goes in ${pnpmFile.join('\n         ')}\n` +
				'         Without it, on pnpm 11.29.0 and 12.12.0, `pnpm add -D lefthook` exits 1 with ERR_PNPM_IGNORED_BUILDS (Ignored\n' +
				"         build scripts: lefthook), and so does the CI workflow's frozen install.\n      2. "
			: '      ';
		notes.push(
			`lefthook is not a dependency here. The hooks are inert until:\n${lead}` +
				(hooks.owner === 'bd'
					? `${add}, then re-run repo-gates init. NOT \`lefthook install\`:\n` +
						`${pnpmBuilds ? '   ' : ''}      it refuses bd's hooks path, and with --force it renames bd's shims to .old, where they never run.`
					: `${add} && ${d.pm.exec} lefthook install`),
		);
	}
}

// --- the process section, appended to CLAUDE.md / AGENTS.md (ai layer) ---
if (!opts.ai && opts.doc) notes.push(`--doc ${opts.doc} was ignored: without the ai layer (--with-ai) no process section is written.`);
if (opts.ai) {
	const abs = join(root, docRel);
	// Each part is in only when the install has what it describes.
	const yml = join(root, 'lefthook.yml');
	const ownYml = existsSync(yml) ? readFileSync(yml, 'utf8') : '';
	const on = {
		// Each part follows the layer being on, or the section already holding it (layers.doc): a marker deleted by hand keeps its text, a host's own LANES.md turns nothing on.
		board: layers.doc.board,
		lanes: layers.doc.lanes,
		e2e: layers.doc.e2e,
		docledger: opts.docledger,
		'verify-owed': opts.verifyOwed,
		'pre-push': opts.lefthook && (!/^pre-push:/m.test(ownYml) || ownYml.includes('scripts/check-gates.sh')),
	};
	on['bd-hooks'] = on['pre-push'] && hooks.owner === 'bd' && hooks.action === 'bd-chain';
	// A blank line inside each marker: prettier and oxfmt add one there, and without it every run on such a host
	// rewrote a section that differed from this one in those two lines only.
	const section = `${MARKER[0]}\n\n${resolveSections(fill(read('docs/PROCESS.md')), on).replace(/\n*$/, '\n')}\n${MARKER[1]}\n`;
	const existing = existsSync(abs) ? readFileSync(abs, 'utf8') : null;
	if (existing === null) {
		put(docRel, section);
	} else if (existing.includes(MARKER[0])) {
		// Marker-delimited, so a re-run UPDATES the section instead of stacking a
		// second copy. Two copies of one process doc, drifting apart, is the exact
		// failure the drift guard exists for.
		const re = new RegExp(`${MARKER[0]}[\\s\\S]*?${MARKER[1]}\\n?`);
		const next = existing.replace(re, section);
		if (next === existing) {
			skipped.push(`${docRel} (process section unchanged)`);
		} else {
			if (!opts.dryRun) writeFileSync(abs, next);
			done.push(`${docRel} (process section updated)`);
		}
	} else {
		if (!opts.dryRun) writeFileSync(abs, `${existing.replace(/\n*$/, '\n')}\n${section}`);
		done.push(`${docRel} (process section appended)`);
	}
}

// --- package.json: the "gates" script ---
{
	hostEdit(gatesHostEdit(d.pkgPath, 'bash scripts/gates.sh'));
}

// -------------------------------------------------------------- optional ---

if (opts.laneParts) {
	copy('scripts/lane.sh', 'scripts/lane.sh', { exec: true });
	copy('scripts/git-guard.sh', 'scripts/git-guard.sh');
	copy('scripts/e2e-lease.sh', 'scripts/e2e-lease.sh', { exec: true });
	// One payload file, two variants: with the board layer open work lives in bd
	// and the in-file tables go; without it they stay. See resolveSections.
	put('LANES.md', resolveSections(fill(read('LANES.md')), { board: board.on, docledger: opts.docledger }));
	notes.push(
		'Lanes need your test runner to read E2E_PORT, or two lanes silently test\n' +
			"    each other's tree. For Playwright: " +
			(d.playwright ? 'baseURL, webServer.port and the port in\n    webServer.command, all from' : 'baseURL and webServer.port both from\n   ') +
			' process.env.E2E_PORT.',
	);
}

if (opts.drift) {
	copy('tests/drift-referents.test.ts', 'tests/drift-referents.test.ts', { layer: 'drift' });
	copy('tests/drift-referents.vitest.config.ts', 'tests/drift-referents.vitest.config.ts', { layer: 'drift' });
	const driftNeeds = driftFacts(d);
	if (!driftNeeds.vitest) {
		missing.push({ part: 'drift', layers: ['drift'], packages: ['vitest'], command: addCommand(d.pm, ['vitest']), leaves: [...vitestBrings(d), 'the drift-referents gate'] });
		notes.push('The drift guard is a vitest test and vitest was not detected — it will not run.');
	} else {
		const cmd = driftGuardCmd(d.pm);
		notes.push(
			'The drift guard runs in the `drift-referents` gate row of scripts/gates.sh, through\n' +
				'    tests/drift-referents.vitest.config.ts, so it runs whatever include your vitest config\n' +
				'    sets. It is not a pre-commit job: a dead name goes red at the next gate run. To see it\n' +
				`    sooner, run it by hand:\n      ${cmd}`,
		);
		// A lefthook.yml an earlier install wrote keeps its pre-commit drift job: a re-run
		// never rewrites a block that exists. Name the lines, and say when they may go.
		const ymlPath = join(root, 'lefthook.yml');
		const oldJob = opts.lefthook && existsSync(ymlPath) ? readFileSync(ymlPath, 'utf8').match(/^ {4}drift-referents:\n {6}run: (.*)$/m) : null;
		if (oldJob) {
			notes.push(
				gatesShRuns(cmd)
					? `lefthook.yml still runs the drift guard as a pre-commit job, \`${oldJob[1]}\`.\n` +
							'    A row of scripts/gates.sh now runs it, and repo-gates no longer writes the job.\n' +
							'    Delete the job (its `drift-referents:` line, its `run:` line and the comment above\n' +
							'    them) to stop paying for it on every commit' +
							(oldJob[1].includes('--config')
								? ', or keep it: it checks the same thing.'
								: '. This old form also finds no test file when\n    your vitest include leaves out tests/, and then refuses every commit.')
					: `lefthook.yml runs the drift guard as a pre-commit job, \`${oldJob[1]}\`, and\n` +
							'    scripts/gates.sh has no row that runs it. Keep the job until scripts/gates.sh has the row:\n' +
							`      drift-referents: NAMES gets drift-referents, CMDS gets "${cmd}"`,
			);
		}
	}
	notes.push(
		'The drift guard will FAIL on first run in an existing repo: that is the\n' +
			'    point, it is reporting real dead references. Fix them, or allowlist with\n' +
			'    a reason (the allowlists are self-cleaning — a stale entry fails).',
	);

	// The four ratchet/mirror gates and what they import.
	copy('scripts/lib/repo-root.mjs', 'scripts/lib/repo-root.mjs');
	if (d.driftParser.on) copy('scripts/lib/ts-decls.mjs', 'scripts/lib/ts-decls.mjs');
	copy('scripts/lib/ratchet.mjs', 'scripts/lib/ratchet.mjs');
	copy('scripts/lib/git-env.mjs', 'scripts/lib/git-env.mjs');
	// These three are copied only when their gate row exists: the ci-skips gate
	// refuses a scripts/check-* file that no gate row runs, so an unused copy
	// would red a fresh install.
	if (d.driftParser.on) {
		copy('scripts/check-mirrors.mjs', 'scripts/check-mirrors.mjs');
		copy('scripts/check-test-clones.mjs', 'scripts/check-test-clones.mjs');
		copy('scripts/check-type-laundering.mjs', 'scripts/check-type-laundering.mjs');
		copy('scripts/test-clone-allowlist.json', 'scripts/test-clone-allowlist.json');
		copy('scripts/type-laundering-allowlist.json', 'scripts/type-laundering-allowlist.json');
	}
	copy('scripts/check-breakpoints.mjs', 'scripts/check-breakpoints.mjs');
	copy('scripts/breakpoint-baseline.json', 'scripts/breakpoint-baseline.json');
	if (driftNeeds.ratchet === 'no-parser') {
		// Exact: the printer is measured against this one version (see OXC_PARSER in lib/plan.js).
		const parserCommand = addCommand(d.pm, [`oxc-parser@${OXC_PARSER}`], { exact: true });
		// `leaves`: what the package brings back. The gates left out, and the kept ones that fail without it.
		missing.push({
			part: 'drift',
			layers: ['drift'],
			packages: ['oxc-parser'],
			command: parserCommand,
			leaves: PARSER_GATES.filter((g) => driftNeeds.leftOut.includes(g) || driftNeeds.keptFailing.includes(g)),
		});
		if (driftNeeds.leftOut.length) {
			notes.push(
				`${driftNeeds.leftOut.join(' / ')} were NOT installed: they parse with\n` +
					`    \`oxc-parser\` ${OXC_PARSER}, the version they are measured against, and it is not here\n` +
					`    (${d.driftParser.why}). They install on a re-run once it is a devDependency.\n` +
					`    ${parserSkillLine(d.parserNode)}\n` +
					'    `breakpoints` needs no parser and is in.',
			);
		}
		if (driftNeeds.kept.length) {
			const failing = driftNeeds.keptFailing;
			const why = (g) =>
				d.parserGatesOnTypescript.includes(g)
					? `it imports \`typescript\`, and this one has no JS compiler API (${d.tsApi.why})`
					: `it parses with \`oxc-parser\` ${OXC_PARSER}, and that is not here (${d.driftParser.why})`;
			notes.push(
				`${driftNeeds.kept.join(' / ')}: kept from an earlier install, with their gate rows.\n` +
					`    This payload's copies parse with \`oxc-parser\` ${OXC_PARSER}, and it is not here\n` +
					`    (${d.driftParser.why}), so the kept files were neither compared with them nor\n` +
					'    refreshed.' +
					(failing.length
						? ` These fail now:\n${failing.map((g) => `      ${g}: ${why(g)}\n`).join('')}` +
							`    Fix: run \`${parserCommand}\`, then re-run with\n` +
							'    `--refresh scripts/lib/ts-decls.mjs` (it refreshes the four parser files together) and\n' +
							'    read `git diff` before you commit.'
						: ' Install it and re-run to have each one named if it is older.'),
			);
		}
	}
	const nodeNote = parserNodeNote(d.parserNode);
	if (nodeNote) notes.push(nodeNote);
	notes.push(
		`The ratchet gates (${d.driftParser.on ? 'test-clones, type-laundering, breakpoints' : 'breakpoints'}) ship with an\n` +
			"    EMPTY allowlist/baseline, because repo-gates does not know this repo's own\n" +
			'    history. While a gate finds nothing to count it exits 0 with "nothing to hold yet"\n' +
			'    and its row in the gate run reads `skip`, not `ok`; it exits 1 on the\n' +
			'    first finding it counts, against the empty baseline, until seeded — commit this install FIRST (the\n' +
			'    seed write below refuses a dirty tree), then seed once with e.g.\n' +
			'    `node scripts/check-breakpoints.mjs --write --raise-baseline` (every site\n' +
			'    reads as an ADD against an empty file, so the first write needs\n' +
			'    --raise-baseline), then commit the seed.' +
			(d.driftParser.on ? ' `mirrors` has no baseline and\n    needs no seed; it holds whatever `@mirrors` annotations already exist.' : ''),
	);
}

// --- the docledger layer: a section of LANES.md (lib/layers.js), and the gate that it was followed ---
if (opts.docledger) {
	copy('scripts/check-docledger-step.mjs');
	copy('scripts/lib/git-env.mjs');
	copy('scripts/lib/git-reachable.mjs');
	notes.push(
		'docledger-step: a branch that installs or updates repo-gates is a lane to this gate, so the\n' +
			'    docledger-step row is red on it until a report under docs/lanes/ records the step. Before the\n' +
			'    gate run of that branch, do the last step of LANES.md on it and commit the report.',
	);
	// The step reads the skill and runs the checker from the package, so any agent can do it, not only one with the plugin.
	if (!d.deps.docledger) {
		missing.push({
			part: 'docledger',
			layers: ['docledger'],
			packages: ['docledger'],
			command: addCommand(d.pm, ['docledger']),
			leaves: ['node_modules/docledger/skills/docledger/SKILL.md, the procedure the lane step follows', 'the docledger checker'],
			needs: 'the machine also needs Bun 1.4.4 or later: the checker is a Bun script',
		});
		notes.push(
			'docledger is not a dependency here. The lane step of LANES.md follows\n' +
				'    node_modules/docledger/skills/docledger/SKILL.md, which is not there until:\n' +
				`      ${addCommand(d.pm, ['docledger'])}\n` +
				'    The checker also needs Bun 1.4.4 or later on the machine.',
		);
	}
}
// A kept LANES.md was not rewritten above. The section is appended to it, as the process section is to CLAUDE.md.
if (opts.docledger && !done.includes('LANES.md')) {
	const abs = join(root, 'LANES.md');
	const existing = readFileSync(abs, 'utf8');
	if (!existing.split('\n').includes(DOCLEDGER_MARKER)) {
		const section = /<!-- repo-gates:docledger -->\n([\s\S]*?)<!-- \/repo-gates:docledger -->\n/.exec(read('LANES.md'))[1].replace(/\n+$/, '\n');
		if (!opts.dryRun) writeFileSync(abs, `${existing.replace(/\n*$/, '\n')}\n${section}`);
		done.push('LANES.md (docledger section appended)');
	}
}
// The old docledger layer was a gate row. The installer never deletes a host file, so the owner removes it.
if (layers.oldDocledger) {
	notes.push(
		`docledger: ${OLD_DOCLEDGER_SCRIPT} is the gate row of an older repo-gates. docledger no longer has\n` +
			'    `--verify-receipt`, so that row fails with exit 2 once docledger-check is updated. The docledger layer\n' +
			'    is a section of LANES.md and the docledger-step row now. repo-gates never deletes a host file. Remove these by hand:\n' +
			`      ${OLD_DOCLEDGER_SCRIPT}\n` +
			'      in scripts/gates.sh, `docledger` in NAMES and its command in CMDS (at the same index)\n' +
			'      in scripts/gates.sh, `docledger` in CI_SKIP_NAMES and its reason in CI_SKIP_WHY (at the same index)',
	);
}

// --- the ai layer's hooks, skills and memory note (--with-verify-owed alone gives the first hook) ---
if (opts.verifyOwed) copy('hooks/block-owed-verification.sh', '.claude/hooks/block-owed-verification.sh', { exec: true });
if (opts.ai && opts.laneParts) {
	copy('scripts/hooks/lane-first-guard.mjs');
	copy('scripts/lib/git-env.mjs');
} else if (layers.detail.ai.partsLeftOut.length) {
	notes.push("lane-first-guard was NOT installed: it refuses an agent's edit to src/ or scripts/ in the\n" + '    main checkout and sends it to scripts/lane.sh, which only --with-lanes installs.');
}
if (claude.edit) hostEdit(claude.edit);
if (opts.ai) {
	for (const s of ['delivery-loop', 'earn-the-green', 'park-with-a-condition', 'one-fact-one-place', 'latent-affordances', 'ask-with-consequences']) {
		copy(`skills/${s}/SKILL.md`, `.claude/skills/${s}/SKILL.md`);
	}
	// Claude Code's config directory: CLAUDE_CONFIG_DIR where it is set, else ~/.claude. A host run under another config
	// directory (a second account) keeps its memory there, and the seed placed under ~/.claude is never read.
	const claudeHome = process.env.CLAUDE_CONFIG_DIR || '~/.claude';
	// With the board layer, bd's block in CLAUDE.md says to keep facts with `bd remember` and to use no MEMORY.md file.
	// A placed seed would be a second home for facts, so the note says why there is none. layers.doc.board, the same
	// test the process section uses for its board part, so the note and the section never disagree.
	if (layers.doc.board) {
		notes.push(
			'Memory seed NOT written, and not to be placed: with the board layer, facts go to `bd remember`\n' +
				"    (bd's block in CLAUDE.md says so, and so does the process section). A\n" +
				'    MEMORY.md seed beside it would be a second home for the same facts.',
		);
	} else
		notes.push(
			"Memory seed NOT written: Claude Code keeps a project's memory outside the repository, in\n" +
				`    ${claudeHome}/projects/${root.replace(/[^A-Za-z0-9]/g, '-')}/memory/ (the checkout's path with every\n` +
				"    character that is not a letter or digit as '-'), and repo-gates writes only inside the repo.\n" +
				`    The seed, a pointer index and nothing else, is ${join(PAYLOAD, 'memory/MEMORY.md')};\n` +
				'    copy it there as MEMORY.md only if no MEMORY.md exists (the /setup-gates skill does).',
		);
}

// --- the board layer: --with-board, or already on disk (lib/layers.js); bd and .beads are its prerequisite ---
// Last of the file writes, so the suppression files it lists are the ones this
// install, and the host, actually have.
if (board.on) {
	copy('scripts/lib/board.mjs');
	copy('scripts/lib/parked-evaluate.mjs');
	copy('scripts/lib/parked-selfcheck.mjs');
	copy('scripts/lib/ratchet.mjs');
	copy('scripts/lib/git-env.mjs');
	copy('scripts/board-sync.mjs');
	copy('scripts/board-baseline.json');
	// review-undone and lane-pending: copied with their gate rows (gatesFor).
	copy('scripts/check-review-undone.mjs');
	copy('scripts/review-undone-baseline.json');
	copy('scripts/check-lane-pending.mjs');
	copy('scripts/lib/git-reachable.mjs');
	copy('scripts/lib/md-fence.mjs');
	copy('docs/board.jsonl');
	copy('docs/PARKED.md');
	const suppression = PARKED_SUPPRESSION_CANDIDATES.filter((f) => done.includes(f) || existsSync(join(root, f)));
	put('scripts/check-parked-items.mjs', fill(read('scripts/check-parked-items.mjs')).replace('@@PARKED_SUPPRESSION_FILES@@', suppressionFilesArray(suppression)));
	// A kept board.mjs holds the branch it was written with, not the one computed now.
	const boardBranch = done.includes('scripts/lib/board.mjs')
		? ciBranch.name
		: (/^export const MAIN_BRANCH = '([^']*)';/m.exec(readFileSync(join(root, 'scripts/lib/board.mjs'), 'utf8'))?.[1] ?? ciBranch.name);
	notes.push(
		`Board layer: open work is bd issues labelled \`board\`, judged through the tracked\n` +
			'    snapshot docs/board.jsonl. It and scripts/board-baseline.json ship EMPTY, and\n' +
			'    parked-items reads \`skip\` only while the board has no row, no suppression\n' +
			'    file is scanned and no parked marker but its canary exists; on a host whose\n' +
			'    lint configs or allowlists it lists, it reads ok. Commit this install\n' +
			`    first. A row is added on ${boardBranch} (board writes are made there only): bd create,\n` +
			'    then \`node scripts/board-sync.mjs --write\`, commit, then\n' +
			'    \`node scripts/check-parked-items.mjs --write --raise-baseline\` (the first row\n' +
			'    is a raise; write its reason into the baseline), and commit. board-sync is\n' +
			'    skipped in CI by name, with its reason in scripts/gates.sh: no bd on a runner.' +
			(suppression.length ? `\n    parked-items also refuses an untagged deferral word in: ${suppression.join(', ')}.` : '') +
			'\n    review-undone and lane-pending read docs/reviews/ and docs/lanes/ and read `skip`\n' +
			'    until a report is tracked there; review-undone is also the pre-merge-commit job.\n' +
			'    scripts/review-undone-baseline.json ships EMPTY: reports merged before this install\n' +
			'    with undisposed items are red until disposed of, or seeded once with\n' +
			'    `node scripts/check-review-undone.mjs --write --raise-baseline` and a written reason.',
	);
}

// --- install the hooks, if lefthook is actually here ---
if (hooks.action === 'bd-chain') {
	// bd's shims are left as they are; lefthook runs as bd's chained `<hook>.old`,
	// or as the hook itself where bd has no shim (see lib/hooks.js).
	const body = fill(read('hooks/lefthook-chain.sh'));
	for (const w of hooks.writes) {
		const abs = join(hooks.dir, w.file);
		const text = body.replaceAll('@@HOOK@@', w.hook);
		if (existsSync(abs) && readFileSync(abs, 'utf8') === text) {
			skipped.push(`${relative(root, abs)} (unchanged)`);
			continue;
		}
		if (!opts.dryRun) {
			writeFileSync(abs, text);
			chmodSync(abs, 0o755);
		}
		done.push(`${relative(root, abs)} (lefthook ${w.hook}${w.as === 'chained' ? `, run by bd's ${w.hook} shim` : ''})`);
	}
	notes.push(
		(hooks.layout === 'default'
			? "bd's shims are in git's default hooks dir, which is not tracked and not shared: each clone needs\n" + '    `bd hooks install` and `repo-gates init` run in it.\n    '
			: '') +
			"bd owns the git hooks. bd's shims run lefthook's jobs only when `bd` is on PATH; without it\n" +
			(receipts.on
				? '    pre-commit and pre-push run nothing, and commit-msg writes no Hook-Receipt, so the\n    hook-receipts gate refuses such a commit.'
				: '    pre-commit and pre-push run nothing.') +
			'\n    The hooks and scripts/gates.sh warn on stderr then; they do not block.\n    ' +
			(receipts.on ? 'The hook-receipts gate and CI remain the backstop.' : 'CI remains the backstop.'),
	);
} else if (!opts.dryRun && (hooks.action === 'lefthook-install' || hooks.action === 'lefthook-install-force')) {
	try {
		execFileSync(d.pm.name === 'npm' ? 'npx' : d.pm.name, ['lefthook', 'install', ...(hooks.action === 'lefthook-install-force' ? ['--force'] : [])], {
			cwd: root,
			stdio: 'ignore',
		});
		done.push('git hooks installed (lefthook install)');
	} catch {
		notes.push(`could not run \`lefthook install\` — do it by hand: ${d.pm.exec} lefthook install${hooks.action === 'lefthook-install-force' ? ' --force' : ''}`);
	}
}

// --- node types: the installed .ts files import node: modules ---
// The installer installs no package, so on a TypeScript host without node types
// the type-check gate is red at the install commit; say which package and which files.
// And the package is not the whole answer: TypeScript 6 loads no @types package unless tsconfig `types` names it
// (nodeTypesLoad, lib/plan.js), so the same install is red with the package present. That is a host-file row.
{
	// The tests this run writes AND the ones an earlier run left (`skipped`): the fact is about the tests on disk, so a re-run names it too.
	const installedFiles = [...done, ...skipped.map((f) => f.replace(/ \(.*$/, ''))];
	if (d.tsconfig && nodeTypesTests(d, installedFiles).length) {
		const abs = join(root, d.tsconfig);
		// The oxlint plan may already have an edit of this file queued (`exclude`): this one goes on top of it, not beside it.
		const queued = hostEdits.findLast((e) => e.abs === abs && e.status === 'edit');
		const edit = nodeTypesEdit(d.nodeTypesLoad, d.tsconfig, abs, queued?.text ?? readFileSync(abs, 'utf8'));
		if (edit) hostEdit(edit);
	}
	const needNode = nodeTypesFiles(d, done);
	if (needNode.length) {
		// Offered whenever a core file needs it; else only with a layer whose file does.
		const layers = needNode.some((f) => !fileLayer.has(f)) ? [] : [...new Set(needNode.map((f) => fileLayer.get(f)))];
		missing.push({ part: 'node-types', layers, packages: ['@types/node'], command: addCommand(d.pm, ['@types/node']), files: needNode });
		notes.push(
			'Add `@types/node` as a dev dependency: these installed TypeScript files import node:\n' +
				`    modules (${needNode.join(', ')}),\n` +
				'    and without node types the type-check gate is red at the install commit\n' +
				'    (TS2307 / TS2591 / TS7006). `bun-types` or `@types/bun` would also do (each depends on it).\n' +
				'    repo-gates installs no package.',
		);
	}
}

// --- the host's formatter: the installed files are copies in the payload's style ---
// What bd init writes, and bd rewrites: not the installer's files, not the host's to format by hand.
const bdOwned = bdOwnedPaths(root);
const fmtPlan = formatterPlan(d);
if (d.biome) {
	notes.push(
		"biome: every file installed is a plain copy in the payload's style (tabs, single quotes), so the\n" +
			"    host's biome will rewrite them: the pre-commit fixer does it to whatever it stages, and\n" +
			'    `biome-check` is red on the rest. Format them ONCE, now, so the install commit holds the\n' +
			"    host's style and the first gate run is green (it formats exactly what this install wrote or\n" +
			'    changed, so run it before anything else changes the tree):\n' +
			`      git ls-files --modified --others --exclude-standard -z | xargs -0 ${d.pm.exec} biome check --write --no-errors-on-unmatched --files-ignore-unknown=true\n` +
			"    The installed files pass biome's recommended lint rules; this command is formatting only." +
			(bdOwned.length
				? `\n    NOT yours to format: ${bdOwned.map((p) => (p === 'AGENTS.md' ? p : `${p}/`)).join(', ')} — bd writes them in its own style\n` +
					'    and rewrites them on its next run; the biome.json line above keeps biome off them.'
				: ''),
	);
}
// Prettier and oxfmt: the same note for whichever of them formatterPlan chose. Both read .prettierignore
// (measured), so one set of lines serves either; repo-gates writes no ignore file.
if (fmtPlan.owner === 'prettier' || fmtPlan.owner === 'oxfmt') {
	const tool = fmtPlan.owner;
	const write = tool === 'prettier' ? 'prettier --write --ignore-unknown' : 'oxfmt --write --no-error-on-unmatched-pattern';
	notes.push(
		`${tool}: every file installed is a plain copy in the payload's style (tabs, single quotes), so the\n` +
			`    host's ${tool} will rewrite them: the pre-commit fixer does it to whatever it stages, and\n` +
			`    \`${tool}-check\` is red on the rest. Format them ONCE, now, so the install commit holds the\n` +
			"    host's style and the first gate run is green (it formats exactly what this install wrote or\n" +
			'    changed, so run it before anything else changes the tree):\n' +
			`      git ls-files --modified --others --exclude-standard -z | xargs -0 -r ${d.pm.exec} ${write}` +
			(bdOwned.length
				? `\n    NOT yours to format: ${bdOwned.map((p) => (p === 'AGENTS.md' ? p : `${p}/`)).join(', ')} — bd writes them in its own style\n` +
					`    and rewrites them on its next run. Keep ${tool} off them: add these lines to .prettierignore (${tool === 'oxfmt' ? 'oxfmt' : 'prettier and oxfmt'} read${tool === 'oxfmt' ? 's' : ''} it):\n` +
					bdOwned.map((p) => `      ${p === 'AGENTS.md' ? p : `${p}/`}`).join('\n') +
					'\n    repo-gates does not edit .prettierignore.'
				: ''),
	);
}
// Two formatters over the same files: one is wired, by the fixed order in formatterPlan, and this says which.
if (fmtPlan.losers.length) {
	notes.push(
		`formatters: ${[fmtPlan.owner, ...fmtPlan.losers].join(', ')} all format this repo's files, and two formatters undo each other (measured:\n` +
			'    after `biome check --write` both `prettier --check` and `oxfmt --check` exit 1, and the other way\n' +
			"    round), so each fixer would rewrite the last one's work and one gate row would stay red. One is\n" +
			`    wired, by a fixed order (biome, then oxfmt, then prettier): ${fmtPlan.owner}. ${fmtPlan.losers.join(', ')} ${fmtPlan.losers.length > 1 ? 'get' : 'gets'} no gate row and no pre-commit fixer.\n` +
			"    To wire another instead, leave it as the only formatter (remove the others' dependency and config;\n" +
			'    for biome, `"formatter": { "enabled": false }` in biome.json keeps it as a linter only), then re-run.',
	);
}

// --- ask the ci-skips gate about the host as it now stands ---
// It refuses a check:/lint: script or a scripts/check-* file that no gate row
// runs, and an existing repo can have either. Better said here, by the gate
// itself, than discovered as a red first run.
if (!opts.dryRun && existsSync(join(root, 'scripts/check-ci-skips.mjs'))) {
	try {
		execFileSync(process.execPath, ['scripts/check-ci-skips.mjs'], { cwd: root, stdio: 'pipe' });
	} catch (e) {
		notes.push(
			`The ci-skips gate is RED on this repo as installed; \`${gatesCmd}\` will fail there until it is settled:\n` +
				String(e.stderr ?? e.message)
					.trim()
					.split('\n')
					.map((l) => `      ${l}`)
					.join('\n'),
		);
	}
}

// Only for a file written by this run: one that was kept (no --force) holds what it held before.
const ciFiles = ['.github/workflows/gates.yml', 'scripts/lib/board.mjs'].filter((f) => done.includes(f));
if (ciBranch.guess && ciFiles.length) {
	notes.push(
		`The integration branch is a guess: ${ciBranch.name} (${ciBranch.guess}). It is written as\n` +
			`    ${ciFiles.map((f) => (f === 'scripts/lib/board.mjs' ? 'MAIN_BRANCH in scripts/lib/board.mjs' : 'the push and pull_request branches in .github/workflows/gates.yml')).join(' and ')}. If it is wrong, edit ${ciFiles.length > 1 ? 'both' : 'it'}.`,
	);
}

// --- the record of what was installed, and the kept files older than this payload ---
for (const p of opts.refresh) {
	if (!copied.has(p)) {
		notes.push(`--refresh ${p}: this run installs no file at that path, so nothing was refreshed.`);
	}
}
/** For a list of kept files that holds any of PARSER_FILES: the unit they belong to, and the one command for it. */
const unitLine = (files) =>
	files.some((f) => PARSER_FILES.includes(f))
		? `\n    ${PARSER_FILES.join(', ')} are one unit: a check of one version does not run\n` +
			'    with the library of another. Take them with `--refresh scripts/lib/ts-decls.mjs`, which\n' +
			'    refreshes all four (so does `--refresh` of any one of them).'
		: '';
if (staleFiles.length) {
	notes.push(
		'These installed files are older than this repo-gates payload, and this run kept them:\n' +
			staleFiles.map((f) => `      ${f}`).join('\n') +
			'\n    To take the new version of one, re-run with --refresh <path> (repeatable). It overwrites\n' +
			'    that file, so any edit made to it is lost: read `git diff` before you commit.' +
			unitLine(staleFiles),
	);
}
if (unrecordedFiles.length) {
	notes.push(
		`These installed files differ from this repo-gates payload, and ${RECORD} has no entry\n` +
			'    for them (they were installed before the record existed), so this run cannot tell an old\n' +
			'    copy from an edit made on purpose:\n' +
			unrecordedFiles.map((f) => `      ${f}`).join('\n') +
			"\n    This list is printed once: the record now holds this payload's version for them. To take\n" +
			'    the new version of one, re-run with --refresh <path>, then read `git diff`.' +
			unitLine(unrecordedFiles),
	);
}
// The script of the old docledger layer, once the owner removed it, leaves the record too.
if (!layers.oldDocledger) delete recordAfter[OLD_DOCLEDGER_SCRIPT];
if (!sameFiles(recordBefore ?? {}, recordAfter)) {
	if (!opts.dryRun) writeFileSync(join(root, RECORD), recordText(recordAfter));
	done.push(RECORD);
}

// ---------------------------------------------------------------- report ---

const source = sourceFacts(PAYLOAD);
if (planOnly) {
	const json = planJson({ d, root, source, layers, hooks, receipts, drift: opts.drift, gates, hostEdits, hostLines, missing, notes, hostChoices });
	process.stdout.write(`${JSON.stringify(json, null, 2)}\n`);
	process.exit(0);
}

const out = [];
out.push(`repo-gates${opts.dryRun ? ' (dry run — nothing written)' : ''}`);
out.push(sourceLineOf(source));
out.push(`  repo         ${root}`);
out.push(`  manager      ${d.pm.name}`);
out.push(`  hooks        ${hooks.summary}`);
out.push(`  detected     ${detectedLine(d)}`);
out.push('');
out.push('  layers:');
for (const l of layers.lines) out.push(`    ${l}`);
out.push('');
out.push(`  gate set (${gates.length}), cheapest first:`);
for (const g of gates) out.push(`    ${g.name.padEnd(16)} ${g.cmd}`);
out.push('');
if (hostLines.length) {
	out.push('  host files:');
	for (const l of hostLines) out.push(`    ${l}`);
}
if (done.length) {
	out.push('  wrote:');
	for (const f of done) out.push(`    + ${f}`);
}
if (skipped.length) {
	out.push('  skipped:');
	for (const f of skipped) out.push(`    - ${f}`);
}
if (notes.length) {
	out.push('');
	out.push('  notes:');
	for (const n of notes) out.push(`    ! ${n}`);
}
out.push('');
out.push(`  from now on:  ${gatesCmd} && git push`);
out.push('');
process.stdout.write(`${out.join('\n')}\n`);
