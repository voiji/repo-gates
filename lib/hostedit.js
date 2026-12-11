// The one rule for host files (docs/REFERENCE.md, "The one rule for host files"): repo-gates edits
// a file the host owns only to add an entry it owns, textually, so every other byte stays
// the host's, and only where it can read the result back; anywhere else it writes nothing
// and prints a note with the exact entry. This file is the rule's code: the textual insert,
// and the three report lines every path prints (an edit, a note, an entry already there).

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setGatesScript } from './pkg-json.js';
import { entryOf, mergeSettings, spans } from './settings.js';

const q = JSON.stringify;

/** @typedef {{ status: 'edit', text: string, added: string[] } | { status: 'present', added: [] } | { status: 'note', reason: string, added: string[] }} Insert */

const lineStart = (text, at) => text.lastIndexOf('\n', at - 1) + 1;
const indentOf = (text, at) => /^[ \t]*/.exec(text.slice(lineStart(text, at)))[0];
/** True when `at` is the first thing on its line (only whitespace before it). */
const ownLine = (text, at) => /^[ \t]*$/.test(text.slice(lineStart(text, at), at));

/**
 * Pure: `text` (strict JSON) with the strings `values` added to the array at `keys`, as a
 * textual insertion: the result is `text` plus one inserted piece, every other byte the host's.
 * A missing array (and the objects on the way to it) is created, holding `seed` first.
 *
 * Returns `edit` with the new text; `present` when every value is already covered; or `note`
 * with the reason nothing can be written. `added` is the entry in every case but `present`:
 * what an edit adds, what a note tells the host to add.
 *
 * A note when: the text is not strict JSON, the root is not an object, a key on the way is
 * not an object, the target is not an array, `guard` names a reason, the layout is one the
 * insertion cannot follow (a last entry that shares its line with another, say), or the
 * edited text does not read back with every value covered.
 *
 * @param {string} text
 * @param {string[]} keys path of object keys to the array, e.g. ['files', 'includes']
 * @param {string[]} values strings to add
 * @param {{ seed?: string[] | ((json: any) => string[]), covered?: (list: unknown[], value: string) => boolean, guard?: (json: any) => string | null }} [opts]
 *   `covered(list, value)`: does the array already do the job of `value` (default: holds that string).
 *   `guard(json)`: a reason to leave the file alone, or null.
 * @returns {Insert}
 */
export function insertStrings(text, keys, values, { seed = [], covered = (list, v) => list.includes(v), guard = () => null } = {}) {
	let json;
	try {
		json = JSON.parse(text);
	} catch (e) {
		return { status: 'note', reason: `it is not strict JSON (${e.message})`, added: values };
	}
	const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
	const note = (reason, added = values) => ({ status: 'note', reason, added });
	if (!isObj(json)) return note('its top level is not an object');
	const reason = guard(json);
	if (reason) return note(reason, missingIn(json, keys, values, covered, seed));

	// Walk as far as the file goes: `at` is the deepest object that exists, `rest` the keys still to create.
	let at = spans(text);
	let data = json;
	let i = 0;
	for (; i < keys.length; i++) {
		const member = at.members.find((m) => m.key === keys[i]);
		if (!member) break;
		if (i === keys.length - 1) {
			if (member.value.type !== 'array') return note(`\`${keys.join('.')}\` is not an array`);
			const missing = values.filter((v) => !covered(data[keys[i]], v));
			if (!missing.length) return { status: 'present', added: [] };
			return insertItems(text, member.value, missing, (t) => readBack(t, keys, missing, covered), note);
		}
		if (member.value.type !== 'object') return note(`\`${keys.slice(0, i + 1).join('.')}\` is not an object`);
		at = member.value;
		data = data[keys[i]];
	}

	const items = [...(typeof seed === 'function' ? seed(json) : seed), ...values];
	return insertMember(text, at, keys.slice(i), items, (t) => readBack(t, keys, values, covered), note);
}

/** The values of `values` the array at `keys` does not yet cover, plus the seed when there is no array. */
function missingIn(json, keys, values, covered, seed) {
	let node = json;
	for (const k of keys) node = node?.[k];
	if (Array.isArray(node)) return values.filter((v) => !covered(node, v));
	return [...(typeof seed === 'function' ? seed(json) : seed), ...values];
}

/** Re-parse the edited text and check the array at `keys` covers every value. Null when it does. */
function readBack(text, keys, values, covered) {
	try {
		let node = JSON.parse(text);
		for (const k of keys) node = node?.[k];
		return Array.isArray(node) && values.every((v) => covered(node, v)) ? null : 'the edited file did not read back with the entry in it';
	} catch {
		return 'the edited file did not read back as JSON';
	}
}

