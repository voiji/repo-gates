#!/usr/bin/env bash
# block-owed-verification.sh — Claude Code PreToolUse(Bash) guard.
# Installed by repo-gates: its ai layer, or `--with-verify-owed` with --no-ai.
#
# WHY: A feature can pass every unit test (which mock the very thing that
# renders or persists) yet be broken in the real app, when its only true
# verification — a live/E2E pass driving trusted input and asserting
# user-visible output — was deferred ("verification owed") and never performed.
# This hook makes such an owed item literally un-mergeable: it blocks
# `git merge` / `git push` while any tracked doc still carries an active marker.
#
# CONVENTION:
#   Active owed item    ->  a line starting with  **VERIFY-OWED
#   Resolved (verified) ->  remove the line, or change it to  **VERIFY-DONE
#
# The `**` prefix matters: prose that merely MENTIONS the token ("was
# VERIFY-OWED", "resolve VERIFY-OWED -> DONE") has no leading `**` and is
# correctly ignored. Matching bare prose was a false positive that blocked
# clean merges.
#
# No-op for any command that is not a git merge/push, and for any repo carrying
# no marker — safe to enable globally. Fails OPEN on tooling error: never wedge
# someone's git over a hook bug.
#
# Override (a human decision): resolve the marker, or run the git command
# outside the agent.
set -uo pipefail

input="$(cat)"

