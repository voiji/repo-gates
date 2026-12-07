// .claude/settings.json: add repo-gates' hook entries to whatever the host
// already has, and touch nothing else. The host's file is often someone else's
// (`bd init` writes one; users keep their own hooks there), so the merge is
// TEXTUAL: every byte outside the inserted entries stays as it was, including
// key order, indentation and escapes a re-serialisation would rewrite.

/**
 * A hook repo-gates registers. `script` is the repo-relative path that
 * identifies it: an entry whose command names that path counts as present,
 * whatever else the command says (an older install's form, a user's wrapper).
 * The command reaches the script through $CLAUDE_PROJECT_DIR, which Claude Code
 * sets to the project root for every hook it runs; the hook's own working
 * directory is the session's, which need not be the root.
 * @typedef {{ event: 'PreToolUse', matcher: string, script: string, command: string }} ClaudeHook
 */

/** @param {{ verifyOwed: boolean, laneFirst: boolean }} on @returns {ClaudeHook[]} */
export function claudeHooks(on) {
	const hooks = [];
	if (on.verifyOwed) {
		const script = '.claude/hooks/block-owed-verification.sh';
		hooks.push({ event: 'PreToolUse', matcher: 'Bash', script, command: `"$CLAUDE_PROJECT_DIR/${script}"` });
	}
	if (on.laneFirst) {
		const script = 'scripts/hooks/lane-first-guard.mjs';
		hooks.push({ event: 'PreToolUse', matcher: 'Edit|Write|MultiEdit', script, command: `node "$CLAUDE_PROJECT_DIR/${script}"` });
	}
	return hooks;
}

export const entryOf = (h) => ({ matcher: h.matcher, hooks: [{ type: 'command', command: h.command }] });

/** The JSON a human adds by hand when the file cannot be merged. */
export function settingsSnippet(hooks) {
	return JSON.stringify({ hooks: { PreToolUse: hooks.map(entryOf) } }, null, 2);
}

/**
 * Offsets of every value in a JSON text already accepted by JSON.parse:
 * `{ start, end }` for each value, `members` for an object, `items` for an
 * array. Only what the merge needs, so it does not re-validate.
 */
export function spans(text) {
	let i = 0;
	const ws = () => {
		while (i < text.length && /\s/.test(text[i])) i++;
	};
	const string = () => {
		const start = i++;
		while (text[i] !== '"') i += text[i] === '\\' ? 2 : 1;
		i++;
		return { start, end: i, key: JSON.parse(text.slice(start, i)) };
	};
	const value = () => {
		ws();
		const start = i;
		if (text[i] === '{') {
			i++;
			const members = [];
			ws();
			while (text[i] !== '}') {
				const k = string();
				ws();
				i++; // ':'
				members.push({ key: k.key, value: value() });
				ws();
				if (text[i] === ',') i++;
				ws();
			}
			i++;
			return { type: 'object', start, end: i, members };
		}
		if (text[i] === '[') {
			i++;
			const items = [];
			ws();
			while (text[i] !== ']') {
				items.push(value());
				ws();
				if (text[i] === ',') i++;
				ws();
			}
			i++;
			return { type: 'array', start, end: i, items };
		}
		if (text[i] === '"') return { type: 'string', ...string() };
		const m = /^(?:true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(text.slice(i));
		i += m[0].length;
		return { type: 'scalar', start, end: i };
	};
	return value();
}

/**
 * Merge `hooks` into the text of an existing settings file (`null`: none).
 * Returns the new text and what was added, or `refusal` and no text when the
 * file is not strict JSON or is not shaped like Claude Code settings; a refusal
 * means the caller writes nothing to it.
 *
 * @param {string | null} text
 * @param {ClaudeHook[]} hooks
 * @returns {{ text?: string, added: ClaudeHook[], present: ClaudeHook[], refusal?: string }}
 */
export function mergeSettings(text, hooks) {
	if (text === null) {
		return { text: `${settingsSnippet(hooks)}\n`, added: hooks, present: [] };
	}
	const refuse = (why) => ({ added: [], present: [], refusal: why });
	let json;
	try {
		json = JSON.parse(text);
	} catch (e) {
		return refuse(`it is not strict JSON (${e.message})`);
	}
	const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
	if (!isObj(json)) return refuse('its top level is not an object');
	if ('hooks' in json && !isObj(json.hooks)) return refuse('its "hooks" is not an object');
	const events = json.hooks ?? {};
	if ('PreToolUse' in events && !Array.isArray(events.PreToolUse)) return refuse('its "hooks.PreToolUse" is not an array');

	const commands = [];
	for (const list of Object.values(events)) {
		if (!Array.isArray(list)) continue;
		for (const group of list) {
			for (const h of Array.isArray(group?.hooks) ? group.hooks : []) {
				if (typeof h?.command === 'string') commands.push(h.command);
			}
		}
	}
	const present = hooks.filter((h) => commands.some((c) => c.includes(h.script)));
	const added = hooks.filter((h) => !present.includes(h));
	if (added.length === 0) return { text, added, present };

	// Indentation is copied from the file: the first indented line's leading
	// whitespace is one level. A file on one line gets the entries on one line.
	const oneLine = !text.trim().includes('\n');
	const unit = /\n([ \t]+)\S/.exec(text)?.[1] ?? '  ';
	const pad = (depth) => (oneLine ? '' : unit.repeat(depth));
	const nl = oneLine ? '' : '\n';
	const render = (v, depth) => (oneLine ? JSON.stringify(v) : JSON.stringify(v, null, unit).replaceAll('\n', `\n${pad(depth)}`));
	const insertAt = (container, depth, pieces) => {
		const last = container.type === 'object' ? container.members.at(-1)?.value : container.items.at(-1);
		const body = pieces.map((p) => `${nl}${pad(depth + 1)}${p}`).join(',');
		if (last) return { at: last.end, str: `,${body}` };
		return { at: container.start + 1, str: `${body}${nl}${pad(depth)}` };
	};

	const root = spans(text);
	const hooksNode = root.members.find((m) => m.key === 'hooks')?.value;
	const preNode = hooksNode?.members.find((m) => m.key === 'PreToolUse')?.value;
	const entries = added.map(entryOf);
	let edit;
	if (preNode) {
		edit = insertAt(
			preNode,
			2,
			entries.map((e) => render(e, 3)),
		);
	} else if (hooksNode) {
		edit = insertAt(hooksNode, 1, [`"PreToolUse": ${render(entries, 2)}`]);
	} else {
		edit = insertAt(root, 0, [`"hooks": ${render({ PreToolUse: entries }, 1)}`]);
	}
	const out = `${text.slice(0, edit.at)}${edit.str}${text.slice(edit.at)}`;
	return { text: out, added, present };
}