/** Append `items` to an existing array node, on the lines the host's array already uses. */
function insertItems(text, arr, items, check, note) {
	const eol = text.includes('\r\n') ? '\r\n' : '\n';
	const oneLine = !text.slice(arr.start, arr.end).includes('\n');
	const last = arr.items.at(-1);
	let out;
	if (!last) {
		out = text.slice(0, arr.start) + `[${items.map(q).join(', ')}]` + text.slice(arr.end);
	} else if (oneLine) {
		out = text.slice(0, last.end) + `, ${items.map(q).join(', ')}` + text.slice(last.end);
	} else if (ownLine(text, last.start)) {
		const pad = indentOf(text, last.start);
		out = text.slice(0, last.end) + `,${eol}${pad}${items.map(q).join(`,${eol}${pad}`)}` + text.slice(last.end);
	} else {
		return note('its last array entry shares a line with another, so the entry cannot be added in place');
	}
	const bad = check(out);
	return bad ? note(bad) : { status: 'edit', text: out, added: items };
}

/** Add `"keys[0]": { ... "keys[n]": [items] }` as the last member of the object node `obj`. */
function insertMember(text, obj, keys, items, check, note) {
	const eol = text.includes('\r\n') ? '\r\n' : '\n';
	const unit = /\n[ \t]*?([ \t]+)\S/.exec(text.replaceAll('\r\n', '\n'))?.[1];
	const multi = (pad, step) => {
		const render = (ks, depth) => {
			const inner = pad + step.repeat(depth + 1);
			if (!ks.length) return `[${eol}${items.map((v) => `${inner}${q(v)}`).join(`,${eol}`)}${eol}${pad + step.repeat(depth)}]`;
			return `{${eol}${inner}${q(ks[0])}: ${render(ks.slice(1), depth + 1)}${eol}${pad + step.repeat(depth)}}`;
		};
		return `${q(keys[0])}: ${render(keys.slice(1), 0)}`;
	};
	const inline = () => {
		const render = (ks) => (ks.length ? `{ ${q(ks[0])}: ${render(ks.slice(1))} }` : `[${items.map(q).join(', ')}]`);
		return `${q(keys[0])}: ${render(keys.slice(1))}`;
	};
	const last = obj.members.at(-1)?.value;
	const whole = text.slice(obj.start, obj.end);
	let out;
	if (last) {
		const lastKeyAt = lineStart(text, last.start);
		const sameLine = !text.slice(lastKeyAt, last.start).includes('\n');
		const memberOwnLine = /^[ \t]*"(?:[^"\\]|\\.)*"[ \t]*:[ \t]*$/.test(text.slice(lastKeyAt, last.start));
		if (!whole.includes('\n')) {
			out = text.slice(0, last.end) + `, ${inline()}` + text.slice(last.end);
		} else if (sameLine && memberOwnLine) {
			const pad = indentOf(text, last.end);
			out = text.slice(0, last.end) + `,${eol}${pad}${multi(pad, unit ?? '\t')}` + text.slice(last.end);
		} else {
			return note('its last entry shares a line with another, so the entry cannot be added in place');
		}
	} else if (text.includes('\n') && text.slice(0, obj.start).trim() === '') {
		// An empty root object in a file that spans lines: expanded, in the file's own indentation (tabs when it has none).
		out = text.slice(0, obj.start) + `{${eol}${unit ?? '\t'}${multi(unit ?? '\t', unit ?? '\t')}${eol}}` + text.slice(obj.end);
	} else {
		out = text.slice(0, obj.start) + `{ ${inline()} }` + text.slice(obj.end);
	}
	const bad = check(out);
	return bad ? note(bad) : { status: 'edit', text: out, added: items };
}

// ----------------------------------------------------------- the report ---

/** `` `key` += "a", "b" `` for an array entry; a list over 100 characters goes one value per line, so a host can paste it. */
export function arrayEntry(key, rendered) {
	const one = rendered.join(', ');
	return one.length <= 100 ? `\`${key}\` += ${one}` : `\`${key}\` +=\n${rendered.map((r) => `      ${r}`).join(',\n')}`;
}

/** An edit: `<file>: added <entry>`; in a dry run `<file>: WOULD add <entry>`. */
export const editLine = (file, entry, dryRun) => `${file}: ${dryRun ? 'WOULD add' : 'added'} ${entry}`;

