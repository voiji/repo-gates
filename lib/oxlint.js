// The anti-slop oxlint plugin: which payload files land, how the config lands,
// and what the installer has to say out loud. Kept apart from bin/repo-gates.js
// so that file stays argv + writes.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { arrayHostEdit, insertStrings } from './hostedit.js';
import { addCommand } from './pkg-json.js';

const DIR = 'tools/oxlint';
const CONFIG = '.oxlintrc.json';
/** Any of these means the host already configures oxlint; it is never rewritten. */
const HOST_CONFIGS = [CONFIG, '.oxlintrc.jsonc', 'oxlint.config.ts', 'oxlint.config.mts', 'oxlint.config.js', 'oxlint.config.mjs'];

const ENTRY = `${DIR}/anti-slop/index.ts`;

// A string (any quote kind, escapes honoured) is matched first so a comment marker inside one is kept.
const STRING = String.raw`"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\x60(?:[^\x60\\]|\\.)*\x60`;
const COMMENTS = new RegExp(`(${STRING})|/\\*[\\s\\S]*?\\*/|//[^\\n]*`, 'g');
const TRAILING_COMMAS = new RegExp(`(${STRING})|,(\\s*[}\\]])`, 'g');
const stripComments = (s) => s.replace(COMMENTS, (_m, str) => str ?? '');
/** oxlint accepts comments and trailing commas in `.json` too (measured on 1.82.0). */
const parseJsonc = (s) => JSON.parse(stripComments(s).replace(TRAILING_COMMAS, (_m, str, close) => str ?? close));

/** The host's oxlint config as `{ name, text }`, or null when there is none. */
const readHostConfig = (root) => {
	const name = HOST_CONFIGS.find((n) => existsSync(join(root, n)));
	return name ? { name, text: readFileSync(join(root, name), 'utf8') } : null;
};
const isJson = (name) => /\.jsonc?$/.test(name);

/** Parsed `.json`/`.jsonc` config, or undefined when it cannot be read as JSON (raw text first, comments only if that fails). */
function parseConfig(text) {
	try {
		return JSON.parse(text);
	} catch {
		try {
			return parseJsonc(text);
		} catch {
			return undefined;
		}
	}
}

/**
 * Will an oxlint run in this repo load the anti-slop plugin once init is done?
 * Yes when there is no oxlint config (init writes one that does), or when the
 * existing one already names the plugin entry in `jsPlugins`. The `slop-check`
 * gate hangs off this: a gate with that name running without the plugin would
 * be a green tick that claims more than it checked. A config that cannot be
 * read counts as no (gate withheld); `oxlintConfigUnreadable` tells that apart.
 */
export function oxlintLoadsPlugin(root) {
	const cfg = readHostConfig(root);
	if (!cfg) return true;
	if (!isJson(cfg.name)) return stripComments(cfg.text).includes(ENTRY);
	const plugins = parseConfig(cfg.text)?.jsPlugins;
	return Array.isArray(plugins) && plugins.some((p) => String(p?.specifier ?? p).includes(ENTRY));
}

/** True when the host config is `.json`/`.jsonc` and does not parse as JSON, so "does not load the plugin" was never checked. */
export function oxlintConfigUnreadable(root) {
	const cfg = readHostConfig(root);
	return Boolean(cfg && isJson(cfg.name) && parseConfig(cfg.text) === undefined);
}

/** True when the host config is `.json`/`.jsonc` and its `jsPlugins` is neither a list nor null: oxlint 1.82.0 rejects the whole file. */
function jsPluginsNotList(root) {
	const cfg = readHostConfig(root);
	if (!cfg || !isJson(cfg.name)) return false;
	const plugins = parseConfig(cfg.text)?.jsPlugins;
	return plugins !== undefined && plugins !== null && !Array.isArray(plugins);
}

const PLUGIN_DIR = `${DIR}/anti-slop`;
const PLUGIN_GLOB = `${PLUGIN_DIR}/**`;
/** The extensions oxlint lints as JS or TS. */
const LINTABLE = /\.[cm]?[jt]sx?$/;

/**
 * Is `entry` kept out of oxlint by the host's `ignorePatterns`? Only the exact
 * string counts, with no `!` element after its last occurrence. Globs are not
 * judged: a wrong "covered" fails the install commit, a wrong "not covered"
 * only prints a note the host did not need.
 */
