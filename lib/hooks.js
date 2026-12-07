// Who owns this repository's git hooks, and what `init` may do about it.
//
// Decided BEFORE anything is written, because the wrong answer is silent: a
// hook written where git does not look never runs, and a hook written over
// another tool's hook switches that tool off. `readHooksState` reads the repo;
// `decideHooks` is pure, so every layout below has a unit test without a repo.
//
// Measured against bd 1.3.4 and lefthook 2.1.12:
// - `bd init` sets core.hooksPath to `<repo>/.beads/hooks` and writes one shim
//   per hook it handles. Each shim is a section between `# --- BEGIN BEADS
//   INTEGRATION v<x.y.z> ---` and the matching END line; bd keeps any content
//   outside those markers. The stray-line check covers what surrounds that
//   section, not what is in it: bd rewrites the inside on upgrade.
// - bd's shim runs `bd hooks run <hook>`, which runs `<hooks dir>/<hook>.old`
//   (bd's "chained hook"), passes it the hook's arguments and stdin, and
//   returns its exit status. That is bd's own chaining, and the one used here.
// - `bd hooks install` with no flag writes the same shims into git's default
//   hooks dir and sets no core.hooksPath; with core.hooksPath unset, `bd hooks
//   run` runs `.git/hooks/<hook>.old` just the same (also from a linked worktree).
// - The shim does nothing at all when bd is not on PATH, the chained hook
//   included.
// - `lefthook install` refuses a custom hooks path; with `--force` it renames
//   bd's shim to `<hook>.old` and writes its own, and lefthook never runs
//   `.old` files, so bd's hook stops running.
// - Appending bd's section after lefthook's call (or lefthook's after bd's) in
//   ONE file leaves the exit status to the part that runs last; bd's part ends
//   in an `if` that exits 0, so a red lefthook job then blocks nothing.
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

/** Hook names git runs on the client side. Anything else in a hooks dir is
 *  not a hook. */
export const GIT_HOOKS = [
	'applypatch-msg',
	'pre-applypatch',
	'post-applypatch',
	'pre-commit',
	'pre-merge-commit',
	'prepare-commit-msg',
	'commit-msg',
	'post-commit',
	'pre-rebase',
	'post-checkout',
	'post-merge',
	'pre-push',
	'post-rewrite',
	'push-to-checkout',
	'pre-auto-gc',
	'reference-transaction',
	'fsmonitor-watchman',
	'sendemail-validate',
	'post-index-change',
];

/** The bd shim major version whose layout and chaining were measured. */
export const BD_SHIM_MAJOR = 1;
/** The line repo-gates' own chain file carries; how it knows the file is its. */
export const CHAIN_MARKER = '# repo-gates:lefthook-chain';

// One definition of a marker line, used by `markers` for every judgement. A
// trailing carriage return is allowed by the pattern so a marker line from a
// CRLF file is SEEN as a marker, never mistaken for stray text. A CR on a marker
// line is itself harmless: `sh` reads the line as a comment (measured).
const BD_BEGIN_LINE = /^# --- BEGIN BEADS INTEGRATION v(\d+)\.(\d+)\.(\d+) ---(\r?)$/;
const BD_END_LINE = /^# --- END BEADS INTEGRATION v(\d+)\.(\d+)\.(\d+) ---(\r?)$/;
// What `sh` treats as blank or comment: spaces and tabs only, never JavaScript's
// wider `trim()` set (U+00A0, \v, \f), and never a carriage return: `sh` runs a
// CR-only line as a command named CR (measured: command not found, and exit 127
// when it is the last line).
const SH_BLANK = /^[ \t]*$/;
const SH_COMMENT = /^[ \t]*#/;

/**
 * The marker lines of a file: line indexes of BEGIN and END, and whether the
 * file is a clean single section (exactly one of each, BEGIN first, same
 * version) and whether `sh` can run it at all. Measured with bash 3.2 and dash:
 * a NUL byte on the first line (bash 3.2 refuses to execute the file; on any later line
 * bash 3.2, dash and direct execution all ran it and called bd), a carriage return on the `#!`
 * line (the kernel looks for `sh\r`), and a carriage return anywhere in a line of code
 * inside the section (`fi\r` is a syntax error, `if comm\rand` and `bd\rhooks` skip or lose
 * bd) each break the hook, so each is refused as an unknown layout, by every caller alike. A CR on a comment line, markers included, breaks
 * nothing and is accepted. bd 1.3.4 writes no CR at all.
 */