/** A note: nothing was written. The reason is why, the entry is exactly what to add by hand. */
export const noteLine = (file, reason, entry) => `${file}: NOT edited (${reason}). Add: ${entry}`;

/** An entry already there: nothing to write, nothing to add. `what` is what is there, short. */
export const presentLine = (file, what) => `${file}: present (${what})`;

/**
 * One planned host-file edit, whatever the file: `status` is `edit` (write `text`), `note`
 * (write nothing, `reason` says why) or `present` (nothing to do; `what` says what is there).
 * `entry` is the exact entry, the same text in the edit line and in the note.
 * @typedef {{ file: string, abs: string, status: 'edit' | 'note' | 'present', text?: string, reason?: string, entry?: string, what?: string }} HostEdit
 */

/** A HostEdit from an `Insert` into the array `key`; `what` is what "present" means in words. */
export function arrayHostEdit(file, abs, result, key, what) {
	if (result.status === 'present') return { file, abs, status: 'present', what };
	const entry = arrayEntry(key, result.added.map(q));
	return result.status === 'edit' ? { file, abs, status: 'edit', text: result.text, entry } : { file, abs, status: 'note', reason: result.reason, entry };
}

/** The report line for a planned edit, in whichever of the three shapes it is. */
export function lineFor(e, dryRun) {
	if (e.status === 'present') return presentLine(e.file, e.what);
	return e.status === 'edit' ? editLine(e.file, e.entry, dryRun) : noteLine(e.file, e.reason, e.entry);
}

/** Write an `edit` (not in a dry run) and return the line the report prints for it. */
export function applyHostEdit(e, dryRun) {
	if (e.status === 'edit' && !dryRun) {
		mkdirSync(dirname(e.abs), { recursive: true });
		writeFileSync(e.abs, e.text);
	}
	return lineFor(e, dryRun);
}

// ------------------------------------------------------------ biome.json ---

/** The paths bd writes in its own style, when `.beads/` is there: biome and prettier must stay off them. */
export const bdOwnedPaths = (root) => (existsSync(join(root, '.beads')) ? ['.beads', '.agents', '.codex', '.cursor', 'AGENTS.md'].filter((p) => existsSync(join(root, p))) : []);

/** A biome pattern list covers `!x` when `!x` is in it and nothing after its last occurrence puts files back. */
const negated = (list, v) => {
	const at = list.lastIndexOf(v);
	return at >= 0 && list.slice(at + 1).every((p) => typeof p === 'string' && p.startsWith('!'));
};

/**
 * biome.json: the `!` entries for bd's files and for the vendored plugin directory, appended to
 * `files.includes`. Measured on biome 2.5.12: an entry after a positive first pattern is read, and
 * the same entry before the `**` is not; so the edit needs Biome 2 (pinned in package.json), strict
 * JSON, no `extends`, and a list that starts with a positive pattern (or none, which gets `**`).
 * Null when there is nothing to keep biome off.
 *
 * @param {{ biome: boolean, deps: Record<string, string> }} d
 * @param {string} root
 * @param {{ bd: string[], plugin: boolean }} what bd-written paths, and whether the plugin directory lands
 * @returns {HostEdit | null}
 */
export function biomeEdit(d, root, { bd, plugin }) {
	const wanted = [...bd.map((p) => `!${p}`), ...(plugin ? ['!tools/oxlint/anti-slop'] : [])];
	if (!d.biome || !wanted.length) return null;
	const file = !existsSync(join(root, 'biome.json')) && existsSync(join(root, 'biome.jsonc')) ? 'biome.jsonc' : 'biome.json';
	const abs = join(root, file);
	const note = (reason) => ({ file, abs, status: 'note', reason, entry: arrayEntry('files.includes', wanted.map(q)) });
	if (file === 'biome.jsonc') return note('biome.jsonc is JSONC, which repo-gates does not rewrite');
	if (!existsSync(abs)) return note('there is no biome.json');
	const major = Number(/\d+/.exec(d.deps['@biomejs/biome'] ?? '')?.[0]);
	if (!(major >= 2)) return note('Biome 2 is not pinned in package.json, and Biome 1 reads `files.ignore`, not `files.includes`');
	const guard = (json) => {
		if ('extends' in json) return 'it uses `extends`';
		if (json.root === false) return 'it is a nested config (`root: false`)';
		const list = json.files?.includes;
		if (Array.isArray(list) && !(typeof list[0] === 'string' && !list[0].startsWith('!'))) return 'its `files.includes` does not start with a positive pattern, so a `!` entry would match nothing';
		return null;
	};
	const result = insertStrings(readFileSync(abs, 'utf8'), ['files', 'includes'], wanted, { seed: ['**'], covered: negated, guard });
	return arrayHostEdit(file, abs, result, 'files.includes', `${wanted.join(', ')} already in files.includes`);
}