function coveredBy(patterns, entry) {
	const at = patterns.lastIndexOf(entry);
	return at >= 0 && !patterns.slice(at + 1).some((p) => typeof p === 'string' && p.startsWith('!'));
}

/**
 * Does the host have its own file at payload path `f`? A file there is the
 * installer's when its text is the payload's outside the `@@TOKEN@@` fills, so
 * the answer is the same before the install, in the middle of it (the installer
 * copies a few files before this runs), after a re-run, and after the install
 * was committed. Nothing there is the installer's too: it will write it.
 * shortcut: a file the host edited after the install reads as the host's and
 * gets no entry, and so does the host's different file at a payload path under
 * --force (the installer overwrites it); take the written list from the call
 * site when either matters.
 */
function hostOwns(root, payloadDir, f) {
	const abs = join(root, f);
	if (!existsSync(abs)) return false;
	try {
		return !matchesTemplate(readFileSync(abs, 'utf8'), readFileSync(join(payloadDir, f), 'utf8'));
	} catch {
		return true;
	}
}

/** Does `text` equal `template` when each `@@TOKEN@@` in the template stands for any text? */
function matchesTemplate(text, template) {
	const parts = template.split(/@@[A-Z0-9_]+@@/);
	if (parts.length === 1) return text === template;
	if (!text.startsWith(parts[0])) return false;
	let at = parts[0].length;
	for (const part of parts.slice(1, -1)) {
		const i = text.indexOf(part, at);
		if (i < 0) return false;
		at = i + part.length;
	}
	const tail = parts.at(-1);
	return text.length - tail.length >= at && text.endsWith(tail);
}

/**
 * The ignore entries for the installed files this host's own oxlint config
 * would lint: every lintable payload file the host does not own (a file it
 * owns is skipped by the copy), and the plugin directory when its files land.
 * shortcut: the written-file list lives in bin/repo-gates.js, so a file a layer
 * or runner this host lacks would write (the Playwright scripts, say) is listed
 * too: nothing is ignored that is not an installer path, but a file the host
 * later creates there is kept out of the lint as well (the note says so); take
 * the exact list from the call site when that matters.
 */
function installedEntries(root, payloadDir, pluginFiles) {
	const own = walk(payloadDir)
		.map((p) => relative(payloadDir, p).split('\\').join('/'))
		.filter((f) => LINTABLE.test(f) && !f.startsWith(`${DIR}/`) && !hostOwns(root, payloadDir, f))
		.sort();
	return [...own, ...(pluginFiles.some((f) => !hostOwns(root, payloadDir, f)) ? [PLUGIN_GLOB] : [])];
}

/** What the ignorePatterns line does not say; printed with it unless every entry is already `present`. */
const IGNORE_CAVEAT =
	'oxlint config: the `ignorePatterns` entries are installer paths only, so your own files under scripts/ and tests/\n' +
	'    stay linted. A path may name a file this run does not write (the Playwright scripts, say); oxlint 1.94.0 accepts an\n' +
	'    entry for a file that is absent, and a file you later create at that path stays out of the lint too. A file you\n' +
	'    have edited or reformatted since the install is not listed: add its path yourself.';

/**
 * The edit for one oxlint config that lints installed files: its rules were written for the host's
 * files, so the installed paths go in its `ignorePatterns` (strict JSON: inserted; anything else: a note
 * with the same entries). `file` is the config's path from the repo root, `wanted` the entries relative to
 * the config's own directory (oxlint reads a nested config's `ignorePatterns` from there). `present` when
 * every entry is already there.
 *
 * @returns {import('./hostedit.js').HostEdit}
 */
function ignoreEditFor(root, file, name, text, wanted) {
	// A JS or TS config cannot be read here, so every entry is a note.
	const mine = isJson(name) ? parseConfig(text) : undefined;
	const held = mine?.ignorePatterns;
	const missing = wanted.filter((e) => !(Array.isArray(held) && coveredBy(held, e)));
	const abs = join(root, file);
	const what = `${wanted.length} installer paths already in ignorePatterns`;
	if (!missing.length) return { file, abs, status: 'present', what };
	if (name !== CONFIG) {
		const reason = isJson(name) ? `${file} is JSONC, which repo-gates does not rewrite` : `${file} is code, which repo-gates cannot read or edit`;
		return arrayHostEdit(file, abs, { status: 'note', reason, added: missing }, 'ignorePatterns', what);
	}
	const covered = (list, v) => coveredBy(list, v);
	return arrayHostEdit(file, abs, insertStrings(text, ['ignorePatterns'], missing, { covered }), 'ignorePatterns', what);
}