function markers(content) {
	const lines = content.split('\n');
	const begins = [];
	const ends = [];
	lines.forEach((l, i) => {
		if (BD_BEGIN_LINE.test(l)) begins.push(i);
		if (BD_END_LINE.test(l)) ends.push(i);
	});
	const b = begins.length ? BD_BEGIN_LINE.exec(lines[begins[0]]) : null;
	const e = ends.length ? BD_END_LINE.exec(lines[ends[0]]) : null;
	let problem = null;
	const crCode = (i) => lines[i].includes('\r') && !SH_COMMENT.test(lines[i]);
	if (lines[0].includes('\0')) problem = 'the first line contains a NUL byte, and the macOS /bin/sh refuses to run a file with one there (exit 126, bd is not called); remove it';
	else if (begins.length !== 1 || ends.length !== 1) problem = `${begins.length} BEGIN and ${ends.length} END marker lines, wanted exactly one of each`;
	else if (begins[0] > ends[0]) problem = 'the END marker line comes before the BEGIN marker line';
	else if (b.slice(1, 4).join('.') !== e.slice(1, 4).join('.')) problem = `the BEGIN marker is v${b.slice(1, 4).join('.')} and the END marker v${e.slice(1, 4).join('.')}`;
	else if (lines[0].startsWith('#!') && lines[0].endsWith('\r'))
		problem = 'the #! line ends in a carriage return, so the kernel looks for an interpreter named sh plus a carriage return; save the file with LF line endings';
	else {
		const cr = lines.findIndex((_, i) => i > begins[0] && i < ends[0] && crCode(i));
		if (cr >= 0) problem = `line ${cr + 1} inside bd's section has a carriage return, which sh reads as part of a word, so the command it runs changes; save the file with LF line endings`;
	}
	return { lines, begin: begins[0] ?? -1, end: ends[0] ?? -1, b, problem };
}

/**
 * The first line of a bd shim outside its BEGIN..END section that is executable
 * content: anything but the `#!` first line, a blank line or a comment, judged
 * byte-wise as `sh` does. Such a line can end the hook before bd's section runs
 * the chained hook, or run after it with no say in the result. bd 1.3.4 writes
 * nothing there but the `#!` line. Only what surrounds the section is checked.
 * @returns {{ line: number, text: string } | null} line is 1-based
 */
function strayLine({ lines, begin, end }) {
	for (let i = 0; i < lines.length; i++) {
		if (i >= begin && i <= end) continue;
		if (SH_BLANK.test(lines[i]) || SH_COMMENT.test(lines[i])) continue;
		return { line: i + 1, text: lines[i] };
	}
	return null;
}

/**
 * What one hook file is, by what is in it.
 * - `bd`         bd's shim and nothing that runs lefthook
 * - `bd+lefthook` bd's section and a lefthook call in one file (exit status lost)
 * - `bd-stray`   bd's shim with executable content outside its section (`stray`: line, text)
 * - `bd-unknown` a bd marker of a version this code was not measured against
 * - `lefthook`   the wrapper `lefthook install` writes
 * - `repo-gates` the chain file this installer writes
 * - `foreign`    anything else
 * @param {string} content
 */