// ----------------------------------------------- .claude/settings.json ---

/**
 * `.claude/settings.json`: the PreToolUse entries for the hooks repo-gates installs, merged
 * textually by `mergeSettings` (lib/settings.js). A file that cannot be merged is a note, and the
 * caller also stops the install on it: the hook scripts are installed to be registered.
 * Null when no hook is wanted.
 *
 * @param {string} root
 * @param {import('./settings.js').ClaudeHook[]} wanted
 * @returns {HostEdit | null}
 */
export function settingsHostEdit(root, wanted) {
	if (!wanted.length) return null;
	const file = '.claude/settings.json';
	const abs = join(root, file);
	const merged = mergeSettings(existsSync(abs) ? readFileSync(abs, 'utf8') : null, wanted);
	const entry = (hooks) =>
		arrayEntry(
			'hooks.PreToolUse',
			hooks.map((h) => q(entryOf(h))),
		);
	if (merged.refusal) return { file, abs, status: 'note', reason: merged.refusal, entry: entry(wanted) };
	if (!merged.added.length) return { file, abs, status: 'present', what: `${merged.present.map((h) => h.script.split('/').at(-1)).join(', ')} already registered` };
	return { file, abs, status: 'edit', text: merged.text, entry: entry(merged.added) };
}

// ---------------------------------------------------------- package.json ---

/** package.json: the `gates` script (`setGatesScript`, lib/pkg-json.js). @returns {HostEdit} */
export function gatesHostEdit(pkgPath, command) {
	const file = 'package.json';
	const entry = `\`scripts.gates\` = ${q(command)}`;
	const r = setGatesScript(readFileSync(pkgPath, 'utf8'), command);
	if (r.status === 'unchanged') return { file, abs: pkgPath, status: 'present', what: `scripts.gates is ${q(command)}` };
	return r.status === 'edit' ? { file, abs: pkgPath, status: 'edit', text: r.text, entry } : { file, abs: pkgPath, status: 'note', reason: r.reason, entry };
}

// ---------------------------------------------------------- tsconfig.json ---

/**
 * tsconfig.json: `compilerOptions.types` += "node", so the installed tests/**.ts see node types (TypeScript 6 loads no `@types`
 * package by default; a `types` list without `node` unloads it on any TypeScript: `nodeTypesLoad`, lib/plan.js). The one host-file
 * rule: an edit for strict JSON with no `extends`, whether it has a `types` array or none; for any other file a `NOT edited` note
 * with the exact entry. A config whose `types` cannot be read is a note too, and says so: nothing is guessed.
 *
 * `text` is the file as it will stand when this edit is applied (an earlier edit of the same file, `exclude`, has changed it).
 * An inherited `types` list is REPLACED by a `types` of the file's own, so the entry of a file that `extends` is the whole list.
 * Null when nothing is to be added.
 *
 * @param {ReturnType<import('./plan.js').nodeTypesLoad>} load
 * @param {string} file the host-relative name, `tsconfig.json`
 * @param {string} abs
 * @param {string} text
 * @returns {HostEdit | null}
 */
export function nodeTypesEdit(load, file, abs, text) {
	const entry = arrayEntry('compilerOptions.types', [q('node')]);
	if (load.unreadable && load.package) return { file, abs, status: 'note', reason: `${load.unreadable}, so whether TypeScript loads node types is not known`, entry };
	if (!load.needsNode) return null;
	const guard = (json) => ('extends' in json ? 'it uses `extends`' : null);
	const result = insertStrings(text, ['compilerOptions', 'types'], ['node'], { guard });
	if (result.status === 'present') return { file, abs, status: 'present', what: 'node is in compilerOptions.types' };
	const inherited = load.from && load.from !== file ? load : null;
	if (result.status === 'note' && inherited) {
		const whole = `[${[...load.types, 'node'].map(q).join(', ')}]`;
		return {
			file,
			abs,
			status: 'note',
			reason: result.reason,
			entry: `\`compilerOptions.types\` = ${whole} (the list ${inherited.from} sets, and "node": a \`types\` of its own replaces the one it extends)`,
		};
	}
	return arrayHostEdit(file, abs, result, 'compilerOptions.types', 'node is in compilerOptions.types');
}