/** The path an entry names, without the `/**` that makes it a directory glob. */
const entryPath = (entry) => (entry === PLUGIN_GLOB ? PLUGIN_DIR : entry);

/**
 * Nested oxlint configs: oxlint reads `.oxlintrc.json`, `.oxlintrc.jsonc` and `oxlint.config.*`
 * below the root, and the CLOSEST config governs a file, so the root's `ignorePatterns` no longer keeps the
 * installed files below a nested config out of the lint (measured on oxlint 1.82.0; the nested config's own
 * `ignorePatterns` are relative to its directory, and an outer nested config's do not reach into an inner
 * one's). One edit per nested config that governs an installed path, with that path's entries relative to
 * the config's directory. Only a directory above an installed path is looked at, so a config anywhere else
 * (`src/`, say) is never read or written; the root config is handled in `ignoreEdits`.
 *
 * @param {string[]} wanted the root-relative entries (`installedEntries`)
 * @returns {import('./hostedit.js').HostEdit[]}
 */
function nestedIgnoreEdits(root, wanted) {
	const above = (path) => {
		const parts = path.split('/').slice(0, -1);
		return parts.map((_p, i) => parts.slice(0, i + 1).join('/'));
	};
	const dirs = [...new Set(wanted.flatMap((e) => above(entryPath(e))))].sort();
	const configs = dirs.flatMap((dir) => {
		const name = HOST_CONFIGS.find((n) => existsSync(join(root, dir, n)));
		return name ? [{ dir, name }] : [];
	});
	const governing = (entry) => configs.findLast((c) => above(entryPath(entry)).includes(c.dir));
	return configs.flatMap(({ dir, name }) => {
		const mine = wanted.filter((e) => governing(e)?.dir === dir).map((e) => e.slice(dir.length + 1));
		if (!mine.length) return [];
		const file = `${dir}/${name}`;
		return [ignoreEditFor(root, file, name, readFileSync(join(root, file), 'utf8'), mine)];
	});
}

/**
 * The edits for every host oxlint config that lints installed files: the root's (its `ignorePatterns`;
 * null when the installer wrote that config itself, it handles its own files, or when there is nothing to
 * keep out) and each nested one's (`nestedIgnoreEdits`).
 *
 * @returns {import('./hostedit.js').HostEdit[]}
 */
function ignoreEdits(root, payloadDir, pluginFiles) {
	const wanted = installedEntries(root, payloadDir, pluginFiles);
	if (!wanted.length) return [];
	const cfg = readHostConfig(root);
	let rootEdit = null;
	if (cfg) {
		const ours = parseConfig(readFileSync(join(payloadDir, CONFIG), 'utf8'));
		const mine = isJson(cfg.name) ? parseConfig(cfg.text) : undefined;
		if (mine === undefined || JSON.stringify(mine) !== JSON.stringify(ours)) rootEdit = ignoreEditFor(root, cfg.name, cfg.name, cfg.text, wanted);
	}
	return [...(rootEdit ? [rootEdit] : []), ...nestedIgnoreEdits(root, wanted)];
}

/** What TypeScript's default `exclude` holds that an explicit `exclude` replaces (outDir is added when set). */
const TS_DEFAULT_EXCLUDES = ['node_modules', 'bower_components', 'jspm_packages'];

