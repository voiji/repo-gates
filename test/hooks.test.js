// Hooks-path ownership: who owns core.hooksPath decides what `init` may write.
// The decision is a pure function (lib/hooks.js), unit-tested on synthetic
// layouts first; then the installer runs in real scratch repos: git's default
// dir, a real `bd init` host with a real lefthook, and owners it must refuse.
import './lib/home.js';
import { bdSkip } from './lib/bd.js';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { borrow } from './lib/borrow.js';
import { bdEnv as homeEnv, bdHome } from './lib/home.js';
import { CHAIN_MARKER, classifyHookFile, decideHooks, declaredHooks } from '../lib/hooks.js';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'repo-gates.js');

// ----------------------------------------------------------- unit: pure ---

/** The shape of a bd v1.3.4 shim: its whole body sits between the markers. */
const bdShim = (hook, v = '1.3.4') =>
	`#!/usr/bin/env sh\n# --- BEGIN BEADS INTEGRATION v${v} ---\n# This section is managed by beads. Do not remove these markers.\nif command -v bd >/dev/null 2>&1; then\n  bd hooks run ${hook} "$@"\nfi\n# --- END BEADS INTEGRATION v${v} ---\n`;
const lefthookWrapper = (hook) => `#!/bin/sh\ncall_lefthook()\n{\n  lefthook "$@"\n}\n\ncall_lefthook run "${hook}" "$@"\n`;
const BD_HOOKS = ['post-checkout', 'post-merge', 'pre-commit', 'pre-push', 'prepare-commit-msg'];

function state({ hooksPath = '/r/.beads/hooks', dir = '/r/.beads/hooks', entries, exists = true, scope = 'local' } = {}) {
	return {
		toplevel: '/r',
		hooksPath,
		hooksPathOrigin: hooksPath ? 'file:.git/config' : null,
		hooksPathScope: hooksPath ? scope : null,
		hooksDir: dir,
		defaultDir: '/r/.git/hooks',
		bdDir: '/r/.beads/hooks',
		exists,
		mainCheckout: '/r',
		linkedWorktree: false,
		entries: entries ?? BD_HOOKS.map((h) => ({ name: h, dir: false, content: bdShim(h) })),
	};
}
const WANT = { lefthook: true, installable: true, declared: ['pre-commit', 'pre-merge-commit', 'commit-msg', 'pre-push'] };

test("unit: core.hooksPath unset, or set to git's own dir, is the default owner: lefthook install as before", () => {
	const unset = decideHooks(state({ hooksPath: null, dir: '/r/.git/hooks', entries: [] }), WANT);
	assert.equal(unset.owner, 'default');
	assert.equal(unset.action, 'lefthook-install');
	const explicit = decideHooks(state({ hooksPath: '.git/hooks', dir: '/r/.git/hooks', entries: [] }), WANT);
	assert.equal(explicit.owner, 'default');
	assert.equal(decideHooks(state({ hooksPath: null, dir: '/r/.git/hooks', entries: [] }), { ...WANT, installable: false }).action, 'none');
});

test("unit: bd owns it: bd's shims are kept, lefthook is chained as <hook>.old or written where bd has no shim", () => {
	const d = decideHooks(state(), WANT);
	assert.equal(d.owner, 'bd');
	assert.equal(d.action, 'bd-chain');
	assert.deepEqual(
		d.writes.map((w) => `${w.file}:${w.as}`),
		['pre-commit.old:chained', 'pre-merge-commit:hook', 'commit-msg:hook', 'pre-push.old:chained'],
	);
	assert.deepEqual(d.kept, BD_HOOKS);
	assert.ok(!d.writes.some((w) => BD_HOOKS.includes(w.file)), 'no bd shim is ever a write target');
	assert.match(d.summary, /shim v1\.3\.4/);
});