export function classifyHookFile(content) {
	const m = markers(content);
	// bd's marker lines come first: a bd shim that carries the chain marker is still bd's file
	if (!m.b && content.includes(CHAIN_MARKER)) return { kind: 'repo-gates' };
	if (m.b || /BEADS INTEGRATION|bd hooks run/.test(content)) {
		if (!m.b || m.problem || Number(m.b[1]) !== BD_SHIM_MAJOR) {
			return { kind: 'bd-unknown', version: m.problem ? m.problem : m.b ? `v${m.b[1]}.${m.b[2]}.${m.b[3]}` : 'unmarked' };
		}
		const version = `v${m.b[1]}.${m.b[2]}.${m.b[3]}`;
		if (/call_lefthook run|lefthook run/.test(content)) return { kind: 'bd+lefthook', version };
		const stray = strayLine(m);
		return stray ? { kind: 'bd-stray', version, stray } : { kind: 'bd', version };
	}
	if (/call_lefthook run "/.test(content)) return { kind: 'lefthook' };
	return { kind: 'foreign' };
}

/** A best guess at the owner of a hooks dir no rule below recognises. */
function guessOwner(state) {
	const p = state.hooksPath ?? '';
	const text = state.entries.map((e) => e.content ?? '').join('\n');
	if (/(^|\/)\.husky(\/|$)/.test(p) || /husky/.test(text)) return 'husky';
	if (state.linkedWorktree && state.hooksDir === join(state.mainCheckout, '.beads/hooks')) {
		return `bd, for the main checkout ${state.mainCheckout} (this is a linked worktree)`;
	}
	if (/(^|\/)\.beads\/hooks\/?$/.test(p)) return `bd, but for another checkout than ${state.toplevel}`;
	if (/pre-commit\.com|pre_commit/.test(text)) return 'the pre-commit framework';
	if (/simple-git-hooks/.test(text)) return 'simple-git-hooks';
	if (state.hooksPathScope && state.hooksPathScope !== 'local') {
		return `unknown (set in ${state.hooksPathScope} git config: ${state.hooksPathOrigin})`;
	}
	return 'unknown';
}

/** The hook names a lefthook.yml body declares at top level. */
export function declaredHooks(yml) {
	return GIT_HOOKS.filter((h) => new RegExp(`^${h}:`, 'm').test(yml ?? ''));
}

/**
 * @typedef {{
 *   toplevel: string,
 *   hooksPath: string | null,       // core.hooksPath as configured, or null
 *   hooksPathOrigin: string | null, // where git found it (`git config --show-origin`)
 *   hooksPathScope: string | null,  // local, worktree, global or system
 *   hooksDir: string,               // where git runs hooks from, absolute, real
 *   defaultDir: string,             // <common git dir>/hooks, absolute, real
 *   bdDir: string,                  // <toplevel>/.beads/hooks, absolute, real
 *   exists: boolean,                // hooksDir exists
 *   mainCheckout: string,           // the main worktree's top level, absolute, real
 *   linkedWorktree: boolean,        // toplevel is a linked worktree, not the main one
 *   entries: { name: string, dir: boolean, content?: string }[],
 * }} HooksState
 * @typedef {{
 *   owner: 'default' | 'lefthook' | 'bd' | 'other',
 *   layout?: 'beads' | 'default', // bd only: .beads/hooks, or git's default hooks dir
 *   dir: string,
 *   action: 'lefthook-install' | 'lefthook-install-force' | 'bd-chain' | 'none' | 'refuse',
 *   writes: { file: string, hook: string, as: 'chained' | 'hook' }[],
 *   kept: string[],
 *   summary: string,
 *   notes: string[],
 *   refusal?: string,
 * }} HooksDecision
 */

/**
 * @param {HooksState} state
 * @param {{ lefthook: boolean, installable: boolean, declared: string[] }} want
 *   lefthook: hooks are wanted at all (not --no-lefthook)
 *   installable: lefthook is a dependency, so hooks can be made to run now
 *   declared: the hook names lefthook.yml will declare after this install
 * @returns {HooksDecision}
 */
export function decideHooks(state, want) {
	const dir = state.hooksDir;
	const where = state.hooksPath ? `core.hooksPath = ${state.hooksPath}${resolve(state.toplevel, state.hooksPath) === dir ? '' : ` (${dir})`}` : `${dir} (core.hooksPath unset)`;
	const base = { dir, writes: [], kept: [], notes: [] };
	const refuse = (owner, why, how) => ({
		...base,
		owner,
		action: 'refuse',
		summary: `${owner} owns ${where} — refused`,
		refusal:
			`repo-gates: refusing to install git hooks.\n` +
			`  hooks path: ${state.hooksPath ?? '(unset)'}${state.hooksPathOrigin ? `  [${state.hooksPathScope} ${state.hooksPathOrigin}]` : ''}\n` +
			`  resolves to: ${dir}\n` +
			`  owner: ${owner}\n` +
			`  why: ${why}\n` +
			`Nothing was written. To proceed, either:\n${how.map((h) => `  - ${h}`).join('\n')}\n`,
	});
	const optOut = 're-run with --no-lefthook: everything but the hooks installs, and you wire `scripts/check-gates.sh` into pre-push yourself (hook receipts are then not installed)';

	const files = state.entries.filter((e) => !e.dir);
	const byName = new Map(files.map((e) => [e.name, e]));
	const hookFiles = files.filter((e) => GIT_HOOKS.includes(e.name));

	// bd's shims in `dir`, chained to as `<hook>.old`: bd's own directory for THIS
	// checkout, or git's default one (`bd hooks install` with no flag; measured:
	// the same v1.3.4 shim, and `bd hooks run` runs `.git/hooks/<hook>.old` with
	// core.hooksPath unset, in a linked worktree and when it names that directory).
	const chainBd = (fix, inDefault) => {
		const how = [`restore bd's own hooks with \`${fix}\` (it keeps content outside its markers), remove what is listed above, and re-run`, optOut];
		if (!state.exists) return refuse('bd', `${dir} does not exist, so there is no bd layout to recognise`, how);
		const dirs = state.entries.filter((e) => e.dir).map((e) => e.name);
		if (dirs.length) return refuse('bd', `unknown layout: ${dirs.join(', ')} ${dirs.length === 1 ? 'is a directory' : 'are directories'}; the bd layout repo-gates knows has only files`, how);
		const kinds = new Map(files.map((e) => [e.name, classifyHookFile(e.content ?? '')]));
		const odd = files.filter((e) => kinds.get(e.name).kind === 'bd-unknown');
		if (odd.length) {
			return refuse(
				'bd',
				`unknown bd layout: ${odd.map((e) => `${e.name} (${kinds.get(e.name).version})`).join(', ')}; repo-gates knows the v${BD_SHIM_MAJOR}.x shim with BEGIN/END BEADS INTEGRATION markers`,
				how,
			);
		}
		const shims = hookFiles.filter((e) => /^bd/.test(kinds.get(e.name).kind));
		if (!shims.length) return refuse('bd', `no hook here carries bd's BEGIN BEADS INTEGRATION marker, so this is not a bd layout repo-gates recognises`, how);
		const writes = [];
		const problems = [];
		const wired = [];
		const strays = [];
		for (const hook of want.declared) {
			const f = byName.get(hook);
			const k = f ? kinds.get(hook).kind : null;
			if (!f || k === 'repo-gates') {
				writes.push({ file: hook, hook, as: 'hook' });
			} else if (k === 'lefthook') {
				wired.push(`${hook} (lefthook's own wrapper)`);
			} else if (k === 'bd') {
				const old = byName.get(`${hook}.old`);
				const ok = !old || classifyHookFile(old.content ?? '').kind === 'repo-gates';
				if (ok) writes.push({ file: `${hook}.old`, hook, as: 'chained' });
				else problems.push(`${hook}.old is not repo-gates' file, and bd runs it on every ${hook}; repo-gates will not overwrite it`);
			} else if (k === 'bd-stray') {
				strays.push(hook);
			} else if (k === 'bd+lefthook') {
				problems.push(`${hook} holds bd's section AND a lefthook call in one file: the script's exit status is whichever part ran last, so a red lefthook job there blocks nothing`);
			} else {
				problems.push(`${hook} is neither bd's shim nor lefthook's wrapper; repo-gates will not overwrite it`);
			}
		}
		// The chain's commit-msg file skips its jobs when pre-commit is bd's shim and bd is
		// off PATH, so it depends on that shim too.
		if (want.declared.includes('commit-msg') && !strays.includes('pre-commit') && kinds.get('pre-commit')?.kind === 'bd-stray') strays.push('pre-commit');
		for (const hook of strays) {
			const { line, text } = kinds.get(hook).stray;
			problems.push(
				`${join(dir, hook)} line ${line}: \`${text.replace(/\r/g, '\\r').trim()}\` sits outside bd's section; a line there can end the hook before bd runs the chained ${hook}.old, or run after it with no say in the result`,
			);
		}
		if (problems.length) {
			const fixes = strays.length ? [`move the line${strays.length === 1 ? '' : 's'} into a lefthook job, or remove ${strays.length === 1 ? 'it' : 'them'}, then run init again`] : [];
			return refuse('bd', problems.join('; '), [...fixes, ...how]);
		}
		const kept = shims.map((e) => e.name);
		const version = kinds.get(shims[0].name).version;
		const plan = writes.map((w) => (w.as === 'chained' ? `${w.file} (bd chains it)` : w.file));
		return {
			...base,
			owner: 'bd',
			layout: inDefault ? 'default' : 'beads',
			action: want.installable ? 'bd-chain' : 'none',
			writes: want.installable ? writes : [],
			kept,
			summary:
				`${inDefault ? `bd's shims sit in git's default ${dir} (core.hooksPath ${state.hooksPath ? 'names it' : 'unset'})` : `bd owns ${where}`}, shim ${version}; bd's hooks kept byte-for-byte (${kept.join(', ')})` +
				(want.installable ? `; lefthook wired as ${plan.join(', ') || 'nothing new'}${wired.length ? `; already wired: ${wired.join(', ')}` : ''}` : '; lefthook is not a dependency, nothing wired'),
		};
	};

	// 0. bd's shims in git's own directory (`bd hooks install`, no flag): chain, as for
	// bd's own directory. Only where a hook there carries bd's marker; any other content
	// of the default directory is decided by step 1. Without lefthook as a dependency nothing
	// is written there, so there is nothing to refuse: step 1 returns no action.
	if (want.lefthook && want.installable && (!state.hooksPath || dir === state.defaultDir) && hookFiles.some((e) => /^bd/.test(classifyHookFile(e.content ?? '').kind))) {
		return chainBd('bd hooks install', true);
	}

	// 1. git's own directory: lefthook installs there, unless a hook it would
	// replace is already there. `lefthook install` renames such a file to
	// `<hook>.old`, where git never runs it: another owner's hook switched off.
	// That is only a risk when something will run `lefthook install` (lefthook is
	// a dependency); without it the hook is left alone and noted.
	//
	// A core.hooksPath that is set explicitly to this same directory is the same
	// owner, but `lefthook install` refuses ANY explicitly set hooks path, so it
	// needs `--force` there (measured: lefthook 2.1.12 installs into the dir and
	// renames a foreign hook exactly as without the setting).
	if (!state.hooksPath || dir === state.defaultDir) {
		const foreignAll = want.lefthook ? state.entries.filter((e) => !e.dir && GIT_HOOKS.includes(e.name) && classifyHookFile(e.content ?? '').kind !== 'lefthook') : [];
		const foreign = want.installable ? foreignAll : [];
		const label = (e) => {
			const k = classifyHookFile(e.content ?? '').kind;
			return `${join(dir, e.name)}${k === 'repo-gates' ? " (repo-gates' chain file)" : ''}`;
		};
		const inWay = foreign.filter((e) => want.declared.includes(e.name));
		if (inWay.length) {
			return refuse(
				"git's default hooks dir, already holding hooks lefthook would replace",
				`${inWay.map(label).join(', ')} ${inWay.length === 1 ? 'is a hook' : 'are hooks'} lefthook.yml will declare, and not lefthook's; \`lefthook install\` would rename ${inWay.length === 1 ? 'it' : 'each'} to <hook>.old, where git never runs it`,
				[
					`move what ${inWay.length === 1 ? 'it runs' : 'each runs'} into lefthook.yml as a command under that hook (\`<hook>: { commands: { <name>: { run: <its command> } } }\`), delete the hook file, and re-run`,
					optOut,
				],
			);
		}
		const aside = foreign.filter((e) => !want.declared.includes(e.name));
		const left = foreignAll.filter((e) => want.declared.includes(e.name));
		return {
			...base,
			notes: [
				...(aside.length
					? [
							`${aside.map(label).join(', ')}: lefthook.yml declares no such hook, so lefthook leaves ${aside.length === 1 ? 'it' : 'them'}\n` +
								`    alone and ${aside.length === 1 ? 'it keeps' : 'they keep'} running as before.`,
						]
					: []),
				...(!want.installable && left.length
					? [
							`${left.map(label).join(', ')}: lefthook is not a dependency, so nothing here runs \`lefthook install\` and the\n` +
								`    hook is left alone. If you add lefthook later, \`lefthook install\` renames it to <hook>.old, where git never runs it.`,
						]
					: []),
			],
			owner: 'default',
			action: want.lefthook && want.installable ? (state.hooksPath ? 'lefthook-install-force' : 'lefthook-install') : 'none',
			summary: `git's default ${dir}${want.lefthook ? (want.installable ? ' — lefthook install' : ' — lefthook not a dependency, nothing installed') : ' — --no-lefthook'}`,
		};
	}

	// --no-lefthook: no hook is written or installed, so no owner is in the way.
	if (!want.lefthook) {
		return { ...base, owner: 'other', action: 'none', summary: `${where} — --no-lefthook, hooks not touched` };
	}

	// 2. bd's directory for THIS checkout.
	if (dir === state.bdDir) return chainBd('bd hooks install --beads', false);

	// 3. lefthook already owns a custom path: every hook in it is lefthook's.
	if (state.exists && hookFiles.length && hookFiles.every((e) => classifyHookFile(e.content ?? '').kind === 'lefthook')) {
		return {
			...base,
			owner: 'lefthook',
			action: want.installable ? 'lefthook-install-force' : 'none',
			summary: `lefthook owns ${where}${want.installable ? " — lefthook install --force (every hook there is lefthook's)" : ' — lefthook not a dependency, nothing installed'}`,
		};
	}

	// 4. Anyone else.
	const owner = guessOwner(state);
	const fromMain = state.linkedWorktree && dir === join(state.mainCheckout, '.beads/hooks');
	return refuse(owner, "repo-gates writes hooks only where git's default directory, bd or lefthook owns them, and does not write over another tool's hooks", [
		...(fromMain ? [`init runs from the main checkout: re-run it in ${state.mainCheckout}, not in this linked worktree`] : []),
		optOut,
		`or, to hand the hooks to lefthook: \`git config --${state.hooksPathScope ?? 'local'} --unset core.hooksPath\`, then re-run`,
	]);
}

/** Read what decideHooks needs. Throws only if git itself fails. */
export function readHooksState(root) {
	const git = (...args) => {
		try {
			return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
		} catch {
			return '';
		}
	};
	const real = (p) => {
		try {
			return realpathSync(p);
		} catch {
			return resolve(p);
		}
	};
	const toplevel = real(root);
	const [scope, origin] = git('config', '--show-scope', '--show-origin', '--get', 'core.hooksPath').split('\t');
	const hooksPath = git('config', '--get', 'core.hooksPath') || null;
	const hooksDir = real(git('rev-parse', '--path-format=absolute', '--git-path', 'hooks') || join(root, '.git/hooks'));
	const commonDir = real(git('rev-parse', '--path-format=absolute', '--git-common-dir') || join(root, '.git'));
	const gitDir = real(git('rev-parse', '--path-format=absolute', '--git-dir') || join(root, '.git'));
	const defaultDir = join(commonDir, 'hooks');
	const bdDir = real(join(toplevel, '.beads/hooks'));
	const exists = existsSync(hooksDir);
	const entries = [];
	if (exists) {
		for (const name of readdirSync(hooksDir).sort()) {
			const abs = join(hooksDir, name);
			const dir = lstatSync(abs).isDirectory();
			entries.push(dir ? { name, dir } : { name, dir, content: readFileSync(abs, 'utf8') });
		}
	}
	return {
		toplevel,
		hooksPath,
		hooksPathOrigin: origin || null,
		hooksPathScope: scope || null,
		hooksDir,
		defaultDir,
		bdDir,
		exists,
		mainCheckout: dirname(commonDir),
		linkedWorktree: gitDir !== commonDir,
		entries,
	};
}