const normGlob = (s) =>
	String(s)
		.replace(/^(\.\/)+/, '')
		.replace(/(\/\*\*)?(\/\*)?\/*$/, '');

/**
 * Pure: the tsconfig.json text with the plugin directory added to `exclude`, as a textual insertion.
 * `{ status: 'edit', text, added }` | `{ status: 'present' }` (already excluded, `extends` or not: no write) |
 * `{ status: 'unsafe', reason, added }` (not strict JSON, or `extends`, or an `exclude` that is not
 * an array: nothing written, `added` is what to add by hand). With no `exclude`, the new array also
 * carries the defaults an explicit `exclude` replaces (and `outDir`, when set).
 */
export function excludePluginInTsconfig(text) {
	const covers = (e) => {
		const n = normGlob(e);
		return n !== '' && (n === PLUGIN_DIR || PLUGIN_DIR.startsWith(`${n}/`));
	};
	const r = insertStrings(text, ['exclude'], [PLUGIN_DIR], {
		seed: (json) => [...TS_DEFAULT_EXCLUDES, ...(typeof json.compilerOptions?.outDir === 'string' && json.compilerOptions.outDir ? [json.compilerOptions.outDir] : [])],
		covered: (list) => list.some((e) => typeof e === 'string' && covers(e)),
		guard: (json) => ('extends' in json ? 'it uses `extends`' : null),
	});
	// The guard (`extends`) answers before the array is read, so a file that has `extends` and already covers the folder comes back as a
	// note with nothing in it to add: that is `present`, not a note (a real host: `extends` and an `exclude` that holds `tools`).
	if (r.status === 'note' && !r.added.length) return { status: 'present', added: [] };
	return r.status === 'note' ? { status: 'unsafe', reason: r.reason, added: r.added } : r;
}

const walk = (dir) =>
	readdirSync(dir).flatMap((n) => {
		const p = join(dir, n);
		return statSync(p).isDirectory() ? walk(p) : [p];
	});

/** Node's native type stripping, which loads the plugin's `.ts` entry, is on by default from 22.18. */
function nodeStripsTypes(version = process.versions.node) {
	const [major, minor] = version.split('.').map(Number);
	return major > 22 || (major === 22 && minor >= 18);
}

/**
 * @param {ReturnType<import('./plan.js').detect>} d
 * @param {string} root host repo root
 * @param {string} payloadDir absolute path to payload/
 * @returns {{ files: string[], config: string | null, notes: string[], hostEdits: import('./hostedit.js').HostEdit[] }}
 *   `files` are payload-relative paths to copy as they are; `config` is the
 *   payload-relative config to write, or null when the host already has one;
 *   `hostEdits` are the host files this plan edits or leaves a note for (oxlint config, tsconfig.json).
 */
export function oxlintPlan(d, root, payloadDir) {
	if (!d.oxlint) return { files: [], config: null, notes: [], hostEdits: [], missing: [] };
	if (!d.oxlintPlugins) {
		// The plugin imports `@oxlint/plugins`. Without it a config that names the
		// plugin makes EVERY oxlint run here crash at load, so nothing is written.
		const command = addCommand(d.pm, [`@oxlint/plugins@${String(d.deps.oxlint).replace(/^[\^~]/, '')}`], { exact: true });
		const lint = ignoreEdits(root, payloadDir, []);
		return {
			files: [],
			config: null,
			hostEdits: lint,
			notes: [
				...(lint.some((e) => e.status !== 'present') ? [IGNORE_CAVEAT] : []),
				'oxlint is a dependency but `@oxlint/plugins` is not, so the anti-slop plugin\n' +
					'    and its `slop-check` gate were NOT installed (the plugin imports that\n' +
					'    package). Add it at the SAME exact version as oxlint, then re-run:\n' +
					`      ${command}`,
			],
			// The same fact as the note, for `--plan-json`: the part that is left out, the package it needs, the command.
			missing: [{ part: 'slop-gate', layers: [], packages: ['@oxlint/plugins'], command }],
		};
	}

	const files = walk(join(payloadDir, DIR))
		.map((p) => relative(payloadDir, p).split('\\').join('/'))
		// Effect architecture policy: only where Effect is in use.
		.filter((p) => d.effect || !p.startsWith(`${DIR}/anti-slop/effect/`))
		.sort();
	const notes = [];
	const hostConfig = HOST_CONFIGS.find((n) => existsSync(join(root, n)));

	if (hostConfig && !d.oxlintLoadsPlugin) {
		const { $schema: _schema, ...keys } = JSON.parse(readFileSync(join(payloadDir, CONFIG), 'utf8'));
		const verdict = oxlintConfigUnreadable(root)
			? `already exists and could not be read as JSON, so the installer cannot tell whether\n    it loads the anti-slop plugin; left`
			: jsPluginsNotList(root)
				? `already exists and its \`jsPlugins\` is not a list, so the installer cannot tell whether it\n    loads the anti-slop plugin, and oxlint itself rejects the file; left`
				: 'already exists and does not load the anti-slop plugin — left';
		notes.push(
			`${hostConfig} ${verdict}\n` +
				'    untouched. The plugin files are installed but nothing runs them, so the\n' +
				'    `slop-check` gate is WITHHELD, and so is the pre-commit `slop` job: under\n' +
				'    those names, oxlint without the plugin would claim more than it checked. (A host\n' +
				"    with oxlint has its own `oxlint:` job in lefthook.yml's pre-commit instead:\n" +
				'    staged files, host config, not the slop job.) Merge these keys into\n' +
				`    ${hostConfig} by hand, then add BOTH by hand: \`slop-check\` / "${d.pm.exec} oxlint" in\n` +
				'    scripts/gates.sh, and this job under `commands:` of the pre-commit block in\n' +
				'    lefthook.yml, as printed (the job at four spaces; skip it where lefthook.yml is not used):\n' +
				`    slop:\n      run: ${d.pm.exec} oxlint\n` +
				'    Or, once the keys are merged, re-run init: it adds the `slop-check` row to\n' +
				'    scripts/gates.sh itself, and prints the job if the pre-commit block lacks it.\n' +
				JSON.stringify(keys, null, 2)
					.split('\n')
					.map((l) => `      ${l}`)
					.join('\n'),
		);
	} else if (!existsSync(join(root, 'src'))) {
		notes.push(
			'.oxlintrc.json scopes four anti-slop rules to `src/**` and this repo has no\n' +
				'    src/ directory, so those four check NOTHING until you change that\n' +
				"    override's `files` to where production code lives. oxlint does not warn\n" +
				'    about a glob that matches no file.',
		);
	}
	const hostEdits = ignoreEdits(root, payloadDir, files);
	if (hostEdits.some((e) => e.status !== 'present')) notes.push(IGNORE_CAVEAT);
	if (d.deps.oxlint !== d.deps['@oxlint/plugins']) {
		notes.push(
			`oxlint (${d.deps.oxlint}) and @oxlint/plugins (${d.deps['@oxlint/plugins']}) are not pinned to the\n` +
				'    same version. The plugin API ships with the linter: pin both to one exact\n' +
				'    version so an upgrade moves them together.',
		);
	}
	if (d.pm.name !== 'bun' && !nodeStripsTypes()) {
		notes.push(
			`The anti-slop plugin entry is a .ts file and this Node (${process.versions.node}) does not strip\n` +
				'    types by default (22.18+ does). `slop-check` will fail to load the plugin\n' +
				'    until Node is newer, or the gate command is prefixed with\n' +
				'    NODE_OPTIONS=--experimental-strip-types (Node 22.6+).',
		);
	}
	// tsc walks the plugin unless the host's tsconfig.json excludes it.
	const tsPath = join(root, 'tsconfig.json');
	if (existsSync(tsPath)) {
		const r = excludePluginInTsconfig(readFileSync(tsPath, 'utf8'));
		hostEdits.push(arrayHostEdit('tsconfig.json', tsPath, r.status === 'unsafe' ? { status: 'note', reason: r.reason, added: r.added } : r, 'exclude', `${PLUGIN_DIR} already excluded`));
	}
	// biome has its own line (biomeEdit in lib/hostedit.js); the other walkers are told here.
	const walkers = [d.eslint && 'eslint', d.typescript && !existsSync(tsPath) && 'tsc'].filter(Boolean);
	if (walkers.length) {
		notes.push(
			`tools/oxlint/anti-slop/ is vendored verbatim and does not follow this repo's\n` +
				`    style. If ${walkers.join(' / ')} walks it, add \`tools/oxlint/anti-slop/**\` to its\n` +
				'    ignore/exclude list (the files import each other with `.ts`\n' +
				'    extensions, which tsc rejects without allowImportingTsExtensions).',
		);
	}
	if (d.effect) {
		notes.push(
			'`effect` is a dependency, so the anti-slop Effect sub-plugin was installed\n' +
				'    too. It is NOT registered. To turn it on, add to the oxlint config:\n' +
				'      "jsPlugins": [..., { "name": "anti-slop-effect", "specifier": "./tools/oxlint/anti-slop/effect/index.ts" }]\n' +
				'      "rules": { ..., "anti-slop-effect/no-service-constructor-imports": "error" }',
		);
	}
	return { files, config: hostConfig ? null : CONFIG, notes, hostEdits, missing: [] };
}