# Does the command RUN a `git merge` or a `git push`? A substring test answered
# wrongly both ways: it let `git -C . push` through, and it blocked a commit whose
# message mentions "git push". So the command is read the way a shell splits it:
# quotes, comments and heredoc bodies are text, global git options are skipped, and
# `$(…)`, backticks, `sh -c` and `eval` are read as commands. Prints `yes` or
# nothing. `merge --abort` and `merge --quit` integrate no new work: not guarded.
#
# NOT SEEN: a git alias, a script that pushes, a command fed to a shell on stdin,
# `git pull`, and a merge made on the host (`gh pr merge`).
read -r -d '' guarded_js <<'JS' || true
const VALUE_OPTS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env', '--super-prefix', '--attr-source']);
const RESERVED = new Set(['if', 'then', 'elif', 'else', 'while', 'until', 'do', '!', '{']);
const WRAPPERS = new Set(['sudo', 'env', 'command', 'builtin', 'exec', 'nohup', 'nice', 'time', 'timeout', 'gtimeout', 'xargs', 'setsid', 'stdbuf']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh']);
const base = (w) => w.slice(w.lastIndexOf('/') + 1);
let hit = false;

function judge(words) {
	let i = 0;
	while (i < words.length && (RESERVED.has(words[i]) || /^\w+\+?=/.test(words[i]))) i++;
	const [prog = '', ...args] = words.slice(i);
	const name = base(prog);
	if (WRAPPERS.has(name)) {
		const at = args.findIndex((w) => ['git', 'eval'].includes(base(w)) || SHELLS.has(base(w)) || WRAPPERS.has(base(w)));
		if (at !== -1) judge(args.slice(at));
	} else if (SHELLS.has(name)) {
		const at = args.findIndex((w) => /^-[a-z]*c[a-z]*$/.test(w));
		if (at !== -1 && args[at + 1]) scan(args[at + 1]);
	} else if (name === 'eval') {
		scan(args.join(' '));
	} else if (name === 'git') {
		let k = 0;
		while (k < args.length && args[k].startsWith('-')) k += VALUE_OPTS.has(args[k]) ? 2 : 1;
		const rest = args.slice(k + 1);
		if (args[k] === 'push') hit = true;
		if (args[k] === 'merge' && !rest.includes('--abort') && !rest.includes('--quit')) hit = true;
	}
}

/** Read commands from `i` until `end` (`)`, a backtick, or the end of the text); returns the index after it. */
function scan(src, i = 0, end = null) {
	let words = [];
	let word = null;
	let redirect = false;
	let heredocs = [];
	const flush = () => {
		if (word !== null && !redirect) words.push(word);
		if (word !== null) redirect = false;
		word = null;
	};
	const finish = () => {
		flush();
		judge(words);
		words = [];
		redirect = false;
	};
	/** A `$(` or a backtick at `at`: judge what is inside, return the index after it. */
	const substitution = (at) => (src[at] === '$' ? scan(src, at + 2, ')') : scan(src, at + 1, '`'));
	const opensSubstitution = (at) => src.startsWith('$(', at) || (src[at] === '`' && end !== '`');
	while (i < src.length) {
		const c = src[i];
		if (c === end) {
			finish();
			return i + 1;
		}
		if (c === '\\') {
			if (src[i + 1] !== '\n') word = (word ?? '') + (src[i + 1] ?? '');
			i += 2;
		} else if (c === "'") {
			const close = src.indexOf("'", i + 1);
			const stop = close === -1 ? src.length : close;
			word = (word ?? '') + src.slice(i + 1, stop);
			i = stop + 1;
		} else if (c === '"') {
			word ??= '';
			i++;
			while (i < src.length && src[i] !== '"') {
				if (src[i] === '\\') {
					word += src[i + 1] ?? '';
					i += 2;
				} else if (opensSubstitution(i)) i = substitution(i);
				else word += src[i++];
			}
			i++;
		} else if (opensSubstitution(i)) {
			word ??= '';
			i = substitution(i);
		} else if (c === '#' && word === null) {
			while (i < src.length && src[i] !== '\n') i++;
		} else if (src.startsWith('<<<', i)) {
			flush();
			redirect = true;
			i += 3;
		} else if (src.startsWith('<<', i)) {
			const m = /^<<(-?)[ \t]*((?:'[^']*'|"[^"]*"|\\.|[^\s;&|<>()'"\\])+)/.exec(src.slice(i));
			if (m) heredocs.push({ tabs: m[1] === '-', delimiter: m[2].replace(/['"\\]/g, '') });
			flush();
			i += m ? m[0].length : 2;
		} else if (c === '<' || c === '>') {
			if (/^\d+$/.test(word ?? '')) word = null;
			flush();
			redirect = true;
			i += src[i + 1] === '>' || src[i + 1] === '&' || src[i + 1] === '|' ? 2 : 1;
		} else if (c === '\n') {
			finish();
			i++;
			for (const { tabs, delimiter } of heredocs) {
				while (i < src.length) {
					const eol = src.indexOf('\n', i);
					const stop = eol === -1 ? src.length : eol;
					const line = src.slice(i, stop);
					i = stop + 1;
					if ((tabs ? line.replace(/^\t+/, '') : line) === delimiter) break;
				}
			}
			heredocs = [];
		} else if (';&|()'.includes(c)) {
			finish();
			i++;
		} else if (/\s/.test(c)) {
			flush();
			i++;
		} else {
			word = (word ?? '') + c;
			i++;
		}
	}
	finish();
	return i;
}

let input = '';
process.stdin.on('data', (d) => (input += d)).on('end', () => {
	scan(String(JSON.parse(input).tool_input?.command ?? ''));
	if (hit) process.stdout.write('yes');
});
JS
guarded="$(printf '%s' "$input" | node -e "$guarded_js" 2>/dev/null || true)"

# Only guard merges/pushes. Everything else passes through untouched.
[ "$guarded" = yes ] || exit 0

# The repository is the project's, not the hook's working directory: Claude Code
# can start a hook in the home directory, where a cwd-only lookup finds no
# repository and lets every merge and push through. CLAUDE_PROJECT_DIR is the
# project root Claude Code sets for every hook; the working directory is the
# fallback for a run without it.
root=""
if [ -n "${CLAUDE_PROJECT_DIR:-}" ]; then
	root="$(git -C "$CLAUDE_PROJECT_DIR" rev-parse --show-toplevel 2>/dev/null || true)"
fi
[ -z "$root" ] && root="$(git rev-parse --show-toplevel 2>/dev/null || true)"
[ -z "$root" ] && exit 0

# `([^-]|$)` after OWED so `**VERIFY-OWED (` and `**VERIFY-OWED:` match but NOT
# hybrids like `**VERIFY-OWED-RESOLVED`. Scratch/agent-report dirs are excluded:
# the token legitimately appears there as prose discussing the convention.
hits="$(cd "$root" && git grep -n -I -E -e '\*\*VERIFY-OWED([^-]|$)' -- '*.md' '*.markdown' '*.txt' ':(exclude).evidence/' ':(exclude).superpowers/' 2>/dev/null || true)"

if [ -n "$hits" ]; then
	{
		echo "BLOCKED: this repo carries an unresolved VERIFY-OWED marker."
		echo
		echo "A feature's real verification (live/E2E driving trusted input, asserting"
		echo "user-visible output — pixels / persisted-and-reloaded state) was deferred"
		echo "and never performed. Tests that mock the renderer or the store cannot see"
		echo "a 'state mutated but pixels did not' bug — do NOT merge on them."
		echo
		echo "Resolve each before merging/pushing: perform the verification, then remove"
		echo "the line or change VERIFY-OWED -> VERIFY-DONE."
		echo
		echo "Outstanding markers:"
		echo "$hits"
	} 1>&2
	exit 2
fi

exit 0
