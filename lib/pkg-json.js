// package.json: add or update the `gates` script and change nothing else. The edit is
// TEXTUAL, like lib/settings.js (whose `spans` it reuses): indentation, line endings, key
// order and the trailing newline stay as the host wrote them.

import { spans } from './settings.js';

const lineIndent = (text, at) => {
	const start = text.lastIndexOf('\n', at - 1) + 1;
	return /^[ \t]*/.exec(text.slice(start))[0];
};
// True when the member that ends at `end` sits on a line of its own: only whitespace and its key before the value.
const ownLine = (text, node) => /^[ \t]*"(?:[^"\\]|\\.)*"[ \t]*:[ \t]*$/.test(text.slice(text.lastIndexOf('\n', node.start - 1) + 1, node.start));

/**
 * Pure: the package.json text with `scripts.gates` set to `command`, as a textual edit.
 * `{ status: 'unchanged' | 'edit' | 'note', text, reason? }`.
 * `unchanged`: `gates` is already `command`. `note`: nothing may be written, `reason` says why: a
 * `gates` script that differs is the host's own (never replaced, `--force` included), and a
 * shape the textual edit cannot follow would need the file re-serialised, which would change
 * bytes the installer does not mean to change. Invalid JSON throws, as it always did.
 *
 * shortcut: the textual edit needs `scripts` and its last entry on lines of their own (a one-line
 * `scripts` block, a one-line file or a non-object `scripts` is a note), upgrade when a
 * host reports a note that mattered.
 *
 * @param {string} text
 * @param {string} command
 */
export function setGatesScript(text, command) {
	const json = JSON.parse(text);
	const eol = text.includes('\r\n') ? '\r\n' : '\n';
	const unit = /\n[ \t]*?([ \t]+)\S/.exec(text.replaceAll('\r\n', '\n'))?.[1];
	const value = JSON.stringify(command);
	const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

	const note = (reason) => ({ status: 'note', text, reason });

	const scripts = isObj(json) ? json.scripts : undefined;
	if (scripts && typeof scripts.gates === 'string' && scripts.gates === command) return { status: 'unchanged', text };
	if (scripts?.gates) return note('it already has a different "gates" script, which is yours');
	if (!isObj(json) || (json.scripts !== undefined && !isObj(json.scripts))) return note('it has no object at the top or `scripts` is not an object');

	const root = spans(text);
	const splice = (at, end, str) => ({ status: 'edit', text: text.slice(0, at) + str + text.slice(end) });
	const scriptsNode = root.members.find((m) => m.key === 'scripts')?.value;
	if (scriptsNode) {
		const gates = scriptsNode.members.find((m) => m.key === 'gates')?.value;
		if (gates) return splice(gates.start, gates.end, value);
		const last = scriptsNode.members.at(-1)?.value;
		if (last) {
			if (!ownLine(text, last)) return note('its `scripts` block is not one entry per line');
			return splice(last.end, last.end, `,${eol}${lineIndent(text, last.end)}"gates": ${value}`);
		}
		if (!unit || !ownLine(text, scriptsNode)) return note('its empty `scripts` block is not on a line of its own');
		const pad = lineIndent(text, scriptsNode.start);
		return splice(scriptsNode.start, scriptsNode.end, `{${eol}${pad}${unit}"gates": ${value}${eol}${pad}}`);
	}
	// No `scripts`: it goes last, after the final key, because the host's key order is unknown and appending moves nothing.
	const last = root.members.at(-1)?.value;
	if (!last || !unit || !ownLine(text, last)) return note('it has no `scripts` and its last key is not on a line of its own');
	const pad = lineIndent(text, last.end);
	return splice(last.end, last.end, `,${eol}${pad}"scripts": {${eol}${pad}${unit}"gates": ${value}${eol}${pad}}`);
}

/**
 * The command that adds dev dependencies with this package manager: `npm i -D a b`, `pnpm add -D a b`; `exact`
 * pins the version as written (`--save-exact` on npm and pnpm, `--exact` on bun and yarn: pnpm 10 and 12 refuse
 * `--exact` as an unknown option). One place, so the notes that print it and the `--plan-json` entries that carry it
 * cannot disagree.
 * @param {{ name: string }} pm  a lib/plan.js PMS row
 * @param {string[]} packages
 */
export function addCommand(pm, packages, { exact = false } = {}) {
	const base = pm.name === 'npm' ? 'npm i -D' : `${pm.name} add -D`;
	const pin = pm.name === 'npm' || pm.name === 'pnpm' ? ' --save-exact' : ' --exact';
	return `${base}${exact ? pin : ''} ${packages.join(' ')}`;
}