test("unit: a re-run over repo-gates' own chain files rewrites them; lefthook's own wrapper is left as wired", () => {
	const entries = [
		...BD_HOOKS.map((h) => ({ name: h, dir: false, content: bdShim(h) })),
		{ name: 'pre-push.old', dir: false, content: `#!/bin/sh\n${CHAIN_MARKER} pre-push\n` },
		{ name: 'commit-msg', dir: false, content: `#!/bin/sh\n${CHAIN_MARKER} commit-msg\n` },
		{ name: 'pre-merge-commit', dir: false, content: lefthookWrapper('pre-merge-commit') },
		{ name: 'pre-commit.backup', dir: false, content: lefthookWrapper('pre-commit') },
	];
	const d = decideHooks(state({ entries }), WANT);
	assert.equal(d.action, 'bd-chain');
	assert.deepEqual(
		d.writes.map((w) => w.file),
		['pre-commit.old', 'commit-msg', 'pre-push.old'],
	);
	assert.match(d.summary, /already wired: pre-merge-commit \(lefthook's own wrapper\)/);
});

test('unit: bd layouts that are not recognised are refused, naming the file', () => {
	const shims = BD_HOOKS.map((h) => ({ name: h, dir: false, content: bdShim(h) }));
	const cases = [
		[[...shims, { name: 'pre-push.old', dir: false, content: '#!/bin/sh\nsleep 120\nexit 0\n' }], /pre-push\.old is not repo-gates' file, and bd runs it on every pre-push/],
		[[...shims, { name: 'pre-commit.old', dir: false, content: lefthookWrapper('pre-commit') }], /pre-commit\.old is not repo-gates' file/],
		[
			shims.map((e) => (e.name === 'pre-push' ? { ...e, content: lefthookWrapper('pre-push') + bdShim('pre-push').replace('#!/usr/bin/env sh\n', '') } : e)),
			/pre-push holds bd's section AND a lefthook call in one file/,
		],
		[[...shims, { name: 'commit-msg', dir: false, content: '#!/bin/sh\nnpx commitlint --edit "$1"\n' }], /commit-msg is neither bd's shim nor lefthook's wrapper/],
		[shims.map((e) => ({ ...e, content: bdShim(e.name, '2.0.0') })), /unknown bd layout: .*\(v2\.0\.0\)/],
		[[...shims.filter((e) => e.name !== 'pre-push'), { name: 'pre-push', dir: true }], /unknown layout: pre-push is a directory/],
		[[...shims, { name: 'pre-push.old', dir: true }], /unknown layout: pre-push\.old is a directory/],
		[[{ name: 'pre-commit', dir: false, content: '#!/bin/sh\nexit 0\n' }], /no hook here carries bd's BEGIN BEADS INTEGRATION marker/],
	];
	for (const [entries, why] of cases) {
		const d = decideHooks(state({ entries }), WANT);
		assert.equal(d.action, 'refuse', String(why));
		assert.equal(d.owner, 'bd');
		assert.match(d.refusal, why);
		assert.match(d.refusal, /hooks path: \/r\/\.beads\/hooks/);
		assert.match(d.refusal, /Nothing was written/);
	}
	assert.match(decideHooks(state({ exists: false, entries: [] }), WANT).refusal, /does not exist/);
});

test("unit: the bd+lefthook-in-one-file layout really loses lefthook's exit status (why it is refused)", () => {
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-hooks-shell-'));
	const f = join(dir, 'pre-push');
	// lefthook's call (red) followed by bd's section, bd absent or present.
	writeFileSync(f, `#!/bin/sh\ncall_lefthook() { return 4; }\ncall_lefthook run "pre-push"\n${bdShim('pre-push').replace('#!/usr/bin/env sh\n', '').replace('bd hooks run pre-push "$@"', 'true')}`);
	chmodSync(f, 0o755);
	assert.equal(classifyHookFile(readFileSync(f, 'utf8')).kind, 'bd+lefthook');
	assert.equal(spawnSync('sh', [f]).status, 0, 'a red lefthook job, and the hook exits 0');
});

test('unit: any other owner is refused with a guess; lefthook-owned custom paths are fine; --no-lefthook never refuses', () => {
	const husky = decideHooks(state({ hooksPath: '.husky/_', dir: '/r/.husky/_', entries: [{ name: 'pre-commit', dir: false, content: '#!/usr/bin/env sh\n. "$(dirname "$0")/h"\n' }] }), WANT);
	assert.equal(husky.action, 'refuse');
	assert.match(husky.refusal, /owner: husky/);
	assert.match(husky.refusal, /hooks path: \.husky\/_/);
	assert.match(husky.refusal, /--no-lefthook/);
	assert.match(husky.refusal, /git config --local --unset core\.hooksPath/);

	const custom = decideHooks(state({ hooksPath: '.githooks', dir: '/r/.githooks', entries: [{ name: 'pre-commit', dir: false, content: '#!/bin/sh\nmake lint\n' }] }), WANT);
	assert.match(custom.refusal, /owner: unknown\n/);
	const global = decideHooks(state({ hooksPath: '~/hooks', dir: '/g/hooks', scope: 'global', entries: [] }), WANT);
	assert.match(global.refusal, /owner: unknown \(set in global git config/);
	assert.match(global.refusal, /git config --global --unset core\.hooksPath/);
	const otherBd = decideHooks(state({ hooksPath: '/elsewhere/.beads/hooks', dir: '/elsewhere/.beads/hooks', entries: [{ name: 'pre-commit', dir: false, content: bdShim('pre-commit') }] }), WANT);
	assert.match(otherBd.refusal, /owner: bd, but for another checkout than \/r/);

	const lh = decideHooks(state({ hooksPath: '.hooks', dir: '/r/.hooks', entries: [{ name: 'pre-push', dir: false, content: lefthookWrapper('pre-push') }] }), WANT);
	assert.equal(lh.owner, 'lefthook');
	assert.equal(lh.action, 'lefthook-install-force');

	assert.equal(decideHooks(state({ hooksPath: '.husky/_', dir: '/r/.husky/_', entries: [] }), { ...WANT, lefthook: false }).action, 'none');
});

test('unit: default dir: a foreign hook at a name lefthook.yml declares is refused; one at another name is noted and left', () => {
	const entries = [
		{ name: 'pre-commit.sample', dir: false, content: '#!/bin/sh\nexit 0\n' },
		{ name: 'pre-push', dir: false, content: '#!/bin/sh\nmake check\n' },
		{ name: 'commit-msg', dir: false, content: '#!/bin/sh\nnpx commitlint --edit "$1"\n' },
		{ name: 'post-commit', dir: false, content: '#!/bin/sh\ngit lfs post-commit "$@"\n' },
		{ name: 'pre-commit', dir: false, content: lefthookWrapper('pre-commit') },
	];
	const d = decideHooks(state({ hooksPath: null, dir: '/r/.git/hooks', entries }), WANT);
	assert.equal(d.action, 'refuse');
	assert.match(d.refusal, /owner: git's default hooks dir, already holding hooks lefthook would replace/);
	assert.match(d.refusal, /why: \/r\/\.git\/hooks\/pre-push, \/r\/\.git\/hooks\/commit-msg are hooks lefthook\.yml will declare/);
	assert.match(d.refusal, /rename each to <hook>\.old, where git never runs it/);
	assert.match(d.refusal, /move what each runs into lefthook\.yml as a command under that hook/);
	assert.match(d.refusal, /re-run with --no-lefthook/);
	assert.doesNotMatch(d.refusal, /pre-commit|post-commit/, "the sample, lefthook's wrapper and an undeclared hook are not in the way");

	const ok = decideHooks(state({ hooksPath: null, dir: '/r/.git/hooks', entries: entries.filter((e) => !['pre-push', 'commit-msg'].includes(e.name)) }), WANT);
	assert.equal(ok.action, 'lefthook-install');
	assert.deepEqual(ok.notes, ['/r/.git/hooks/post-commit: lefthook.yml declares no such hook, so lefthook leaves it\n    alone and it keeps running as before.']);
	assert.equal(decideHooks(state({ hooksPath: null, dir: '/r/.git/hooks', entries }), { ...WANT, lefthook: false }).action, 'none');
});

// ---------------------------------- unit: bd's shims in git's default dir ---
// `bd hooks install` (no flag) writes bd's shims into .git/hooks and sets no
// core.hooksPath; the chain used under .beads/hooks applies there unchanged.

const dflt = (entries, over = {}) => state({ hooksPath: null, dir: '/r/.git/hooks', entries, ...over });
const bdShims = () => BD_HOOKS.map((h) => ({ name: h, dir: false, content: bdShim(h) }));

test("unit: bd's shims in git's default dir (core.hooksPath unset) are chained, not refused; the layout says where", () => {
	const d = decideHooks(dflt(bdShims()), WANT);
	assert.equal(d.owner, 'bd');
	assert.equal(d.layout, 'default');
	assert.equal(d.action, 'bd-chain');
	assert.equal(d.dir, '/r/.git/hooks');
	assert.deepEqual(
		d.writes.map((w) => `${w.file}:${w.as}`),
		['pre-commit.old:chained', 'pre-merge-commit:hook', 'commit-msg:hook', 'pre-push.old:chained'],
		'bd has no shim for pre-merge-commit and commit-msg: the chain file is the hook',
	);
	assert.deepEqual(d.kept, BD_HOOKS);
	assert.ok(!d.writes.some((w) => BD_HOOKS.includes(w.file)), 'no bd shim is ever a write target');
	assert.match(d.summary, /bd's shims sit in git's default \/r\/\.git\/hooks \(core\.hooksPath unset\), shim v1\.3\.4/);
	// The same dir named explicitly by core.hooksPath is the same layout.
	const explicit = decideHooks(dflt(bdShims(), { hooksPath: '.git/hooks' }), WANT);
	assert.equal(explicit.action, 'bd-chain');
	assert.equal(explicit.layout, 'default');
	// bd's own dir keeps its layout name.
	assert.equal(decideHooks(state(), WANT).layout, 'beads');
});

test("unit: default dir, a re-run over repo-gates' own chain files rewrites them (the second init writes nothing new)", () => {
	const entries = [
		...bdShims(),
		{ name: 'pre-push.old', dir: false, content: `#!/bin/sh\n${CHAIN_MARKER} pre-push\n` },
		{ name: 'pre-commit.old', dir: false, content: `#!/bin/sh\n${CHAIN_MARKER} pre-commit\n` },
		{ name: 'commit-msg', dir: false, content: `#!/bin/sh\n${CHAIN_MARKER} commit-msg\n` },
	];
	const d = decideHooks(dflt(entries), WANT);
	assert.equal(d.action, 'bd-chain');
	assert.deepEqual(
		d.writes.map((w) => w.file),
		['pre-commit.old', 'pre-merge-commit', 'commit-msg', 'pre-push.old'],
	);
});

test('unit: default dir, the .beads/hooks safeguards hold: each layout is a refusal naming the file', () => {
	const shims = bdShims();
	const cases = [
		[[...shims, { name: 'pre-push.old', dir: false, content: '#!/bin/sh\nsleep 120\nexit 0\n' }], /pre-push\.old is not repo-gates' file, and bd runs it on every pre-push/],
		[[...shims, { name: 'pre-commit.old', dir: false, content: lefthookWrapper('pre-commit') }], /pre-commit\.old is not repo-gates' file/],
		[
			shims.map((e) => (e.name === 'pre-push' ? { ...e, content: lefthookWrapper('pre-push') + bdShim('pre-push').replace('#!/usr/bin/env sh\n', '') } : e)),
			/pre-push holds bd's section AND a lefthook call in one file/,
		],
		[[...shims, { name: 'commit-msg', dir: false, content: '#!/bin/sh\nnpx commitlint --edit "$1"\n' }], /commit-msg is neither bd's shim nor lefthook's wrapper/],
		[shims.map((e) => ({ ...e, content: bdShim(e.name, '2.0.0') })), /unknown bd layout: .*pre-commit \(v2\.0\.0\)/],
		[[...shims.filter((e) => e.name !== 'pre-push'), { name: 'pre-push', dir: true }], /unknown layout: pre-push is a directory/],
		[[...shims, { name: 'pre-push.old', dir: true }], /unknown layout: pre-push\.old is a directory/],
		// mixed: some declared hooks are bd's, one belongs to a third tool
		[shims.map((e) => (e.name === 'pre-push' ? { ...e, content: '#!/bin/sh\nmake check\n' } : e)), /pre-push is neither bd's shim nor lefthook's wrapper/],
	];
	for (const [entries, why] of cases) {
		const d = decideHooks(dflt(entries), WANT);
		assert.equal(d.action, 'refuse', String(why));
		assert.equal(d.owner, 'bd');
		assert.match(d.refusal, why);
		assert.match(d.refusal, /resolves to: \/r\/\.git\/hooks/);
		assert.match(d.refusal, /bd hooks install` \(it keeps content/);
		assert.match(d.refusal, /Nothing was written/);
	}
});

test('unit: classifyHookFile: a bd shim is clean only when nothing but the #! line, blanks and comments sit outside its section', () => {
	const shim = bdShim('pre-commit');
	const body = shim.replace('#!/usr/bin/env sh\n', '');
	assert.equal(classifyHookFile(shim).kind, 'bd', 'a shim exactly as bd writes it');
	assert.equal(classifyHookFile(`#!/usr/bin/env sh\n\n# note\n   # indented note\n${body}\n# after\n\n`).kind, 'bd', 'blank and comment lines only');
	assert.equal(classifyHookFile(body).kind, 'bd', 'no #! line at all');
	const above = classifyHookFile(`#!/usr/bin/env sh\nexit 0\n${body}`);
	assert.equal(above.kind, 'bd-stray');
	assert.deepEqual(above.stray, { line: 2, text: 'exit 0' });
	const below = classifyHookFile(`${shim}echo after\n`);
	assert.equal(below.kind, 'bd-stray');
	assert.deepEqual(below.stray, { line: shim.split('\n').length, text: 'echo after' });
	// the #! line counts only as the first line; anything else on it is a command
	assert.deepEqual(classifyHookFile(`echo hi\n${shim}`).stray, { line: 1, text: 'echo hi' });
	assert.equal(classifyHookFile(`# c\n#!/bin/sh\n${body}`).kind, 'bd', 'a #! line past line 1 is a comment');
	// a lefthook call keeps its own, more specific kind
	assert.equal(classifyHookFile(`#!/bin/sh\ncall_lefthook run "pre-commit"\n${body}`).kind, 'bd+lefthook');
});

test('unit: classifyHookFile: the marker lines must be exactly one BEGIN and one END, in order, same version', () => {
	const body = bdShim('pre-commit').replace('#!/usr/bin/env sh\n', '');
	const begin = '# --- BEGIN BEADS INTEGRATION v1.3.4 ---';
	const end = '# --- END BEADS INTEGRATION v1.3.4 ---';
	// D-a: a fake BEGIN above a stray line used to make the stray line look like bd's section
	const fake = classifyHookFile(`#!/usr/bin/env sh\n${begin}\nexit 0\n${body}`);
	assert.equal(fake.kind, 'bd-unknown');
	assert.match(fake.version, /2 BEGIN and 1 END marker lines/);
	assert.match(classifyHookFile(`${body}${end}\n`).version, /1 BEGIN and 2 END marker lines/);
	assert.match(classifyHookFile(`#!/bin/sh\n${end}\n${begin}\n`).version, /END marker line comes before the BEGIN/);
	assert.match(classifyHookFile(body.replace(`${end}`, '# --- END BEADS INTEGRATION v1.3.5 ---')).version, /BEGIN marker is v1\.3\.4 and the END marker v1\.3\.5/);
	assert.equal(classifyHookFile(`#!/bin/sh\n${begin}\n`).kind, 'bd-unknown', 'BEGIN without END');
});

test('unit: classifyHookFile: blank and comment lines are decided as sh does, not as JavaScript trim() does', () => {
	const body = bdShim('pre-commit').replace('#!/usr/bin/env sh\n', '');
	// D-b: sh runs `; exit 0` after a command-not-found on a line that starts with these
	for (const [name, c] of [
		['no-break space', '\u00a0'],
		['vertical tab', '\v'],
		['form feed', '\f'],
		['ideographic space', '\u3000'],
	]) {
		const k = classifyHookFile(`#!/usr/bin/env sh\n${c}#; exit 0\n${body}`);
		assert.equal(k.kind, 'bd-stray', name);
		assert.equal(k.stray.line, 2, name);
		const blank = classifyHookFile(`#!/usr/bin/env sh\n${c}\n${body}`);
		assert.equal(blank.kind, 'bd-stray', `${name} alone is not a blank line`);
	}
	// a tab-indented real comment, and a comment ending in a backslash, are comments to sh
	assert.equal(classifyHookFile(`#!/usr/bin/env sh\n\t# note\n \t# note \\\n${body}`).kind, 'bd');
	// L-b: a #! line below line 1 is a comment
	assert.equal(classifyHookFile(`# c\n#!/bin/sh\n${body}`).kind, 'bd');
});

test('unit: classifyHookFile: one marker definition, so CRLF is judged the same by every caller (refused as unknown: the kernel cannot run it)', () => {
	const crlf = bdShim('pre-commit').replace(/\n/g, '\r\n');
	const k = classifyHookFile(crlf);
	assert.equal(k.kind, 'bd-unknown');
	assert.match(k.version, /the #! line ends in a carriage return/);
	const d = decideHooks(dflt(bdShims().map((e) => (e.name === 'pre-push' ? { ...e, content: crlf } : e))), WANT);
	assert.equal(d.action, 'refuse');
	assert.match(d.refusal, /unknown bd layout: pre-push \(the #! line ends in a carriage return/);
	assert.doesNotMatch(d.refusal, /line 4|outside bd's section/, 'it does not name a line inside the section');
});

// The stray-line check judges a shim as `sh` runs it. Each fact below was
// measured with /bin/sh (bash 3.2) and dash; bd 1.3.4 writes no carriage return or NUL.
const SHEBANG = '#!/usr/bin/env sh\n';
const bodyOf = (hook) => bdShim(hook).replace(SHEBANG, '');
const END_LINE = '# --- END BEADS INTEGRATION v1.3.4 ---';

test("unit: a lone carriage return outside bd's section is a stray line, not a blank one", () => {
	const above = classifyHookFile(`${SHEBANG}\r\n${bodyOf('pre-commit')}`);
	assert.equal(above.kind, 'bd-stray');
	assert.equal(above.stray.line, 2);
	const below = classifyHookFile(`${bdShim('pre-commit')}\r\n`);
	assert.equal(below.kind, 'bd-stray', 'the last line: sh exits 127 on it');
	assert.equal(classifyHookFile(`${SHEBANG}  \t \n${bodyOf('pre-commit')}`).kind, 'bd', 'a line of spaces and tabs is still blank');
	const d = decideHooks(dflt(bdShims().map((e) => (e.name === 'pre-push' ? { ...e, content: `${SHEBANG}\r\n${bodyOf('pre-push')}` } : e))), WANT);
	assert.equal(d.action, 'refuse');
	assert.match(d.refusal, /pre-push line 2: `\\r` sits outside bd's section/, 'the refusal shows the carriage return, not an empty pair of quotes');
});

test('unit: a carriage return on the #! line is refused as an unknown layout, and says so', () => {
	const k = classifyHookFile(`#!/usr/bin/env sh\r\n${bodyOf('pre-commit')}`);
	assert.equal(k.kind, 'bd-unknown');
	assert.match(k.version, /^the #! line ends in a carriage return, so the kernel looks for an interpreter named sh plus a carriage return; save the file with LF line endings$/);
	const d = decideHooks(dflt(bdShims().map((e) => (e.name === 'pre-push' ? { ...e, content: `#!/usr/bin/env sh\r\n${bodyOf('pre-push')}` } : e))), WANT);
	assert.equal(d.action, 'refuse');
	assert.match(d.refusal, /unknown bd layout: pre-push \(the #! line ends in a carriage return/);
	// a shim that is CRLF throughout stops sh on `fi\r`: still refused, whether or not it has a #! line
	const crlfBody = bodyOf('pre-commit').replace(/\n/g, '\r\n');
	for (const crlf of [bdShim('pre-commit').replace(/\n/g, '\r\n'), crlfBody]) {
		const c = classifyHookFile(crlf);
		assert.equal(c.kind, 'bd-unknown');
		assert.match(c.version, /carriage return/);
	}
	assert.match(
		classifyHookFile(crlfBody).version,
		/^line 3 inside bd's section has a carriage return, which sh reads as part of a word, so the command it runs changes; save the file with LF line endings$/,
	);
	// a CR on a comment line breaks nothing: BEGIN marker, a comment above, a comment below
	assert.equal(classifyHookFile(bdShim('pre-commit').replace('v1.3.4 ---\n', 'v1.3.4 ---\r\n')).kind, 'bd', 'CR on the BEGIN line only');
	assert.equal(classifyHookFile(`${SHEBANG}# note\r\n${bodyOf('pre-commit')}# after\r\n`).kind, 'bd', 'CR on comment lines');
});

// Measured with /bin/sh, dash and direct execution: a carriage return inside a code line is
// part of a word for sh. In `if comm\rand -v bd` and `bd\rhooks run` bd is not called (exit 0, or 127), and
// before a `;` dash stops with a syntax error.
test("unit: a carriage return in the middle of a code line inside bd's section is refused, and says so", () => {
	const shim = bdShim('pre-commit');
	const mid = [
		['inside the if condition', 'if command -v bd', 'if comm\rand -v bd', 4],
		['inside the bd hooks run line', '  bd hooks run pre-commit', '  bd\rhooks run pre-commit', 5],
		['between two words of a command', 'run pre-commit', 'run\rpre-commit', 5],
	];
	for (const [where, from, to, line] of mid) {
		const c = classifyHookFile(shim.replace(from, to));
		assert.equal(c.kind, 'bd-unknown', where);
		assert.equal(c.version, `line ${line} inside bd's section has a carriage return, which sh reads as part of a word, so the command it runs changes; save the file with LF line endings`, where);
	}
	assert.equal(classifyHookFile(shim.replace('Do not remove', 'Do\rnot remove')).kind, 'bd', 'a carriage return inside a comment line breaks nothing');
	const d = decideHooks(dflt(bdShims().map((e) => (e.name === 'pre-push' ? { ...e, content: bdShim('pre-push').replace('if command -v bd', 'if comm\rand -v bd') } : e))), WANT);
	assert.equal(d.action, 'refuse');
	assert.match(d.refusal, /unknown bd layout: pre-push \(line 4 inside bd's section has a carriage return/);
});

test('unit: a carriage return on the END marker line alone is accepted, because sh runs that file whole', () => {
	const endCr = bdShim('pre-commit').replace(`${END_LINE}\n`, `${END_LINE}\r\n`);
	assert.ok(endCr.includes(`${END_LINE}\r\n`));
	assert.deepEqual(classifyHookFile(endCr), { kind: 'bd', version: 'v1.3.4' });
	assert.equal(decideHooks(dflt(bdShims().map((e) => (e.name === 'pre-push' ? { ...e, content: endCr } : e))), WANT).action, 'bd-chain');
});

test('unit: a NUL byte on the first line of a bd shim is refused as an unknown layout', () => {
	const k = classifyHookFile(`#!/usr/bin/env sh\0\n${bodyOf('pre-commit')}`);
	assert.equal(k.kind, 'bd-unknown');
	assert.equal(k.version, NUL_REASON);
	const d = decideHooks(dflt(bdShims().map((e) => (e.name === 'pre-push' ? { ...e, content: `#!/usr/bin/env sh\0\n${bodyOf('pre-push')}` } : e))), WANT);
	assert.equal(d.action, 'refuse');
	assert.match(d.refusal, /unknown bd layout: pre-push \(the first line contains a NUL byte/);
});

// Measured with /bin/sh (bash 3.2), dash and direct execution, a fake bd on PATH: a NUL on the
// first line makes /bin/sh exit 126 without calling bd (dash runs it); a NUL on any later line, in a comment
// or in a code line (`b\0d`, `pre-comm\0it`), ran every time, with bd called as `hooks run pre-commit`.
const NUL_REASON = 'the first line contains a NUL byte, and the macOS /bin/sh refuses to run a file with one there (exit 126, bd is not called); remove it';
test('unit: a NUL byte is refused on the first line only, where the measured /bin/sh fails', () => {
	const shim = bdShim('pre-commit');
	const rows = [
		['on the #! line', shim.replace('env sh\n', 'env sh\0\n'), 'bd-unknown'],
		['on the first line of a file with no #! line', `# note\0\n${bodyOf('pre-commit')}`, 'bd-unknown'],
		['in a comment line inside the section', shim.replace('managed by', 'man\0aged by'), 'bd'],
		['at the end of a comment line inside the section', shim.replace('markers.\n', 'markers.\0\n'), 'bd'],
		['in a code line inside the section, mid word of the bd command', shim.replace('  bd hooks', '  b\0d hooks'), 'bd'],
		['at the end of a code line inside the section', shim.replace('fi\n#', 'fi\0\n#'), 'bd'],
		['in a comment after the END marker', `${shim}# after\0\n`, 'bd'],
	];
	for (const [where, content, kind] of rows) {
		const k = classifyHookFile(content);
		assert.equal(k.kind, kind, `a NUL ${where}`);
		if (kind === 'bd-unknown') assert.equal(k.version, NUL_REASON, `a NUL ${where}`);
	}
});

test("unit: a bd shim that carries the chain marker line is bd's file, and repo-gates' own chain files are still its own", () => {
	const marked = `${SHEBANG}${CHAIN_MARKER} pre-commit\n${bodyOf('pre-commit')}`;
	assert.deepEqual(classifyHookFile(marked), { kind: 'bd', version: 'v1.3.4' });
	const d = decideHooks(dflt(bdShims().map((e) => (e.name === 'pre-push' ? { ...e, content: marked } : e))), WANT);
	assert.equal(d.action, 'bd-chain');
	assert.ok(
		d.writes.some((w) => w.file === 'pre-push.old'),
		"bd's shim is chained behind, never a write target",
	);
	assert.ok(!d.writes.some((w) => w.file === 'pre-push'));
	// the installer's own file, as it writes it (payload/hooks/lefthook-chain.sh), whatever it says about BEADS
	const chain = readFileSync(join(dirname(CLI), '..', 'payload/hooks/lefthook-chain.sh'), 'utf8').replace(/@@HOOK@@/g, 'pre-push');
	assert.deepEqual(classifyHookFile(chain), { kind: 'repo-gates' });
});

test("unit: classifyHookFile: the documented limit, a line INSIDE bd's section is not checked", () => {
	// This pins a decision, not a wish: the check covers what surrounds bd's
	// section, not what is in it. Pinning the inside to one bd release would turn
	// every host into a refusal on a bd patch release; bd rewrites the inside on
	// upgrade. Changing this assertion is a change of that decision.
	const inside = bdShim('pre-commit').replace('if command -v bd', 'exit 0\nif command -v bd');
	assert.ok(inside.includes('exit 0\nif command'));
	assert.equal(classifyHookFile(inside).kind, 'bd');
});

test('unit: a bd shim with a line outside its section is refused in both layouts, naming file and line; undeclared shims are not looked at', () => {
	const stray = (hook, e) => (e.name === hook ? { ...e, content: `#!/usr/bin/env sh\nexit 0\n${e.content.replace('#!/usr/bin/env sh\n', '')}` } : e);
	for (const [mk, dirName] of [
		[(es) => dflt(es), '/r/.git/hooks'],
		[(es) => state({ entries: es }), '/r/.beads/hooks'],
	]) {
		const d = decideHooks(mk(bdShims().map((e) => stray('pre-push', e))), WANT);
		assert.equal(d.action, 'refuse', dirName);
		assert.equal(d.owner, 'bd');
		assert.match(d.refusal, new RegExp(`${dirName}/pre-push line 2: \`exit 0\``));
		assert.match(d.refusal, /outside bd's section.*end the hook before bd runs the chained pre-push\.old, or run after it/);
		assert.match(d.refusal, /move the line into a lefthook job, or remove it, then run init again/);
		assert.match(d.refusal, /Nothing was written/);
		// pre-commit is the shim commit-msg's chain file depends on, even when only commit-msg is declared
		const pc = decideHooks(mk(bdShims().map((e) => stray('pre-commit', e))), { ...WANT, declared: ['commit-msg'] });
		assert.equal(pc.action, 'refuse');
		assert.match(pc.refusal, /pre-commit line 2: `exit 0`/);
		// a stray line in a shim at a hook nothing chains behind changes nothing
		assert.equal(decideHooks(mk(bdShims().map((e) => stray('post-checkout', e))), WANT).action, 'bd-chain');
		assert.equal(decideHooks(mk(bdShims().map((e) => stray('pre-commit', e))), { ...WANT, declared: ['pre-push'] }).action, 'bd-chain');
	}
});

test("unit: default dir, bd's shims only at hooks lefthook.yml does not declare: still bd's layout, chained where declared", () => {
	const d = decideHooks(dflt(bdShims()), { ...WANT, declared: ['commit-msg'] });
	assert.equal(d.action, 'bd-chain');
	assert.deepEqual(
		d.writes.map((w) => w.file),
		['commit-msg'],
	);
});

test('unit: default dir without a bd marker anywhere, and --no-lefthook, decide exactly as before', () => {
	assert.equal(decideHooks(dflt([{ name: 'pre-push', dir: false, content: '#!/bin/sh\nmake check\n' }]), WANT).action, 'refuse');
	assert.equal(decideHooks(dflt([{ name: 'pre-push', dir: false, content: '#!/bin/sh\nmake check\n' }]), WANT).owner, "git's default hooks dir, already holding hooks lefthook would replace");
	assert.equal(decideHooks(dflt([{ name: 'pre-commit', dir: false, content: lefthookWrapper('pre-commit') }]), WANT).action, 'lefthook-install');
	assert.equal(decideHooks(dflt(bdShims()), { ...WANT, lefthook: false }).action, 'none');
	assert.equal(decideHooks(dflt(bdShims()), { ...WANT, installable: false }).action, 'none', 'lefthook not a dependency: nothing written');
	assert.deepEqual(decideHooks(dflt(bdShims()), { ...WANT, installable: false }).writes, []);
});

test('unit: default dir, lefthook not a dependency: nothing is written there, so even a bd shim of an unknown version is not refused', () => {
	const odd = bdShims().map((e) => ({ ...e, content: bdShim(e.name, '2.0.0') }));
	const d = decideHooks(dflt(odd), { ...WANT, installable: false });
	assert.equal(d.action, 'none');
	assert.deepEqual(d.writes, []);
	assert.equal(decideHooks(dflt(odd), WANT).action, 'refuse', 'with lefthook a dependency it is still refused');
});

test("unit: a linked worktree reads the main checkout's default dir: same decision", () => {
	const d = decideHooks({ ...dflt(bdShims(), { dir: '/m/.git/hooks' }), defaultDir: '/m/.git/hooks', toplevel: '/wt', mainCheckout: '/m', linkedWorktree: true }, WANT);
	assert.equal(d.action, 'bd-chain');
	assert.equal(d.dir, '/m/.git/hooks');
});

test('unit: from a linked worktree, the main checkout\'s bd hooks dir is refused with "init runs from the main checkout"', () => {
	const d = decideHooks(
		{ ...state({ hooksPath: '/m/.beads/hooks', dir: '/m/.beads/hooks', entries: [{ name: 'pre-commit', dir: false, content: bdShim('pre-commit') }] }), mainCheckout: '/m', linkedWorktree: true },
		WANT,
	);
	assert.equal(d.action, 'refuse');
	assert.match(d.refusal, /owner: bd, for the main checkout \/m \(this is a linked worktree\)/);
	assert.match(d.refusal, /init runs from the main checkout: re-run it in \/m, not in this linked worktree/);
});

test('unit: declaredHooks reads top-level git hook keys only', () => {
	assert.deepEqual(declaredHooks('pre-push:\n  commands:\n    x:\n      run: y\nsome-key: 1\ncommit-msg:\n'), ['commit-msg', 'pre-push']);
	assert.deepEqual(declaredHooks(''), []);
});

// ------------------------------------------------- integration helpers ---

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const cleanEnv = (extra = {}) => {
	const env = homeEnv(extra);
	delete env.HOOK_RECEIPTS_CUTOFF;
	delete env.PUBLISHED_REF;
	return env;
};
const init = (cwd, args = [], env = {}) => spawnSync(process.execPath, [CLI, 'init', ...args], { cwd, encoding: 'utf8', env: cleanEnv(env) });

/** Every path in the tree (outside .git), plus git's own view of it. */
function snapshot(dir) {
	const files = [];
	const walk = (rel) => {
		for (const e of readdirSync(join(dir, rel), { withFileTypes: true })) {
			const p = rel ? `${rel}/${e.name}` : e.name;
			if (p === '.git' || p === 'node_modules' || p === '.beads/embeddeddolt') continue;
			if (e.isSymbolicLink()) files.push(`${p}\tlink`);
			else if (e.isDirectory()) walk(p);
			else files.push(`${p}\t${readFileSync(join(dir, p), 'utf8')}`);
		}
	};
	walk('');
	return { files: files.sort(), status: git(dir, 'status', '--porcelain', '--ignored') };
}

function fixture(pkg = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-hooks-'));
	writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'fx', version: '1.0.0', scripts: { test: 'echo ok' }, devDependencies: { lefthook: '^2.0.0' }, ...pkg }, null, 2));
	writeFileSync(join(dir, '.gitignore'), 'node_modules\n');
	git(dir, 'init', '-q', '-b', 'main');
	git(dir, 'config', 'user.email', 'test');
	git(dir, 'config', 'user.name', 't');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'init');
	return dir;
}

// ------------------------------------------- integration: default owner ---

test("default owner: the plan names git's own hooks dir, and lefthook install runs as before", () => {
	const dir = fixture();
	mkdirSync(join(dir, 'node_modules/.bin'), { recursive: true });
	// A stub that records its argv: the default path must call plain `lefthook install`.
	writeFileSync(join(dir, 'node_modules/.bin/lefthook'), `#!/bin/sh\necho "$@" >> "${join(dir, '.git/lefthook-argv')}"\n`);
	chmodSync(join(dir, 'node_modules/.bin/lefthook'), 0o755);
	const dry = init(dir, ['--dry-run']);
	assert.equal(dry.status, 0, dry.stderr);
	assert.match(dry.stdout, /hooks {8}git's default \S+\.git\/hooks — lefthook install/);
	const r = init(dir);
	assert.equal(r.status, 0, r.stderr);
	assert.match(r.stdout, /\+ git hooks installed \(lefthook install\)/);
	assert.equal(readFileSync(join(dir, '.git/lefthook-argv'), 'utf8'), 'install\n');
});

// ------------------------------------------- integration: refused owner ---

test('another owner (husky) is refused by name, before ANY file is written, dry run included', () => {
	const dir = fixture();
	mkdirSync(join(dir, '.husky/_'), { recursive: true });
	writeFileSync(join(dir, '.husky/_/h'), '#!/usr/bin/env sh\n# husky\n');
	writeFileSync(join(dir, '.husky/_/pre-commit'), '#!/usr/bin/env sh\n. "$(dirname "$0")/h"\n');
	writeFileSync(join(dir, '.husky/pre-commit'), 'npm test\n');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'husky');
	git(dir, 'config', 'core.hooksPath', '.husky/_');
	const before = snapshot(dir);
	for (const args of [['--dry-run'], [], ['--force', '--all']]) {
		const r = init(dir, args);
		assert.equal(r.status, 1, `init ${args.join(' ')} must exit non-zero`);
		assert.match(r.stderr, /refusing to install git hooks/);
		assert.match(r.stderr, /hooks path: \.husky\/_ {2}\[local file:\.git\/config\]/);
		assert.match(r.stderr, /owner: husky/);
		assert.match(r.stderr, /re-run with --no-lefthook/);
		assert.equal(r.stdout, '', 'no plan printed: nothing is going to happen');
		assert.deepEqual(snapshot(dir), before, `init ${args.join(' ')} wrote something`);
	}
	assert.ok(!existsSync(join(dir, 'lefthook.yml')));
	// --no-lefthook touches no hook, so it has no owner to defer to.
	const opted = init(dir, ['--no-lefthook']);
	assert.equal(opted.status, 0, opted.stderr);
	assert.match(opted.stdout, /hooks {8}core\.hooksPath = \.husky\/_ — --no-lefthook, hooks not touched/);
	assert.ok(!existsSync(join(dir, 'lefthook.yml')));
	assert.deepEqual(readdirSync(join(dir, '.husky/_')).sort(), ['h', 'pre-commit']);
});

test('an unrecognised custom hooks dir is refused as owner unknown, naming the path', () => {
	const dir = fixture();
	mkdirSync(join(dir, '.githooks'));
	writeFileSync(join(dir, '.githooks/pre-push'), '#!/bin/sh\nmake check\n');
	git(dir, 'config', 'core.hooksPath', '.githooks');
	const before = snapshot(dir);
	const r = init(dir);
	assert.equal(r.status, 1);
	assert.match(r.stderr, /hooks path: \.githooks/);
	assert.match(r.stderr, /owner: unknown\n/);
	assert.deepEqual(snapshot(dir), before);
});

test('default dir holding a foreign hook at a name lefthook.yml declares: refused, nothing written; an undeclared one is noted and kept', () => {
	const dir = fixture();
	mkdirSync(join(dir, 'node_modules/.bin'), { recursive: true });
	writeFileSync(join(dir, 'node_modules/.bin/lefthook'), '#!/bin/sh\nexit 0\n');
	chmodSync(join(dir, 'node_modules/.bin/lefthook'), 0o755);
	const mine = '#!/bin/sh\nmake check\n';
	const lfs = '#!/bin/sh\ngit lfs post-commit "$@"\n';
	writeFileSync(join(dir, '.git/hooks/pre-push'), mine);
	writeFileSync(join(dir, '.git/hooks/post-commit'), lfs);
	const hooksDir = realpathSync(join(dir, '.git/hooks'));
	const gitHooks = () =>
		readdirSync(join(dir, '.git/hooks'))
			.sort()
			.map((f) => `${f}\t${readFileSync(join(dir, '.git/hooks', f), 'utf8')}`);
	const before = snapshot(dir);
	const beforeHooks = gitHooks();
	for (const args of [['--dry-run'], [], ['--force']]) {
		const r = init(dir, args);
		assert.equal(r.status, 1, `init ${args.join(' ')} must exit non-zero`);
		assert.match(r.stderr, /refusing to install git hooks/);
		assert.match(r.stderr, /owner: git's default hooks dir, already holding hooks lefthook would replace/);
		assert.match(r.stderr, new RegExp(`why: ${hooksDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/pre-push is a hook lefthook\\.yml will declare`));
		assert.match(r.stderr, /move what it runs into lefthook\.yml as a command under that hook/);
		assert.match(r.stderr, /re-run with --no-lefthook/);
		assert.doesNotMatch(r.stderr, /post-commit/);
		assert.equal(r.stdout, '');
		assert.deepEqual(snapshot(dir), before, `init ${args.join(' ')} wrote something`);
		assert.deepEqual(gitHooks(), beforeHooks, `init ${args.join(' ')} touched .git/hooks`);
	}
	// The owner moved its hook out of the way: init proceeds, and says what it left.
	rmSync(join(dir, '.git/hooks/pre-push'));
	const r = init(dir);
	assert.equal(r.status, 0, r.stderr);
	assert.match(r.stdout, /post-commit: lefthook\.yml declares no such hook, so lefthook leaves it\n\s+alone and it keeps running as before\./);
	assert.equal(readFileSync(join(dir, '.git/hooks/post-commit'), 'utf8'), lfs);
});

test("a linked worktree whose hooks path is the main checkout's bd dir: refused, init runs from the main checkout", () => {
	const main = fixture();
	mkdirSync(join(main, '.beads/hooks'), { recursive: true });
	writeFileSync(join(main, '.beads/hooks/pre-commit'), bdShim('pre-commit'));
	chmodSync(join(main, '.beads/hooks/pre-commit'), 0o755);
	git(main, 'add', '-A');
	git(main, 'commit', '-qm', 'bd hooks');
	git(main, 'config', 'core.hooksPath', join(realpathSync(main), '.beads/hooks'));
	const wt = `${main}-wt`;
	git(main, 'worktree', 'add', '-q', '-b', 'lane', wt);
	const before = snapshot(wt);
	const r = init(wt);
	assert.equal(r.status, 1);
	assert.match(r.stderr, new RegExp(`owner: bd, for the main checkout ${realpathSync(main).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\(this is a linked worktree\\)`));
	assert.match(r.stderr, /init runs from the main checkout: re-run it in \S+, not in this linked worktree/);
	assert.deepEqual(snapshot(wt), before);
});

// ---------------------------------------------- integration: bd + lefthook ---
// A real `bd init` (bd's own shims) and a real lefthook, borrowed read-only
// through test/lib/borrow.js, as test/oxlint.test.js borrows oxlint.

const { dir: UPSTREAM_MODULES, skip: noLefthook } = borrow(['lefthook/bin/index.js']);

/** bd writes under HOME (machine id, metrics, its own config): keep it out of the real one. */
const bdEnv = (extra = {}) => {
	return cleanEnv({ BD_NON_INTERACTIVE: '1', ...extra });
};
const run = (cwd, cmd, args, env = bdEnv()) => spawnSync(cmd, args, { cwd, encoding: 'utf8', env });

function bdFixture({ lefthookYml, inGitDir = false } = {}) {
	const dir = fixture();
	// inGitDir: `bd init` with its hooks skipped, then `bd hooks install` with no
	// flag: the shims go into .git/hooks and core.hooksPath stays unset.
	const r = run(dir, 'bd', ['init', '-q', '--non-interactive', '--prefix', 'fx', '--skip-agents', ...(inGitDir ? ['--skip-hooks'] : [])]);
	assert.equal(r.status, 0, `bd init: ${r.stderr}`);
	if (inGitDir) {
		const h = run(dir, 'bd', ['hooks', 'install']);
		assert.equal(h.status, 0, `bd hooks install: ${h.stderr}`);
		assert.equal(spawnSync('git', ['config', '--get', 'core.hooksPath'], { cwd: dir, encoding: 'utf8' }).stdout.trim(), '', 'the layout under test has no core.hooksPath');
	}
	mkdirSync(join(dir, 'node_modules/.bin'), { recursive: true });
	symlinkSync(join(UPSTREAM_MODULES, 'lefthook'), join(dir, 'node_modules/lefthook'));
	symlinkSync('../lefthook/bin/index.js', join(dir, 'node_modules/.bin/lefthook'));
	if (lefthookYml) writeFileSync(join(dir, 'lefthook.yml'), lefthookYml);
	git(dir, 'add', '-A');
	assert.equal(run(dir, 'git', ['commit', '-q', '--allow-empty', '-m', 'host setup']).status, 0);
	return dir;
}
const hookBytes = (dir) => Object.fromEntries(readdirSync(join(dir, '.beads/hooks')).map((f) => [f, readFileSync(join(dir, '.beads/hooks', f), 'utf8')]));

test("bd owns core.hooksPath: bd's hooks stay byte-for-byte, and every hook lefthook.yml declares fires behind them", { skip: bdSkip(noLefthook) }, () => {
	// The host declares pre-commit and pre-merge-commit itself (no linter here,
	// so the installer would write neither); each job leaves a mark.
	const mark = (hook) => `${hook}:\n  commands:\n    mark:\n      run: echo ${hook} >> "$(git rev-parse --git-common-dir)/fired"\n`;
	const dir = bdFixture({ lefthookYml: `${mark('pre-commit')}\n${mark('pre-merge-commit')}` });
	assert.match(git(dir, 'config', '--get', 'core.hooksPath'), /\.beads\/hooks$/);
	const bdOwn = hookBytes(dir);
	assert.deepEqual(Object.keys(bdOwn).sort(), BD_HOOKS, 'the bd layout this test was written against');

	const dry = init(dir, ['--dry-run'], { HOME: bdHome() });
	assert.equal(dry.status, 0, dry.stderr);
	assert.match(dry.stdout, /hooks {8}bd owns core\.hooksPath = \S+\.beads\/hooks, shim v\d+\.\d+\.\d+; bd's hooks kept byte-for-byte/);
	assert.deepEqual(hookBytes(dir), bdOwn, 'dry run wrote into the hooks dir');

	const r = init(dir, [], { HOME: bdHome() });
	assert.equal(r.status, 0, r.stderr);
	for (const f of ['pre-commit.old', 'pre-push.old', 'commit-msg', 'pre-merge-commit']) {
		assert.match(r.stdout, new RegExp(`\\+ \\.beads/hooks/${f.replace('.', '\\.')} \\(lefthook`), f);
		const body = readFileSync(join(dir, '.beads/hooks', f), 'utf8');
		assert.ok(body.includes(CHAIN_MARKER), `${f} is repo-gates' chain file`);
		assert.doesNotMatch(body, /@@[A-Z_]+@@/, `${f} has an unfilled placeholder`);
	}
	assert.doesNotMatch(r.stdout, /lefthook install/, 'lefthook install is never run over bd');
	for (const [f, bytes] of Object.entries(bdOwn)) assert.equal(readFileSync(join(dir, '.beads/hooks', f), 'utf8'), bytes, `bd's ${f} changed`);

	// pre-commit + commit-msg: the install commit is receipted.
	git(dir, 'add', '-A');
	const c = run(dir, 'git', ['commit', '-m', 'install repo-gates']);
	assert.equal(c.status, 0, c.stderr);
	assert.equal(git(dir, 'log', '-1', '--format=%(trailers:key=Hook-Receipt,valueonly)'), 'lefthook');

	// pre-merge-commit: a real three-way merge.
	git(dir, 'checkout', '-qb', 'side');
	writeFileSync(join(dir, 'side.txt'), 'side\n');
	git(dir, 'add', 'side.txt');
	assert.equal(run(dir, 'git', ['commit', '-qm', 'side']).status, 0);
	git(dir, 'checkout', '-q', 'main');
	writeFileSync(join(dir, 'main.txt'), 'main\n');
	git(dir, 'add', 'main.txt');
	assert.equal(run(dir, 'git', ['commit', '-qm', 'main']).status, 0);
	const m = run(dir, 'git', ['merge', '--no-ff', '-m', 'merge side', 'side']);
	assert.equal(m.status, 0, m.stderr);
	assert.equal(git(dir, 'log', '-1', '--format=%(trailers:key=Hook-Receipt,valueonly)'), 'lefthook', 'the merge commit is receipted');
	const fired = readFileSync(join(dir, '.git/fired'), 'utf8').split('\n').filter(Boolean);
	assert.deepEqual([...new Set(fired)].sort(), ['pre-commit', 'pre-merge-commit']);
	assert.equal(fired.filter((h) => h === 'pre-merge-commit').length, 1);

	// pre-push: check-gates.sh runs through bd's shim, and its red BLOCKS the push.
	const remote = mkdtempSync(join(tmpdir(), 'repo-gates-hooks-remote-'));
	git(remote, 'init', '-q', '--bare');
	git(dir, 'remote', 'add', 'origin', remote);
	const red = run(dir, 'git', ['push', '-q', 'origin', 'main']);
	assert.notEqual(red.status, 0, 'a push with no gate stamp went through');
	assert.match(red.stdout + red.stderr, /pre-push: no gate stamp/);
	assert.equal(git(remote, 'branch', '--list'), '', 'nothing reached the remote');
	const g = run(dir, 'bash', ['scripts/gates.sh']);
	assert.equal(g.status, 0, g.stdout + g.stderr);
	const green = run(dir, 'git', ['push', '-q', 'origin', 'main']);
	assert.equal(green.status, 0, green.stderr);
	assert.match(green.stdout + green.stderr, /pre-push: gates stamped for \w+ — ok\./);

	// A re-run is idempotent: same files, bd's still untouched.
	const again = init(dir, [], { HOME: bdHome() });
	assert.equal(again.status, 0, again.stderr);
	for (const [f, bytes] of Object.entries(bdOwn)) assert.equal(readFileSync(join(dir, '.beads/hooks', f), 'utf8'), bytes, `bd's ${f} changed on re-run`);
	assert.equal(git(dir, 'status', '--porcelain'), '', 're-run changed a tracked file');

	// Without bd on PATH bd's shim runs nothing, so commit-msg writes no receipt.
	const bin = mkdtempSync(join(tmpdir(), 'repo-gates-hooks-bin-'));
	for (const tool of ['git', 'node']) symlinkSync(execFileSync('sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).trim(), join(bin, tool));
	writeFileSync(join(dir, 'nobd.txt'), 'x\n');
	git(dir, 'add', 'nobd.txt');
	const nobd = run(dir, 'git', ['commit', '-m', 'no bd'], bdEnv({ PATH: `${bin}:/usr/bin:/bin` }));
	assert.equal(nobd.status, 0, nobd.stderr);
	assert.match(nobd.stdout + nobd.stderr, /lefthook-chain: bd is not on PATH, so bd's pre-commit shim ran nothing/);
	assert.equal(git(dir, 'log', '-1', '--format=%(trailers:key=Hook-Receipt,valueonly)'), '');
});

test("bd owns core.hooksPath but a foreign <hook>.old sits in bd's chain position: refused, nothing written", { skip: bdSkip(noLefthook) }, () => {
	const dir = bdFixture();
	writeFileSync(join(dir, '.beads/hooks/pre-push.old'), '#!/bin/sh\nsleep 120\nexit 0\n');
	chmodSync(join(dir, '.beads/hooks/pre-push.old'), 0o755);
	const before = snapshot(dir);
	const r = init(dir, [], { HOME: bdHome() });
	assert.equal(r.status, 1);
	assert.match(r.stderr, /owner: bd\n/);
	assert.match(r.stderr, /pre-push\.old is not repo-gates' file, and bd runs it on every pre-push/);
	assert.deepEqual(snapshot(dir), before);
});

// ----------------------- integration: bd's shims in git's default hooks dir ---

const gitHookBytes = (dir) => {
	const hd = join(dir, '.git/hooks');
	return Object.fromEntries(
		readdirSync(hd)
			.filter((f) => !f.endsWith('.sample'))
			.map((f) => [f, readFileSync(join(hd, f), 'utf8')]),
	);
};
const trailer = (dir) => git(dir, 'log', '-1', '--format=%(trailers:key=Hook-Receipt,valueonly)');

test("bd's shims in .git/hooks (core.hooksPath unset): chained, bd's bytes untouched, every lefthook job RUNS, a second init is unchanged", { skip: bdSkip(noLefthook) }, () => {
	// Each host-declared job leaves a mark and refuses while a file named for it
	// sits in the tree: a refusal proves the job ran, a file's existence would not.
	const job = (hook) => `${hook}:\n  commands:\n    mark:\n      run: echo ${hook} >> "$(git rev-parse --git-common-dir)/fired"\n    refuse:\n      run: test ! -e refuse-${hook}\n`;
	const dir = bdFixture({ inGitDir: true, lefthookYml: `${job('pre-commit')}\n${job('pre-merge-commit')}` });
	const bdOwn = gitHookBytes(dir);
	assert.deepEqual(Object.keys(bdOwn).sort(), BD_HOOKS, 'the bd layout this test was written against');

	const dry = init(dir, ['--dry-run'], { HOME: bdHome() });
	assert.equal(dry.status, 0, dry.stderr);
	assert.match(dry.stdout, /hooks {8}bd's shims sit in git's default \S+\.git\/hooks \(core\.hooksPath unset\), shim v\d+\.\d+\.\d+; bd's hooks kept byte-for-byte/);
	assert.deepEqual(gitHookBytes(dir), bdOwn, 'dry run wrote into the hooks dir');

	const r = init(dir, [], { HOME: bdHome() });
	assert.equal(r.status, 0, r.stderr);
	for (const f of ['pre-commit.old', 'pre-push.old', 'commit-msg', 'pre-merge-commit']) {
		assert.match(r.stdout, new RegExp(`\\+ \\.git/hooks/${f.replace('.', '\\.')} \\(lefthook`), f);
		const body = readFileSync(join(dir, '.git/hooks', f), 'utf8');
		assert.ok(body.includes(CHAIN_MARKER), `${f} is repo-gates' chain file`);
		assert.doesNotMatch(body, /@@[A-Z_]+@@/, `${f} has an unfilled placeholder`);
	}
	assert.doesNotMatch(r.stdout, /lefthook install/, 'lefthook install is never run over bd');
	assert.match(r.stdout, /git's default hooks dir, which is not tracked and not shared: each clone needs\s+`bd hooks install` and `repo-gates init` run in it\./);
	assert.match(r.stdout, /shims run lefthook's jobs only when `bd` is on PATH/);
	for (const [f, bytes] of Object.entries(bdOwn)) assert.equal(readFileSync(join(dir, '.git/hooks', f), 'utf8'), bytes, `bd's ${f} changed`);

	// pre-commit: a commit a lefthook job must refuse IS refused.
	writeFileSync(join(dir, 'refuse-pre-commit'), 'x\n');
	git(dir, 'add', '-A');
	const bad = run(dir, 'git', ['commit', '-m', 'refused']);
	assert.notEqual(bad.status, 0, 'a commit the pre-commit job must refuse went through');
	assert.match(bad.stdout + bad.stderr, /refuse/);
	rmSync(join(dir, 'refuse-pre-commit'));
	git(dir, 'add', '-A');
	const c = run(dir, 'git', ['commit', '-m', 'install repo-gates']);
	assert.equal(c.status, 0, c.stderr);
	assert.equal(trailer(dir), 'lefthook', 'the install commit is receipted');

	// pre-merge-commit: a real three-way merge, refused by lefthook's job, then let through.
	git(dir, 'checkout', '-qb', 'side');
	writeFileSync(join(dir, 'side.txt'), 'side\n');
	git(dir, 'add', 'side.txt');
	assert.equal(run(dir, 'git', ['commit', '-qm', 'side']).status, 0);
	git(dir, 'checkout', '-q', 'main');
	writeFileSync(join(dir, 'main.txt'), 'main\n');
	git(dir, 'add', 'main.txt');
	assert.equal(run(dir, 'git', ['commit', '-qm', 'main']).status, 0);
	// An untracked file in the main tree survives into the merge and trips the job.
	writeFileSync(join(dir, 'refuse-pre-merge-commit'), 'x\n');
	const mbad = run(dir, 'git', ['merge', '--no-ff', '-m', 'merge side', 'side']);
	assert.notEqual(mbad.status, 0, 'a merge the pre-merge-commit job must refuse went through');
	rmSync(join(dir, 'refuse-pre-merge-commit'));
	git(dir, 'merge', '--abort');
	const m = run(dir, 'git', ['merge', '--no-ff', '-m', 'merge side', 'side']);
	assert.equal(m.status, 0, m.stderr);
	assert.equal(trailer(dir), 'lefthook', 'the merge commit is receipted');
	const fired = readFileSync(join(dir, '.git/fired'), 'utf8').split('\n').filter(Boolean);
	assert.deepEqual([...new Set(fired)].sort(), ['pre-commit', 'pre-merge-commit']);
	assert.ok(fired.filter((h) => h === 'pre-merge-commit').length >= 1);

	// pre-push: check-gates.sh runs through bd's shim and .old, its red BLOCKS the push.
	const remote = mkdtempSync(join(tmpdir(), 'repo-gates-hooks-remote-'));
	git(remote, 'init', '-q', '--bare');
	git(dir, 'remote', 'add', 'origin', remote);
	const red = run(dir, 'git', ['push', '-q', 'origin', 'main']);
	assert.notEqual(red.status, 0, 'a push with no gate stamp went through');
	assert.match(red.stdout + red.stderr, /pre-push: no gate stamp/);
	assert.equal(git(remote, 'branch', '--list'), '', 'nothing reached the remote');
	const g = run(dir, 'bash', ['scripts/gates.sh']);
	assert.equal(g.status, 0, g.stdout + g.stderr);
	const green = run(dir, 'git', ['push', '-q', 'origin', 'main']);
	assert.equal(green.status, 0, green.stderr);
	assert.match(green.stdout + green.stderr, /pre-push: gates stamped for \w+ — ok\./);

	// A second init: every hook file unchanged, and it says so.
	const before = { ...gitHookBytes(dir) };
	const again = init(dir, [], { HOME: bdHome() });
	assert.equal(again.status, 0, again.stderr);
	assert.deepEqual(gitHookBytes(dir), before);
	for (const f of ['pre-commit.old', 'pre-push.old', 'commit-msg', 'pre-merge-commit']) {
		assert.match(again.stdout, new RegExp(`\\.git/hooks/${f.replace('.', '\\.')} \\(unchanged\\)`), f);
		assert.doesNotMatch(again.stdout, new RegExp(`\\+ \\.git/hooks/${f.replace('.', '\\.')}`), `${f} was written again`);
	}
	for (const [f, bytes] of Object.entries(bdOwn)) assert.equal(readFileSync(join(dir, '.git/hooks', f), 'utf8'), bytes, `bd's ${f} changed on re-run`);
});

test("bd's shims in .git/hooks but a foreign pre-push.old sits in bd's chain position: refused, naming it, nothing written", { skip: bdSkip(noLefthook) }, () => {
	const dir = bdFixture({ inGitDir: true });
	writeFileSync(join(dir, '.git/hooks/pre-push.old'), '#!/bin/sh\nsleep 120\nexit 0\n');
	chmodSync(join(dir, '.git/hooks/pre-push.old'), 0o755);
	const before = snapshot(dir);
	const beforeHooks = gitHookBytes(dir);
	for (const args of [['--dry-run'], []]) {
		const r = init(dir, args, { HOME: bdHome() });
		assert.equal(r.status, 1, `init ${args.join(' ')}`);
		assert.match(r.stderr, /owner: bd\n/);
		assert.match(r.stderr, /pre-push\.old is not repo-gates' file, and bd runs it on every pre-push/);
		assert.deepEqual(snapshot(dir), before);
		assert.deepEqual(gitHookBytes(dir), beforeHooks, '.git/hooks changed');
	}
});

test("bd's shims in .git/hooks, seen from a linked worktree: the main checkout's hooks dir is resolved through git and chained", { skip: bdSkip(noLefthook) }, () => {
	const main = bdFixture({ inGitDir: true });
	const wt = `${main}-wt`;
	git(main, 'worktree', 'add', '-q', '-b', 'lane', wt);
	symlinkSync(join(main, 'node_modules'), join(wt, 'node_modules'));
	const bdOwn = gitHookBytes(main);
	const r = init(wt, [], { HOME: bdHome() });
	assert.equal(r.status, 0, r.stderr);
	assert.ok(existsSync(join(main, '.git/hooks/pre-push.old')), "the chain file is in the main checkout's hooks dir");
	assert.ok(!existsSync(join(wt, '.git/hooks')), "nothing was joined onto the worktree's .git file");
	for (const [f, bytes] of Object.entries(bdOwn)) assert.equal(readFileSync(join(main, '.git/hooks', f), 'utf8'), bytes, `bd's ${f} changed`);
});

/** sha256 of every file in a hooks dir, by name. */
const hookShas = (hd) =>
	Object.fromEntries(
		readdirSync(hd)
			.sort()
			.map((f) => [
				f,
				createHash('sha256')
					.update(readFileSync(join(hd, f)))
					.digest('hex'),
			]),
	);

for (const [label, inGitDir, rel] of [
	['.beads/hooks', false, '.beads/hooks'],
	['.git/hooks', true, '.git/hooks'],
]) {
	test(`bd's shim in ${label} with \`exit 0\` above its marker: refused naming file and line, the directory is byte-identical`, { skip: bdSkip(noLefthook) }, () => {
		const dir = bdFixture({ inGitDir });
		const pc = join(dir, rel, 'pre-commit');
		const orig = readFileSync(pc, 'utf8');
		writeFileSync(pc, `#!/usr/bin/env sh\nexit 0\n${orig.replace('#!/usr/bin/env sh\n', '')}`);
		const before = hookShas(join(dir, rel));
		const tree = snapshot(dir);
		for (const args of [['--dry-run'], [], ['--force']]) {
			const r = init(dir, args, { HOME: bdHome() });
			assert.equal(r.status, 1, `init ${args.join(' ')}: ${r.stdout}`);
			assert.match(r.stderr, /owner: bd\n/);
			assert.ok(r.stderr.includes(`${join(realpathSync(dir), rel)}/pre-commit line 2: \`exit 0\``), r.stderr);
			assert.match(r.stderr, /move the line into a lefthook job, or remove it, then run init again/);
			assert.deepEqual(hookShas(join(dir, rel)), before, `${rel} changed`);
			assert.deepEqual(snapshot(dir), tree);
		}
	});
}

for (const [label, inGitDir, rel] of [
	['.beads/hooks', false, '.beads/hooks'],
	['.git/hooks', true, '.git/hooks'],
]) {
	const begin = '# --- BEGIN BEADS INTEGRATION v1.3.4 ---';
	for (const [what, make] of [
		['a fake BEGIN marker above `exit 0`', (o) => `#!/usr/bin/env sh\n${begin}\nexit 0\n${o.replace('#!/usr/bin/env sh\n', '')}`],
		['a no-break space then `#; exit 0`', (o) => `#!/usr/bin/env sh\n\u00a0#; exit 0\n${o.replace('#!/usr/bin/env sh\n', '')}`],
	]) {
		test(`bd's shim in ${label} with ${what}: refused naming the file, the directory is byte-identical`, { skip: bdSkip(noLefthook) }, () => {
			const dir = bdFixture({ inGitDir });
			const pc = join(dir, rel, 'pre-commit');
			writeFileSync(pc, make(readFileSync(pc, 'utf8')));
			const before = hookShas(join(dir, rel));
			const tree = snapshot(dir);
			for (const args of [['--dry-run'], [], ['--force']]) {
				const r = init(dir, args, { HOME: bdHome() });
				assert.equal(r.status, 1, `init ${args.join(' ')}: ${r.stdout}`);
				assert.match(r.stderr, /owner: bd\n/);
				assert.ok(r.stderr.includes(`${join(realpathSync(dir), rel)}/pre-commit`) || r.stderr.includes('pre-commit ('), r.stderr);
				assert.deepEqual(hookShas(join(dir, rel)), before, `${rel} changed`);
				assert.deepEqual(snapshot(dir), tree);
			}
		});
	}
}

for (const [label, inGitDir, rel] of [
	['.beads/hooks', false, '.beads/hooks'],
	['.git/hooks', true, '.git/hooks'],
]) {
	test(
		`bd's shim in ${label} with a tab-indented comment and a comment ending in a backslash above its marker: accepted, and the chained job still refuses a commit`,
		{ skip: bdSkip(noLefthook) },
		() => {
			const job = 'pre-commit:\n  commands:\n    refuse:\n      run: test ! -e refuse-pre-commit\n';
			const dir = bdFixture({ inGitDir, lefthookYml: job });
			const pc = join(dir, rel, 'pre-commit');
			writeFileSync(pc, readFileSync(pc, 'utf8').replace('#!/usr/bin/env sh\n', '#!/usr/bin/env sh\n\t# note\n# ends in a backslash \\\n'));
			const r = init(dir, [], { HOME: bdHome() });
			assert.equal(r.status, 0, r.stderr);
			writeFileSync(join(dir, 'refuse-pre-commit'), 'x\n');
			git(dir, 'add', '-A');
			const bad = run(dir, 'git', ['commit', '-m', 'refused']);
			assert.notEqual(bad.status, 0, 'the chained job did not run: the commit went through');
		},
	);
}

test('every bd 1.3.4 shim, exactly as bd writes it, has nothing outside its section but the #! line', { skip: bdSkip(noLefthook) }, () => {
	for (const inGitDir of [false, true]) {
		const dir = bdFixture({ inGitDir });
		for (const f of BD_HOOKS) {
			const c = readFileSync(join(dir, inGitDir ? '.git/hooks' : '.beads/hooks', f), 'utf8');
			assert.equal(classifyHookFile(c).kind, 'bd', f);
			assert.ok(c.startsWith('#!/usr/bin/env sh\n# --- BEGIN BEADS'), f);
			assert.ok(c.endsWith('# --- END BEADS INTEGRATION v1.3.4 ---\n'), f);
		}
	}
});

// In a real bd repository: the same files, through `init` and a real commit.
const SHIM_LAYOUTS = [
	['.beads/hooks', false],
	['.git/hooks', true],
];
const refuseJob = 'pre-commit:\n  commands:\n    refuse:\n      run: test ! -e refuse-pre-commit\n';
/** Rewrite bd's pre-commit shim; init must refuse in every mode and leave the tree byte-identical. */
function refusedFor(label, inGitDir, rel, make, expect) {
	const dir = bdFixture({ inGitDir });
	const pc = join(dir, rel, 'pre-commit');
	writeFileSync(pc, make(readFileSync(pc, 'utf8')));
	const before = hookShas(join(dir, rel));
	const tree = snapshot(dir);
	for (const args of [['--dry-run'], [], ['--force']]) {
		const r = init(dir, args, { HOME: bdHome() });
		assert.equal(r.status, 1, `${label} init ${args.join(' ')}: ${r.stdout}`);
		assert.match(r.stderr, /owner: bd\n/);
		assert.match(r.stderr, expect, r.stderr);
		assert.deepEqual(hookShas(join(dir, rel)), before, `${rel} changed`);
		assert.deepEqual(snapshot(dir), tree);
	}
}

for (const [label, inGitDir] of SHIM_LAYOUTS) {
	test(`bd's shim in ${label} with a carriage return in the middle of its if condition: refused naming the line`, { skip: bdSkip(noLefthook) }, () => {
		refusedFor(label, inGitDir, label, (o) => o.replace('if command -v bd', 'if comm\rand -v bd'), /pre-commit \(line 4 inside bd's section has a carriage return/);
	});
	test(`bd's shim in ${label} with a lone carriage return line above its marker: refused naming the line`, { skip: bdSkip(noLefthook) }, () => {
		refusedFor(label, inGitDir, label, (o) => o.replace(SHEBANG, `${SHEBANG}\r\n`), /pre-commit line 2: `\\r` sits outside bd's section/);
	});
	test(`bd's shim in ${label} with a carriage return on the #! line: refused, saying so`, { skip: bdSkip(noLefthook) }, () => {
		refusedFor(label, inGitDir, label, (o) => o.replace(SHEBANG, '#!/usr/bin/env sh\r\n'), /pre-commit \(the #! line ends in a carriage return/);
	});
	test(`bd's shim in ${label} that is CRLF throughout: refused`, { skip: bdSkip(noLefthook) }, () => {
		refusedFor(label, inGitDir, label, (o) => o.replace(/\n/g, '\r\n'), /pre-commit \(the #! line ends in a carriage return/);
	});
	test(`bd's shim in ${label} with a NUL byte: refused`, { skip: bdSkip(noLefthook) }, () => {
		refusedFor(label, inGitDir, label, (o) => o.replace(SHEBANG, '#!/usr/bin/env sh\0\n'), /pre-commit \(the first line contains a NUL byte/);
	});
	test(`bd's shim in ${label} with a carriage return on its END line only: accepted, and the chained job still refuses a commit`, { skip: bdSkip(noLefthook) }, () => {
		const dir = bdFixture({ inGitDir, lefthookYml: refuseJob });
		const pc = join(dir, label, 'pre-commit');
		writeFileSync(pc, readFileSync(pc, 'utf8').replace(`${END_LINE}\n`, `${END_LINE}\r\n`));
		assert.ok(readFileSync(pc, 'utf8').includes('\r\n'));
		const r = init(dir, [], { HOME: bdHome() });
		assert.equal(r.status, 0, r.stderr);
		writeFileSync(join(dir, 'refuse-pre-commit'), 'x\n');
		git(dir, 'add', '-A');
		const bad = run(dir, 'git', ['commit', '-m', 'refused']);
		assert.notEqual(bad.status, 0, 'the chained job did not run: the commit went through');
		assert.match(bad.stdout + bad.stderr, /refuse/);
	});
	test(`bd's shim in ${label} carrying the chain marker line is chained behind, never overwritten; a second init reports the chain files unchanged`, { skip: bdSkip(noLefthook) }, () => {
		const dir = bdFixture({ inGitDir, lefthookYml: refuseJob });
		const pc = join(dir, label, 'pre-commit');
		const marked = readFileSync(pc, 'utf8').replace(SHEBANG, `${SHEBANG}${CHAIN_MARKER} pre-commit\n`);
		writeFileSync(pc, marked);
		const first = init(dir, [], { HOME: bdHome() });
		assert.equal(first.status, 0, first.stderr);
		assert.equal(readFileSync(pc, 'utf8'), marked, "bd's shim, section included, is byte-for-byte");
		assert.match(readFileSync(join(dir, label, 'pre-commit.old'), 'utf8'), /^#!\/bin\/sh\n# repo-gates:lefthook-chain pre-commit\n/);
		const chain = hookShas(join(dir, label));
		const second = init(dir, [], { HOME: bdHome() });
		assert.equal(second.status, 0, second.stderr);
		assert.match(second.stdout, /unchanged/);
		assert.deepEqual(hookShas(join(dir, label)), chain, 'a second init changes no hook file');
	});
}
