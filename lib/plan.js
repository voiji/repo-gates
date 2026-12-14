// Detection and derivation. Everything project-specific about an install is
// decided here and nowhere else, so `bin/repo-gates.js` is only argv + writes.
import { accessSync, constants, existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, delimiter, dirname, isAbsolute, join, relative } from 'node:path';
import { oxlintLoadsPlugin } from './oxlint.js';
import { addCommand } from './pkg-json.js';
import { specSet } from '../payload/scripts/lib/spec-set.mjs';

export const PMS = [
	{
		name: 'bun',
		locks: ['bun.lock', 'bun.lockb'],
		install: 'bun install',
		frozen: 'bun install --frozen-lockfile',
		run: 'bun run',
		// Plain `bunx`, not `bunx --bun`: `--bun` forces the Bun runtime on every tool,
		// and vitest 5.1.1 under bun 1.4.4 crashes there (`child.channel?.unref is not a
		// function`). Without it a tool runs under its own shebang, as in upstream.
		exec: 'bunx',
		// npm and yarn classic have no dedupe --check equivalent, so those repos
		// simply get one gate fewer rather than a gate that lies.
		dedupe: 'bun dedupe --check',
	},
	{
		name: 'pnpm',
		locks: ['pnpm-lock.yaml'],
		install: 'pnpm install',
		frozen: 'pnpm install --frozen-lockfile',
		run: 'pnpm run',
		exec: 'pnpm exec',
		dedupe: 'pnpm dedupe --check',
	},
	{
		name: 'yarn',
		locks: ['yarn.lock'],
		install: 'yarn install',
		frozen: 'yarn install --frozen-lockfile',
		run: 'yarn',
		exec: 'yarn',
		dedupe: null,
	},
	{
		name: 'npm',
		locks: ['package-lock.json'],
		install: 'npm install',
		frozen: 'npm ci',
		run: 'npm run',
		exec: 'npx',
		dedupe: null,
	},
];

const anyExists = (root, names) => names.find((n) => existsSync(join(root, n)));

/** Does a `scripts/*.json` here already record a commit beside its numbers (a
 *  key ending in `Commit`)? That is a ratchet baseline from an earlier install,
 *  and it is what scripts/check-baseline-commits.mjs guards. */
function hasCommitBaseline(root) {
	const dir = join(root, 'scripts');
	if (!existsSync(dir)) return false;
	return readdirSync(dir).some((f) => f.endsWith('.json') && /"\w*Commit"\s*:/.test(readFileSync(join(dir, f), 'utf8')));
}

/** Is `name` an executable on this process's PATH? A scan, not a spawn: the
 *  question is "is it installed", and running it to find out costs a process. */
function onPath(name, path = process.env.PATH ?? '') {
	return path
		.split(delimiter)
		.filter(Boolean)
		.some((dir) => {
			try {
				accessSync(join(dir, name), constants.X_OK);
				return true;
			} catch {
				return false;
			}
		});
}

/**
 * The board layer's prerequisite: `bd` on the PATH AND a `.beads` directory in
 * the host (a bd database this repo already set up). The installer never runs
 * `bd init`: the issue prefix and the database are the host's to choose. The
 * layer itself is `--with-board` (lib/layers.js); detection only says whether
 * that flag can be honoured. `missing` names what was not found, for the line
 * or the refusal that says why nothing of the layer was written.
 */
export function boardFor(d) {
	const missing = [];
	if (!d.bd) missing.push('`bd` is not on the PATH');
	if (!d.beads) missing.push('there is no .beads directory (`bd init` here sets one up)');
	return { on: missing.length === 0, missing };
}

/** board-sync's entry in gates.sh's CI_SKIP_WHY. Bash double-quoted, so it holds
 *  no double quote, dollar, backtick or backslash (ciSkipArrays asserts it). */
export const BOARD_SYNC_CI_SKIP =
	'compares the tracked board snapshot docs/board.jsonl with the bd database, and a CI runner has neither bd nor the Dolt data behind it (it lives under refs/dolt/data, which checkout does not fetch) - the gate would fail closed on every run, for a true reason that means nothing there. The snapshot CONTENT is still judged in CI, by parked-items and review-undone; only its agreement with bd is not, and that is decided where bd is: the gates command on the main branch before a push, which is strict about it.';

/**
 * Resolve a payload file's layer-marked sections. A block between
 * `<!-- repo-gates:<layer> -->` and `<!-- /repo-gates:<layer> -->` is kept when
 * that layer is on; one between `<!-- repo-gates:no-<layer> -->` and its close
 * is kept when it is off. The markers themselves never land in the host.
 * Throws on a marker left over, so a typo cannot ship both variants. A block
 * may hold another of a different name; the inner one is resolved on the next
 * pass.
 *
 * @param {string} text
 * @param {Record<string, boolean>} on  e.g. { board: true }
 */
export function resolveSections(text, on) {
	let out = text;
	for (let prev = null; prev !== out;) {
		prev = out;
		out = out.replace(/<!-- repo-gates:(no-)?([a-z][\w-]*) -->\n([\s\S]*?)<!-- \/repo-gates:\1\2 -->\n/g, (_, no, layer, body) => (Boolean(on[layer]) !== Boolean(no) ? body : ''));
	}
	const left = /<!-- \/?repo-gates:[a-z][\w-]*\b[^>]*-->/.exec(out);
	if (left) throw new Error(`unresolved layer marker ${left[0]}`);
	return out;
}

/**
 * The suppression files check-parked-items scans for an untagged deferral: a
 * lint config or a ratchet allowlist, a place whose purpose is "allowed for
 * now". Only those present when the installer runs are written into the gate,
 * because a listed file that is not tracked fails it.
 */
export const PARKED_SUPPRESSION_CANDIDATES = [
	'.oxlintrc.json',
	'eslint.config.js',
	'eslint.config.mjs',
	'eslint.config.cjs',
	'eslint.config.ts',
	'biome.json',
	'biome.jsonc',
	'scripts/test-clone-allowlist.json',
	'scripts/type-laundering-allowlist.json',
	'scripts/e2e-baseline.json',
];

/** The array body injected into check-parked-items.mjs at @@PARKED_SUPPRESSION_FILES@@. */
export function suppressionFilesArray(files) {
	return files.map((f) => `\t${JSON.stringify(f)},`).join('\n');
}

/**
 * The temp-dir helpers to install: one per detected runner. Each row is also
 * the allowlist entry scripts/check-temp-dirs.mjs is filled with, so the gate
 * exempts exactly the helpers that were installed.
 */
export function tempDirHelpers(d) {
	const helpers = [];
	if (d.vitest) {
		helpers.push({
			path: 'tests/helpers/temp-dir.ts',
			why: 'the unit-test helper — registry + afterAll drain + exit backstop',
			use: 'tempDir(prefix)       from tests/helpers/temp-dir    (vitest)',
		});
	}
	if (d.playwright) {
		helpers.push({
			path: 'tests/e2e/temp-dir.ts',
			why: 'the Playwright helper — one run root, removed by global teardown',
			use: 'e2eTempDir(prefix)    from tests/e2e/temp-dir        (Playwright specs)',
		});
	}
	return helpers;
}

/**
 * What a host's vitest brings with it, for the `leaves` of the vitest row: the temp-dirs gate and its script, where no other runner
 * has brought them, and the unit-test helper. The same fact that decides those parts at install: `tempDirHelpers` (the helper per
 * runner) and, from it, whether the gate is in the set at all (a helper is installed).
 */
export function vitestBrings(d) {
	const before = tempDirHelpers({ ...d, vitest: false });
	const added = tempDirHelpers({ ...d, vitest: true }).filter((h) => !before.some((b) => b.path === h.path));
	return [...(before.length ? [] : ['scripts/check-temp-dirs.mjs', 'the temp-dirs gate']), ...added.map((h) => h.path)];
}

/** The array body injected into check-temp-dirs.mjs at @@TEMP_DIR_HELPERS@@. */
export function tempDirHelpersArray(helpers) {
	return helpers.map((h) => `\t${JSON.stringify([h.path, h.why, h.use])},`).join('\n');
}

const CONFIG_EXT = '(?:ts|js|mjs|cjs|mts|cts)';
const REACH_DIRS = [
	['src/', 'application source: what the browser runs. Every spec asserts against it.'],
	['app/', 'application source (a framework app directory): what the browser runs.'],
	['pages/', 'route modules: each one is a page the browser loads.'],
	['components/', 'the UI components the pages render.'],
	['public/', 'served to the browser verbatim, not through any transform. A changed byte here changes what the page loads with no diff in the source.'],
	['static/', 'served to the browser verbatim, not through any transform. A changed byte here changes what the page loads with no diff in the source.'],
	['assets/', 'assets the build imports or serves.'],
	['styles/', 'stylesheets the pages load.'],
	['tests/fixtures/', 'the input files the specs feed in. A different fixture is a different assertion, with the spec file unchanged.'],
];
const REACH_FILES = [
	[
		new RegExp(`^playwright(?:\\.[\\w-]+)?\\.config\\.${CONFIG_EXT}$`),
		'a Playwright config: discovery (testDir/testIgnore), timeouts, workers and webServer. It decides which tests exist and what serves them.',
	],
	[
		new RegExp(`^(?:vite|svelte|next|nuxt|astro|remix|webpack|rollup|rspack|postcss|tailwind)\\.config\\.${CONFIG_EXT}$`),
		'how the source becomes what the dev server actually serves: plugins, aliases, chunking, styles.',
	],
	[/^index\.html$/, 'the HTML entry the dev server serves.'],
];

/**
 * The paths a change to which can reach the browser, as `[path, why]` rows for
 * scripts/lib/browser-reach.mjs. DERIVED from what exists at install: the
 * source and asset directories present, the spec directory, the Playwright,
 * bundler and framework configs at the root, the manifest and the lockfile.
 * Over-broad is the safe error (one extra sweep); under-broad is a false claim.
 */
export function browserReach(d) {
	const root = dirname(d.pkgPath);
	const rows = [];
	const has = (p) => existsSync(join(root, p));
	for (const [p, why] of REACH_DIRS) if (has(p)) rows.push([p, why]);
	const e2eWhy = 'the specs and their helpers, including the lease check and temp-dir helper a globalSetup imports.';
	rows.push(['tests/e2e/', e2eWhy]);
	const top = readdirSync(root).sort();
	for (const [re, why] of REACH_FILES) for (const f of top) if (re.test(f)) rows.push([f, why]);
	// A testDir elsewhere is the spec directory too. The SAME derivation the red-arms gate
	// runs at gate time (payload/scripts/lib/spec-set.mjs): two reads of one config would
	// disagree. The gate's RED_ARMS_SPECS override is a gate-time choice and is not read here.
	for (const c of specSet(root, {}).configs) {
		for (const d of c.dirs) {
			const dir = `${d}/`;
			if (!dir.startsWith('.') && !rows.some(([p]) => p === dir)) rows.push([dir, `the specs (testDir in ${c.file}).`]);
		}
	}
	rows.push(['package.json', 'the dependency set (what the browser executes) and the scripts around the run. A dependency bump with no source change still changes the page.']);
	if (d.lock) rows.push([d.lock, 'the resolution package.json only describes. An install against a changed lock serves different code with an unchanged package.json.']);
	rows.push(['scripts/app-identity.mjs', 'DEFAULT_PORT and the identity markers that the sweep and its server check read.']);
	return rows;
}

/** The array body injected into browser-reach.mjs at @@BROWSER_REACH@@. */
export function browserReachArray(rows) {
	return rows.map((r) => `\t${JSON.stringify(r)},`).join('\n');
}

/**
 * The largest major version a declared `typescript` range can resolve to, or
 * Infinity when the range has no upper bound that says (`latest`, `*`, `>=5`, an
 * empty string, a dist-tag): an unbounded range installs the newest release.
 * An `npm:` alias is judged by what follows its last `@`; the one alias that
 * is known to carry the JS compiler API whatever its number is
 * `@typescript/typescript6`.
 */
export function maxMajorOf(range) {
	let r = String(range ?? '').trim();
	if (/^npm:@typescript\/typescript6(?:@|$)/.test(r)) return 6;
	if (r.startsWith('npm:')) r = r.slice(r.lastIndexOf('@') + 1);
	const majors = r.split('||').map((alt) => {
		const a = alt.trim().replace(/^v/, '');
		const hyphen = /^\S+\s+-\s+v?(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?\s*$/.exec(a);
		if (hyphen) return /\d/.test(hyphen[1]) ? Number(hyphen[1]) : Infinity;
		const upper = /<(=?)\s*v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(a);
		if (upper) {
			const [, eq, maj, min = '0', pat = '0'] = upper;
			return !eq && min === '0' && pat === '0' ? Number(maj) - 1 : Number(maj);
		}
		const m = /^[\^~=]?\s*(\d+)(?:\.|$)/.exec(a);
		return m ? Number(m[1]) : Infinity;
	});
	return Math.max(...majors);
}

/** `typescript` as installed: walk up from the host to the first node_modules that has it. */
const installedTypescript = (root) => installedVersion(root, 'typescript');

/** The version of package `name` as installed: walk up from the host to the first node_modules that has it. */
function installedVersion(root, name) {
	for (let dir = root; ; dir = dirname(dir)) {
		const f = join(dir, 'node_modules', name, 'package.json');
		if (existsSync(f)) {
			try {
				return JSON.parse(readFileSync(f, 'utf8')).version ?? null;
			} catch {
				return null;
			}
		}
		if (dirname(dir) === dir) return null;
	}
}

/**
 * Does the host's `typescript` expose the JS compiler API (`ts.createPrinter`,
 * `ts.createSourceFile`)? No gate imports it any more (mirrors, test-clones and
 * type-laundering parse with oxc-parser, see driftParserFor); the answer stays a
 * fact of the plan (`detected.typescriptCompilerApi`). TypeScript 7 is the
 * native compiler and its main entry exports no such API (measured:
 * `require('typescript')` has 2 keys, `createPrinter` undefined at 7.0.2), so: with the package INSTALLED, the answer is its major (< 7); with it
 * only DECLARED (no node_modules yet), the answer is yes only when every version
 * the range can resolve to is below 7 (`^5.9.3`, `~6.0`, `<7`); `^7`, `latest`,
 * `*`, `>=5` or any range with no upper bound is no, because the install that
 * follows resolves it to 7. `on` is false when `typescript` is not a dependency.
 */
export function tsApiFor(root, range) {
	if (range === undefined) return { on: false, why: 'typescript is not a dependency' };
	const v = installedTypescript(root);
	if (v) {
		const major = Number.parseInt(v, 10);
		return { on: major < 7, why: `typescript ${v} is installed` };
	}
	const max = maxMajorOf(range);
	return { on: max < 7, why: `typescript is declared as "${range}" and not installed` };
}

/**
 * THE `oxc-parser` version that mirrors, test-clones and type-laundering are
 * measured against: repo-gates' own devDependency, the one its tests and its
 * parity runs use. scripts/lib/ts-decls.mjs prints each body from the oxc tree,
 * and a 0.x release can rename the tree's fields, so the host gets this exact
 * version (a test holds ts-decls' own copy of the number equal to this one).
 */
export const OXC_PARSER = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).devDependencies['oxc-parser'];

/**
 * The Node versions OXC_PARSER supports: its `engines.node`, word for word (a test holds the two equal). It is
 * narrower than repo-gates' own `>=18`, so the drift layer's three parser gates have a higher Node floor than the
 * rest of the gate set.
 */
export const OXC_PARSER_NODE = '^20.19.0 || >=22.12.0';

/** Is Node `version` inside `range`? Only the two forms OXC_PARSER_NODE uses: `^a.b.c` and `>=a.b.c`, joined by `||`. */
export function nodeIn(range, version) {
	const num = (v) => String(v).replace(/^v/, '').split('.').map(Number);
	const atLeast = (a, b) => (a[0] !== b[0] ? a[0] > b[0] : a[1] !== b[1] ? a[1] > b[1] : a[2] >= b[2]);
	const v = num(version);
	return range.split('||').some((part) => {
		const m = /^\s*(\^|>=)\s*(\d+\.\d+\.\d+)\s*$/.exec(part);
		if (!m) throw new Error(`nodeIn: unsupported range part "${part}"`);
		const floor = num(m[2]);
		return atLeast(v, floor) && (m[1] === '>=' || v[0] === floor[0]);
	});
}

/**
 * The host's own Node pin, `{ source, version }` as written, or null. The first of these that holds a value:
 * `.nvmrc`, `.node-version` (the two files the CI workflow's `node-version-file` reads), the `nodejs` (or `node`)
 * line of `.tool-versions`, then package.json's `volta.node` and `engines.node`.
 */
export function hostNodePin(root, pkg) {
	// A pin file that cannot be read (a directory, no permission) holds no pin: skip it, never crash the plan.
	const read = (f) => {
		try {
			return readFileSync(join(root, f), 'utf8');
		} catch {
			return '';
		}
	};
	const lines = (f) =>
		read(f)
			.split(/\r?\n/)
			.map((l) => l.replace(/#.*/, '').trim())
			.filter(Boolean);
	for (const f of ['.nvmrc', '.node-version']) {
		const [first] = lines(f);
		if (first) return { source: f, version: first };
	}
	const tool = lines('.tool-versions')
		.map((l) => l.split(/\s+/))
		.find(([name, v]) => (name === 'nodejs' || name === 'node') && v);
	if (tool) return { source: '.tool-versions', version: tool[1] };
	for (const [source, v] of [
		['package.json volta.node', pkg?.volta?.node],
		['package.json engines.node', pkg?.engines?.node],
	]) {
		if (typeof v === 'string' && v.trim()) return { source, version: v.trim() };
	}
	return null;
}

/**
 * Is a pinned Node in OXC_PARSER_NODE: `in`, `out`, or `unknown`. A pin decides only as a version: `22.12.0`, or
 * `24` and `20.19` when every version they name falls on one side of the range. Within one major, the range holds
 * every version from a floor up (each `^a.b.c` and each `>=a.b.c` part does), so the lowest and the highest
 * version of the pin decide it. A range or an alias (`>=18`, `lts/*`, `node`) is `unknown`.
 */
function pinVerdict(version) {
	const m = /^v?(\d+)(?:\.(\d+)(?:\.(\d+))?)?$/.exec(version);
	if (!m) return 'unknown';
	const [, major, minor, patch] = m;
	const lo = nodeIn(OXC_PARSER_NODE, `${major}.${minor ?? 0}.${patch ?? 0}`);
	const hi = nodeIn(OXC_PARSER_NODE, `${major}.${minor ?? 99999}.${patch ?? 99999}`);
	if (lo !== hi) return 'unknown';
	return lo ? 'in' : 'out';
}

/**
 * The Node that the parser gates will run on, judged against OXC_PARSER_NODE: `{ verdict, version, source }`. The
 * host's pin decides when it has one (see hostNodePin, pinVerdict); `source` names it. With no pin, the installer's
 * own Node decides, and `source` is null. The inferred `oxc-parser` answer and the installer's notes both read this.
 */
export function parserNodeFor(root, pkg, installer = process.versions.node) {
	const pin = hostNodePin(root, pkg);
	if (!pin) return { verdict: nodeIn(OXC_PARSER_NODE, installer) ? 'in' : 'out', version: installer, source: null };
	return { verdict: pinVerdict(pin.version), version: pin.version, source: pin.source };
}

/** Where a parserNodeFor answer comes from, for a note or an evidence string. */
export const parserNodeWhere = (pn) => (pn.source ? `${pn.source} pins Node \`${pn.version}\`` : `the host pins no Node, and the installer runs on Node ${pn.version}`);

/** The installer's note on a parserNodeFor answer that is not `in`, or null. */
export function parserNodeNote(pn) {
	if (pn.verdict === 'in') return null;
	const head = `mirrors / test-clones / type-laundering parse with \`oxc-parser\`, which needs Node\n    ${OXC_PARSER_NODE}. `;
	if (pn.verdict === 'unknown') {
		return `${head}${parserNodeWhere(pn)}, which is not one version, so the\n    installer cannot tell whether those gates load on it. Run them on a Node in that range.`;
	}
	return (
		`${head}${parserNodeWhere(pn)}, outside that range, so those gates\n` + '    can fail to load there. Run them on a Node in the range. The rest of the gate set needs\n' + '    Node 18 or later.'
	);
}

/** Whether the setup skill's inferred plan adds the parser, as the note on the left-out gates says it. */
export const parserSkillLine = (pn) =>
	pn.verdict === 'out' ? `The setup skill does not add it by default: ${parserNodeWhere(pn)}, outside its range.` : 'The setup skill adds it with the drift layer unless the owner declines it.';

/** The gates that parse with oxc-parser, in gate-set order. */
export const PARSER_GATES = ['mirrors', 'test-clones', 'type-laundering'];

/**
 * The installed files of those gates that are ONE UNIT: the library and the three checks. A check of one repo-gates
 * version with the library of another does not run (each check refuses it, see TS_DECLS_VERSION in
 * scripts/lib/ts-decls.mjs), so the installer refreshes the four together.
 */
export const PARSER_FILES = ['scripts/lib/ts-decls.mjs', ...PARSER_GATES.map((g) => `scripts/check-${g}.mjs`)];

/** `0.161` of `0.161.0`: the part of a version that a 0.x parser keeps its tree stable within. */
const minorOf = (v) => v.split('.').slice(0, 2).join('.');

/**
 * Can mirrors, test-clones and type-laundering parse here? They import
 * `oxc-parser` (no `typescript`, so TypeScript 7 hosts keep them) and hold
 * the tree to OXC_PARSER's minor. With the package INSTALLED, the answer is its
 * version; with it only DECLARED, yes only when the range stays in that minor
 * (`0.161.0`, `^0.161.0`, `~0.161.2`). `on` is false when it is neither.
 */
export function driftParserFor(root, range) {
	const v = installedVersion(root, 'oxc-parser');
	if (v) return { on: minorOf(v) === minorOf(OXC_PARSER), why: `oxc-parser ${v} is installed` };
	if (range === undefined) return { on: false, why: 'oxc-parser is not a dependency' };
	// `^` keeps the minor only below 1.0.0 (`^0.161.0` is <0.162.0, `^1.2.0` is <2.0.0).
	const pinned = /^([\^~=]?)\s*v?((\d+)\.\d+\.\d+)$/.exec(String(range).trim());
	const held = Boolean(pinned) && (pinned[1] !== '^' || pinned[3] === '0') && minorOf(pinned[2]) === minorOf(OXC_PARSER);
	return { on: held, why: `oxc-parser is declared as "${range}" and not installed` };
}

/** Packages that give `node:` modules their types: `@types/node`, and the two Bun ones, which depend on it. */
export const NODE_TYPES_PACKAGES = ['@types/node', 'bun-types', '@types/bun'];

/**
 * The package, if any, that supplies node types to this host: one of
 * NODE_TYPES_PACKAGES declared as a dependency or installed in a node_modules at
 * or above the host. Measured with a borrowed tsc under `strict`: the installed
 * tests/**.ts type-check with `@types/node` present, and with `bun-types` or
 * `@types/bun` alone (each pulls `@types/node` in as a dependency).
 */
export function nodeTypesFor(root, deps) {
	const declared = NODE_TYPES_PACKAGES.find((n) => deps[n]);
	if (declared) return declared;
	for (let dir = root; ; dir = dirname(dir)) {
		const found = NODE_TYPES_PACKAGES.find((n) => existsSync(join(dir, 'node_modules', n, 'package.json')));
		if (found) return found;
		if (dirname(dir) === dir) return null;
	}
}

/** The `types` entries that load node's types where the package is installed: measured on TypeScript 6.0.3 with `@types/bun` alone, `node`, `bun` and `bun-types` each made `node:fs` resolve. */
export const NODE_TYPES_LISTED = ['node', 'bun', 'bun-types'];

/** The major of the TypeScript this host runs: the installed one, else the largest the declared range can resolve to (see tsApiFor); null when `typescript` is neither. */
function typescriptMajor(root, range) {
	const v = installedTypescript(root);
	if (v) return Number.parseInt(v, 10);
	return range === undefined ? null : maxMajorOf(range);
}

/** How many `extends` hops a tsconfig may take before the reading stops (a cycle is caught earlier, by path). */
const EXTENDS_DEPTH = 12;

/**
 * Where an `extends` entry points, as an absolute path: `{ path }`, or `{ why }` when it cannot be followed. Followed: a relative
 * path (`.json` is added when it has no extension) and a package's `tsconfig*.json` in a node_modules at or above the config
 * (`expo/tsconfig.base`, `@tsconfig/strictest`, which takes the package's `tsconfig` field, else its `tsconfig.json`). Nothing else
 * is guessed: an absolute path, or a package file that is not a `tsconfig*.json`, is not followed.
 */
function resolveExtends(spec, fromDir) {
	if (typeof spec !== 'string' || !spec) return { why: 'it is not a string' };
	const json = (p) => (p.endsWith('.json') ? p : `${p}.json`);
	if (spec.startsWith('./') || spec.startsWith('../')) {
		const path = json(join(fromDir, spec));
		return existsSync(path) ? { path } : { why: 'no such file' };
	}
	if (isAbsolute(spec) || spec.startsWith('.')) return { why: 'only a relative path or a package is followed' };
	const [scope, name, ...rest] = spec.split('/');
	const pkg = scope.startsWith('@') ? `${scope}/${name}` : scope;
	const sub = (scope.startsWith('@') ? rest : [name, ...rest]).filter((x) => x !== undefined).join('/');
	for (let dir = fromDir; ; dir = dirname(dir)) {
		const pkgDir = join(dir, 'node_modules', pkg);
		let path;
		if (sub) path = json(join(pkgDir, sub));
		else {
			let field = null;
			try {
				field = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8')).tsconfig ?? null;
			} catch {}
			path = join(pkgDir, typeof field === 'string' ? json(field) : 'tsconfig.json');
		}
		if (existsSync(path)) return /^tsconfig.*\.json$/.test(basename(path)) ? { path } : { why: "a package's target is followed only when it is a tsconfig*.json file" };
		if (dirname(dir) === dir) return { why: `${pkg} is not in any node_modules above it` };
	}
}

/**
 * What `compilerOptions.types` holds for the tsconfig at `file`, read as text (JSON with comments and trailing commas) and
 * followed through `extends`: `{ types, from }` (`types` undefined when none of the chain sets one; `from` the file that does,
 * relative to the host), or `{ unreadable }` with the sentence that says what could not be read. A `types` of a config REPLACES
 * the one it extends, it is not merged; with an `extends` array the last entry that sets one wins.
 */
function readTypes(root, file, seen = []) {
	const rel = relative(root, file) || file;
	const text = (() => {
		try {
			return readFileSync(file, 'utf8');
		} catch {
			return undefined;
		}
	})();
	const json = text === undefined ? undefined : parseJsonc(text);
	if (json === null || typeof json !== 'object' || Array.isArray(json)) return { unreadable: `${rel} cannot be read (it is not JSON or JSONC)` };
	const own = json.compilerOptions?.types;
	if (json.compilerOptions && typeof json.compilerOptions === 'object' && 'types' in json.compilerOptions) {
		return Array.isArray(own) ? { types: own, from: rel } : { unreadable: `${rel}: \`compilerOptions.types\` cannot be read (it is not an array)` };
	}
	if (json.extends === undefined) return { types: undefined };
	const specs = Array.isArray(json.extends) ? json.extends : [json.extends];
	for (const spec of [...specs].reverse()) {
		const at = resolveExtends(spec, dirname(file));
		const cannot = (why) => ({ unreadable: `${rel}: \`extends\` ${JSON.stringify(spec)} cannot be read (${why})` });
		if (at.why) return cannot(at.why);
		if (seen.includes(at.path) || at.path === file) return cannot('it leads back to a config already read: an extends cycle');
		if (seen.length >= EXTENDS_DEPTH) return cannot(`more than ${EXTENDS_DEPTH} extends hops`);
		const r = readTypes(root, at.path, [...seen, file]);
		if (r.unreadable || r.types !== undefined) return r;
	}
	return { types: undefined };
}

/**
 * The fact the installed tests need, "this TypeScript loads node types": the package is present (`pkg`, from nodeTypesFor), and
 * either the config sets no `types` and TypeScript is below 6 (it loads every `@types` package), or its `types` list, own or
 * inherited, names `node` (or `*` on TypeScript 6 and later, where `*` is the old enumeration). TypeScript 6 changed the default
 * of `types` to `[]` (https://www.typescriptlang.org/docs/handbook/release-notes/typescript-6-0.html), so there the package alone
 * is not enough; and a `types` list without `node` unloads it on any TypeScript. Measured with a real tsc 5.9.3 and 6.0.3
 * (test/ts6.test.js holds each case against both).
 *
 * `loaded` is false where the config cannot be read (`unreadable` says what): it is not known, so it is not claimed. `needsNode`
 * is true when the package is there and adding `node` to `types` is what makes it true: the list names no node, and it is not the
 * default that loads it. With the package absent it is false: `"types": ["node"]` with no package behind it is TS2688 (measured),
 * so the edit waits for the package's install (the `node-types` missing-package row), and a fresh plan then names it.
 * No tsconfig.json: nothing to read, and nothing to edit.
 *
 * @returns {{ major: number | null, types: string[] | undefined, from?: string, unreadable?: string, package: string | null, loaded: boolean, needsNode: boolean }}
 */
export function nodeTypesLoad(root, deps, pkg, tsconfig) {
	const major = typescriptMajor(root, deps.typescript);
	const cfg = tsconfig ? readTypes(root, join(root, tsconfig)) : { types: undefined };
	const named = cfg.types?.some((t) => NODE_TYPES_LISTED.includes(t) || (t === '*' && major >= 6)) ?? false;
	const byDefault = cfg.types === undefined && !(major >= 6);
	const known = !cfg.unreadable;
	return { major, ...cfg, package: pkg, loaded: Boolean(pkg) && known && (named || byDefault), needsNode: Boolean(pkg) && Boolean(tsconfig) && known && !named && !byDefault };
}

// ---- formatters and linters the host already has -------------------------------------
// Measured on prettier 3.10.1, oxfmt 0.81.0, oxlint 1.82.0 and 1.96.0, biome 2.5.12 and 2.6.9
// (test/formatters.test.js holds each fact against the real tool).

/** Every file name prettier 3.10.1 reads a configuration from, bar the `prettier` key of package.json and package.yaml. */
const PRETTIER_CONFIGS = [
	'.prettierrc',
	...['json', 'yaml', 'yml', 'json5', 'js', 'cjs', 'mjs', 'ts', 'cts', 'mts', 'toml'].map((e) => `.prettierrc.${e}`),
	...['js', 'cjs', 'mjs', 'ts', 'cts', 'mts'].map((e) => `prettier.config.${e}`),
];
/** The names oxfmt 0.81.0 finds on its own (`-c <path>` reads any, which no detection can see). */
const OXFMT_CONFIGS = ['.oxfmtrc.json', '.oxfmtrc.jsonc', 'oxfmt.config.ts', 'oxfmt.config.mts'];

/** Does package.json carry a `prettier` key, or package.yaml a top-level one? Both are read by prettier 3. */
function prettierKey(root, pkg) {
	if (pkg.prettier !== undefined) return true;
	const yaml = join(root, 'package.yaml');
	return existsSync(yaml) && /^prettier[ \t]*:/m.test(readFileSync(yaml, 'utf8'));
}

/** JSON with comments and trailing commas, which is what `biome.jsonc` is; undefined when it does not parse. */
function parseJsonc(text) {
	const str = String.raw`"(?:[^"\\]|\\.)*"`;
	const bare = text.replace(new RegExp(`(${str})|/\\*[\\s\\S]*?\\*/|//[^\\n]*`, 'g'), (_m, s) => s ?? '');
	try {
		return JSON.parse(bare.replace(new RegExp(`(${str})|,(\\s*[}\\]])`, 'g'), (_m, s, close) => s ?? close));
	} catch {
		return undefined;
	}
}

/**
 * Does the host's biome format? It does unless its config turns the formatter off at the top level
 * (`"formatter": { "enabled": false }`, measured: `biome check --write` then leaves the layout alone and
 * `biome check` stays green after prettier). A config that is missing, unreadable or says anything else
 * counts as formatting: the safe error is one fixer too few, never two that undo each other.
 */
function biomeFormats(root) {
	const name = anyExists(root, ['biome.json', 'biome.jsonc']);
	if (!name) return true;
	return parseJsonc(readFileSync(join(root, name), 'utf8'))?.formatter?.enabled !== false;
}

/**
 * Which formatter owns the host's files. Two that format the same files undo each other: measured, after
 * `biome check --write` both `prettier --check` and `oxfmt --check` exit 1, and the reverse (prettier and
 * oxfmt agree on default options and split on one `.prettierrc` key). The loser must lose its fixer AND its
 * gate row, or the row sits red for good. The order is fixed, never asked:
 *   biome   first: its row is `biome check`, lint and format in one, and it was wired before the others;
 *   oxfmt   next:  `oxfmt --migrate prettier` is how a host arrives at it, so a prettier beside it is the leftover;
 *   prettier last.
 * Biome with its formatter turned off is not a candidate: it lints beside the real formatter.
 * @returns {{ owner: 'biome' | 'oxfmt' | 'prettier' | null, losers: string[] }}
 */
export function formatterPlan(d) {
	const candidates = [];
	if (d.biome && d.biomeFormats !== false) candidates.push('biome');
	if (d.oxfmt) candidates.push('oxfmt');
	if (d.prettier) candidates.push('prettier');
	const [owner = null, ...losers] = candidates;
	return { owner, losers };
}

/** The two formatters repo-gates wires besides biome: the gate's command, the pre-commit fixer's. */
const FORMATTERS = {
	// `--ignore-unknown`: a staged file of a type prettier has no parser for is exit 2 without it.
	prettier: { check: 'prettier --check .', fix: 'prettier --write --ignore-unknown' },
	// `--no-error-on-unmatched-pattern`: oxfmt's spelling of the same, for a commit of only unknown files.
	oxfmt: { check: 'oxfmt --check .', fix: 'oxfmt --write --no-error-on-unmatched-pattern' },
};

/** The anti-slop `slop-check` gate and its pre-commit command run: oxlint, its plugin, a host config that loads it. */
const slopCheckOn = (d) => d.oxlint && d.oxlintPlugins && d.oxlintLoadsPlugin;
/**
 * oxlint as the host's own linter: there, and either not the anti-slop setup, or the anti-slop setup on a host where
 * nothing else lints. `slop-check` runs bare `oxlint`, which exits 0 on every default rule (each is a warning, see
 * oxlintCheck), and it has no merge job: without this row such a host has no linter that can go red, and nothing lints
 * the tree a merge produces. Beside biome or eslint, `slop-check` alone is enough: they are the linter.
 */
const plainOxlint = (d) => d.oxlintTool && (!slopCheckOn(d) || (!d.biome && !d.eslint));
/**
 * Plain oxlint's check, for the gate row and the merge job. `--deny-warnings` because measured on 1.82.0 and 1.96.0
 * every rule oxlint turns on by default is a warning: bare `oxlint` prints a `debugger` statement and exits 0, a
 * gate that can never go red. A host config that sets a rule to "off" is still honoured.
 */
const oxlintCheck = (pm) => `${pm.exec} oxlint --deny-warnings`;

/** What a host without a linter goes without: the parts oxlint brings back once it is a dependency (plainOxlint above). */
export const NEEDS_LINTER = ['the oxlint gate', 'the pre-commit oxlint fixer', 'the pre-merge-commit lint job'];
/** What a host without a formatter goes without: the parts oxfmt brings back once it is a dependency (formatterPlan above). */
export const NEEDS_FORMATTER = ['the format gate', 'the pre-commit oxfmt fixer', 'the pre-merge-commit format job'];

/**
 * The linter and formatter repo-gates recommends to a host that lacks one: oxlint and oxfmt, as `missingPackages` rows.
 * repo-gates installs neither: a row is an offer the owner answers `install`, `skip` or `self`, inferred mode answers
 * `skip`, and after an install the skill takes a fresh plan, where detect() finds the package and wires its gate, fixer
 * and merge job the way it wires a host's own.
 *
 * `fix` is the whole-tree pass the skill runs, in its own commit, right after the package's commit (owner ruling
 * 2026-12-06): a tree that was never linted or formatted turns the new gate red at the install commit without it.
 *
 * With oxlint offered, the anti-slop plugin's package is offered too, as a row with no `command` and `after: 'oxlint'`:
 * `@oxlint/plugins` must be the SAME exact version as oxlint, which is not known before oxlint is installed. The fresh
 * plan after the oxlint install holds the real row (lib/oxlint.js), with the exact version in its command.
 * @param {ReturnType<typeof detect>} d
 */
export function lintFormatRows(d) {
	const rows = [];
	// A biome with its formatter turned off still lints, so any biome is a linter here.
	if (!d.biome && !d.eslint && !d.oxlintTool) {
		rows.push({ part: 'lint', packages: ['oxlint'], command: addCommand(d.pm, ['oxlint']), leaves: NEEDS_LINTER, fix: `${d.pm.exec} oxlint --fix` });
		rows.push({ part: 'slop-gate', packages: ['@oxlint/plugins'], command: null, after: 'oxlint', leaves: ['the slop-check gate', 'the pre-commit slop command'] });
	}
	// Nothing formats, and no eslint: an eslint host may format through a plugin (eslint-plugin-prettier, stylistic
	// rules) that detection cannot see, and a second formatter beside it would undo its layout. Not coupled to the
	// linter row: the owner answers each one.
	if (formatterPlan(d).owner === null && !d.eslint) {
		rows.push({ part: 'format', packages: ['oxfmt'], command: addCommand(d.pm, ['oxfmt']), leaves: NEEDS_FORMATTER, fix: `${d.pm.exec} oxfmt --write .` });
	}
	return rows;
}

/** Does the host keep agent instructions in `CLAUDE.md`? The one test of it: `detect()` and the installer's choice of doc both call it. */
export function hasClaudeMd(root) {
	return existsSync(join(root, 'CLAUDE.md'));
}

export function detect(root) {
	const pkgPath = join(root, 'package.json');
	if (!existsSync(pkgPath)) {
		throw new Error(`no package.json in ${root} — repo-gates is JS/TS only`);
	}
	const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
	const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
	const scripts = pkg.scripts ?? {};

	const pm = PMS.find((p) => anyExists(root, p.locks)) ?? PMS[PMS.length - 1];
	const playwrightWhy = anyExists(root, ['playwright.config.ts', 'playwright.config.js', 'playwright.config.mjs']) ?? (deps['@playwright/test'] ? '@playwright/test dependency' : null);
	const vitestWhy = anyExists(root, ['vitest.config.ts', 'vitest.config.js', 'vitest.config.mjs']) ?? (deps.vitest ? 'vitest dependency' : null);
	const nodeTypes = nodeTypesFor(root, deps);
	const tsconfig = anyExists(root, ['tsconfig.json']);

	return {
		pkg,
		pkgPath,
		scripts,
		deps,
		pm,
		// The lockfile that chose `pm`, or undefined when npm is only the fallback.
		lock: anyExists(root, pm.locks),
		nodeVersionFile: anyExists(root, ['.nvmrc', '.node-version']),
		biome: Boolean(anyExists(root, ['biome.json', 'biome.jsonc']) || deps['@biomejs/biome']),
		// False only for a biome that has its formatter turned off: see formatterPlan.
		biomeFormats: biomeFormats(root),
		prettier: Boolean(anyExists(root, PRETTIER_CONFIGS) || deps.prettier || prettierKey(root, pkg)),
		oxfmt: Boolean(anyExists(root, OXFMT_CONFIGS) || deps.oxfmt),
		eslint: Boolean(anyExists(root, ['eslint.config.js', 'eslint.config.mjs', 'eslint.config.cjs', 'eslint.config.ts', '.eslintrc', '.eslintrc.js', '.eslintrc.cjs', '.eslintrc.json']) || deps.eslint),
		playwright: Boolean(playwrightWhy),
		// What found it, for the inferred plan's evidence: the config file, else the dependency.
		playwrightWhy,
		vitest: Boolean(vitestWhy),
		vitestWhy,
		// Agent instructions in the host: what turns the ai layer on in the inferred plan.
		claudeMd: hasClaudeMd(root),
		claudeDir: existsSync(join(root, '.claude')),
		typescript: Boolean(anyExists(root, ['tsconfig.json']) || deps.typescript),
		// A repo can have a tsconfig.json without `typescript` itself being a
		// dependency (a type-checker invoked globally, or not invoked at all).
		// `typescript` above answers "does this repo use TypeScript"; this
		// answers "is the package importable".
		typescriptDep: Boolean(deps.typescript),
		nodeTypes,
		// Does this TypeScript load them? The package alone is not the answer on TypeScript 6 (see nodeTypesLoad).
		nodeTypesLoad: nodeTypesLoad(root, deps, nodeTypes, tsconfig),
		// typescriptDep AND the package exposes the JS compiler API (see tsApiFor).
		tsApi: tsApiFor(root, deps.typescript),
		// The parser mirrors, test-clones and type-laundering import, at the version they are measured against.
		driftParser: driftParserFor(root, deps['oxc-parser']),
		// Those of PARSER_GATES whose script an earlier install left on disk. Their rows stay without the parser,
		// so a re-run never strands a kept scripts/check-*.mjs that the ci-skips gate refuses for having no row.
		parserGatesKept: PARSER_GATES.filter((g) => existsSync(join(root, 'scripts', `check-${g}.mjs`))),
		// Those of them from a payload before the parser: they import `typescript`, so they still run where it has a JS compiler API.
		parserGatesOnTypescript: PARSER_GATES.filter((g) => {
			const f = join(root, 'scripts', `check-${g}.mjs`);
			return existsSync(f) && /^import ts from 'typescript';$/m.test(readFileSync(f, 'utf8'));
		}),
		// The Node that runs the installer. The parser gates' Node is parserNode: the host's pin, else this one.
		node: process.versions.node,
		parserNode: parserNodeFor(root, pkg),
		// `tsc --noEmit` with no tsconfig.json prints help and exits 1.
		tsconfig,
		// The anti-slop plugin needs BOTH: `oxlint` to run it and `@oxlint/plugins`
		// for its imports. Dependencies, not config files, because the question is
		// "can the gate run here"; repo-gates installs neither.
		oxlint: Boolean(deps.oxlint),
		// oxlint is this host's linter: the dependency, or the `.oxlintrc.json` it reads. `oxlint` above stays the
		// dependency alone, because the plugin install needs that dependency's version.
		oxlintTool: Boolean(deps.oxlint || existsSync(join(root, '.oxlintrc.json'))),
		oxlintPlugins: Boolean(deps['@oxlint/plugins']),
		// False only when the host has its own oxlint config and that config does
		// not name the plugin: then `slop-check` would run without it.
		oxlintLoadsPlugin: oxlintLoadsPlugin(root),
		effect: Boolean(deps.effect),
		lefthook: Boolean(deps.lefthook || anyExists(root, ['lefthook.yml', 'lefthook.yaml'])),
		commitBaseline: hasCommitBaseline(root),
		bd: onPath('bd'),
		beads: existsSync(join(root, '.beads')),
	};
}

/**
 * Hook receipts are installed only where a receipt will really be written:
 * lefthook is a DEPENDENCY (so the installer runs `lefthook install` and the
 * `commit-msg` job fires from the install commit on), lefthook.yml is ours to
 * write, and no existing `commit-msg` block is in the way (an existing block is
 * never rewritten, so the job could not be wired). Anywhere else the gate would
 * red every commit for hooks the host never had.
 */
export function receiptsFor(d, opts = {}) {
	return receiptsOff(d, opts) === null;
}

/**
 * Why hook receipts are NOT installed, or null when they are: 'no-lefthook-flag' (--no-lefthook), 'lefthook-not-dependency',
 * or 'commit-msg-block' (a lefthook.yml with its own commit-msg block and no receipt job). The one decision receiptsFor
 * answers yes or no to, so the note that says why and `--plan-json` read the same value.
 */
export function receiptsOff(d, opts = {}) {
	if (opts.lefthook === false) return 'no-lefthook-flag';
	if (!d.deps.lefthook) return 'lefthook-not-dependency';
	const yml = join(dirname(d.pkgPath), 'lefthook.yml');
	const existing = existsSync(yml) ? readFileSync(yml, 'utf8') : '';
	return !/^commit-msg:/m.test(existing) || existing.includes('scripts/hook-receipt.sh') ? null : 'commit-msg-block';
}

/** The npm default that means "there is no test script". A gate running this
 *  would fail every push for the wrong reason. */
const NO_TEST = /no test specified/;

/**
 * The drift guard's command: the `drift-referents` gate row, and the line the
 * installer's notes quote. One copy, so the row and the notes cannot disagree.
 *
 * --config: the guard runs through its own run configuration, so it runs whatever
 * include the host's vitest config sets (a plain `vitest run <file>` finds no test
 * file on a host whose include leaves out tests/).
 *
 * WHY IT IS A GATE ROW AND NOT A PRE-COMMIT JOB. It used to be both. The job is
 * whole-repo, so its cost grows with the tree and every commit pays it: in the
 * repository these gates came from it grew to tens of seconds per commit while a
 * gate row already ran it. A check that only a hook enforces is not enforced
 * either: `--no-verify` and a clone without lefthook skip it. So the row is the
 * one place. A dead name now goes red at the next gate run, not at the next
 * commit; run the command by hand to see it sooner.
 *
 * @param {{exec: string}} pm
 */
export function driftGuardCmd(pm) {
	return `${pm.exec} vitest run --config tests/drift-referents.vitest.config.ts`;
}

export function gatesFor(d, opts = {}) {
	const { pm, scripts } = d;
	const gates = [];
	if (pm.dedupe) gates.push({ name: 'dedupe-check', cmd: pm.dedupe });
	if (d.biome) gates.push({ name: 'biome-check', cmd: `${pm.exec} biome check` });
	// Prettier or oxfmt, whichever formatterPlan chose: one formatting row, never two.
	const { owner } = formatterPlan(d);
	if (owner && owner !== 'biome') gates.push({ name: `${owner}-check`, cmd: `${pm.exec} ${FORMATTERS[owner].check}` });
	// oxlint with the vendored anti-slop plugin, the type-honesty linter: a
	// chained assertion laundering a value past the compiler, `unknown` leaking
	// past a boundary. Whole-repo and under a second, so it sits with the linters.
	if (slopCheckOn(d)) gates.push({ name: 'slop-check', cmd: `${pm.exec} oxlint` });
	// oxlint as the host's own linter (plainOxlint: no anti-slop setup, or one with no biome or eslint beside it), judged as eslint is.
	if (plainOxlint(d)) gates.push({ name: 'oxlint-check', cmd: oxlintCheck(pm) });
	if (d.eslint) gates.push({ name: 'lint-check', cmd: `${pm.exec} eslint .` });
	// Milliseconds: it reads scripts/gates.sh and package.json. Always present, so
	// the CI skip list and the gate set cannot drift apart unseen.
	gates.push({ name: 'ci-skips', cmd: 'node scripts/check-ci-skips.mjs' });
	// The lanes-e2e layer's Playwright parts: `--with-lanes` (or the layer already on disk) AND Playwright detected.
	// Detection alone installs none of them.
	const e2e = d.playwright && Boolean(opts.lanes);
	// ~1s and no browser, so it sits with the cheap gates rather than with the suite.
	if (e2e) gates.push({ name: 'e2e-discovery', cmd: 'bash scripts/e2e-integrity.sh' });
	// Milliseconds: a stamp read and two git diffs. It checks the CLAIM that a
	// browser ran against this tree, never runs one.
	if (e2e) {
		gates.push({
			name: 'e2e-freshness',
			cmd: 'node scripts/check-e2e-freshness.mjs',
			ciSkip:
				"reads a stamp in the WORKTREE's git dir, and a CI runner is a fresh clone that has never run a browser: the gate would fail closed on every run with a browser-reachable change, for a true reason that means nothing there. Same argument as --ci skipping the stamp WRITE. The e2e claim is checked where the e2e run can happen: a developer's machine, before a push.",
		});
	}
	// Red arms: git ls-files and JSON only, no browser. With no oracle record and an
	// empty allowlist (the shipped state) it ends with SKIP and measures nothing.
	if (e2e) gates.push({ name: 'red-arms', cmd: 'node scripts/check-red-arms.mjs' });
	// One `git log`, ~0.05s. Refuses a commit made with its hooks switched off.
	if (receiptsFor(d, opts)) gates.push({ name: 'hook-receipts', cmd: 'node scripts/check-hook-receipts.mjs' });
	// The board layer (`--with-board`, or on disk already; the prerequisite is checked by the caller).
	// board-sync is the only gate that reads bd (one `bd
	// export`, about a second) and vouches for the snapshot parked-items then
	// judges, so it sits directly before it. CI has no bd: board-sync carries
	// its skip reason.
	if (opts.board) {
		gates.push({ name: 'board-sync', cmd: 'node scripts/board-sync.mjs', ciSkip: BOARD_SYNC_CI_SKIP });
		gates.push({ name: 'parked-items', cmd: 'node scripts/check-parked-items.mjs' });
		// Tree reads over the git index, no bd: review-undone judges the undone items
		// of docs/reviews/ and docs/lanes/ (also the pre-merge-commit job below),
		// lane-pending the unfilled-claim markers of docs/lanes/. With no report
		// either ends in SKIP. Both run in CI (the workflow fetches full history).
		gates.push({ name: 'review-undone', cmd: 'node scripts/check-review-undone.mjs' });
		gates.push({ name: 'lane-pending', cmd: 'node scripts/check-lane-pending.mjs' });
	}
	// `--with-docledger`: a lane that changes code records its docledger step in a tracked
	// lane report (also the pre-merge-commit job below). git reads only, no model, so it
	// runs in CI too: the line is in the tree, not in a git dir CI never sees.
	if (opts.docledger) gates.push({ name: 'docledger-step', cmd: 'node scripts/check-docledger-step.mjs' });
	// The four ratchet/mirror gates and the guard's own row, `--with-drift` only (folded into the same
	// flag as tests/drift-referents.test.ts: all five are one family — a
	// description or a copy that nothing mechanically links back to its twin.
	// `breakpoints` is CSS/JS-text-only and needs no parser (see
	// scripts/lib/repo-root.mjs); the other three import `oxc-parser` via
	// scripts/lib/ts-decls.mjs, so they are gated on that package being there
	// at the version they are measured against (see driftParserFor).
	if (opts.drift) {
		gates.push({ name: 'breakpoints', cmd: 'node scripts/check-breakpoints.mjs' });
		for (const g of PARSER_GATES) {
			if (d.driftParser.on || d.parserGatesKept.includes(g)) gates.push({ name: g, cmd: `node scripts/check-${g}.mjs` });
		}
		// The drift guard itself, as a row of its own. The host's `test` gate reaches it
		// only when that gate's vitest include covers tests/, so without this row a host
		// whose include does not (a Vite app that narrows it to src/, say) would have no
		// gate that runs it. It is the ONE place the guard runs: it is not a pre-commit
		// job (see driftGuardCmd).
		if (d.vitest) gates.push({ name: 'drift-referents', cmd: driftGuardCmd(pm) });
	}
	// Guards the commit recorded in every ratchet baseline, so it is in the set
	// exactly when such a baseline is: this install ships them (`--with-drift`,
	// or Playwright's scripts/e2e-baseline.json), or an earlier one did; the board
	// layer ships one (scripts/board-baseline.json).
	if (opts.drift || e2e || d.commitBaseline || opts.board) {
		gates.push({ name: 'baseline-commits', cmd: 'node scripts/check-baseline-commits.mjs' });
	}
	// A ban needs somewhere to send the reader, so it is in the set exactly when
	// a temp-dir helper is installed: vitest or Playwright detected.
	if (tempDirHelpers(d).length) gates.push({ name: 'temp-dirs', cmd: 'node scripts/check-temp-dirs.mjs' });
	const typecheck = scripts.typecheck ? `${pm.run} typecheck` : scripts['check:types'] ? `${pm.run} check:types` : scripts.check ? `${pm.run} check` : d.tsconfig ? `${pm.exec} tsc --noEmit` : null;
	if (typecheck) gates.push({ name: 'type-check', cmd: typecheck });
	// The host's unit-test gate is the slow row, so it is the one the installer
	// marks to run in the background (bgGateLine). Nothing else is marked.
	if (scripts.test && !NO_TEST.test(scripts.test)) gates.push({ name: 'test', cmd: `${pm.run} test`, bg: true });
	if (scripts.build) gates.push({ name: 'build', cmd: `${pm.run} build` });
	return gates;
}

/** The bash array literal injected into gates.sh at @@GATES@@. */
export function gatesArray(gates) {
	const names = gates.map((g) => g.name).join(' ');
	const cmds = gates.map((g) => `\t"${g.cmd}"`).join('\n');
	return `NAMES=(${names})\nCMDS=(\n${cmds}\n)`;
}

/**
 * A re-run on a host whose scripts/gates.sh exists: add each plan gate that its
 * NAMES array lacks, in plan order, and never remove or change a row. The host's
 * own rows (hand-added, or a gate the plan no longer derives) stay where they are.
 *
 * A plan gate whose exact command is already a row under another name counts as present.
 * A missing gate goes after the nearest EARLIER plan gate the file has, or before
 * the first plan gate it has, or at the end. A gate with a CI skip reason or the
 * background mark is not added: each one needs a second array edited too, so it is
 * returned in `held` for a note. A file this cannot read unambiguously (no one-line
 * NAMES, no CMDS block, or counts that differ) is returned unchanged with `refused`.
 *
 * `runs` is the commands the file runs once the rows are added, unquoted and
 * trimmed, whatever the indentation: the one answer to "does gates.sh run this",
 * for the dedupe here and for any note that asks. Empty on every refusal: the
 * runner stops before any row on a file this cannot read, so it runs nothing.
 *
 * @param {string} text the installed gates.sh
 * @param {{name: string, cmd: string, ciSkip?: string, bg?: boolean}[]} gates the plan's rows
 * @returns {{text: string, added: string[], held: string[], runs: string[], refused?: string}}
 */
export function addGateRows(text, gates) {
	const namesLine = text.match(/^NAMES=\(([^)\n]*)\)[ \t]*$/m);
	const cmdsBlock = text.match(/^CMDS=\(\n([\s\S]*?)\n\)[ \t]*$/m);
	if (!namesLine || !cmdsBlock) {
		return { text, added: [], held: [], runs: [], refused: 'it has no one-line NAMES=(…) array followed by a CMDS=( … ) block' };
	}
	const names = namesLine[1].trim().split(/\s+/).filter(Boolean);
	const cmds = cmdsBlock[1].split('\n').filter((l) => l.trim() !== '' && !/^\s*#/.test(l));
	const runs = () => cmds.map((c) => c.trim().replace(/^"(.*)"$/, '$1'));
	if (names.length !== cmds.length) {
		// A refused file runs nothing: the runner itself stops on mismatched counts.
		return { text, added: [], held: [], runs: [], refused: `NAMES has ${names.length} entries and CMDS has ${cmds.length}` };
	}
	// A row whose exact command the file already runs under another name is not missing:
	// an owner who added it by hand, from an earlier note, would otherwise run it twice.
	const present = runs();
	const missing = gates.filter((g) => !names.includes(g.name) && !present.includes(g.cmd));
	const held = missing.filter((g) => g.ciSkip || g.bg).map((g) => g.name);
	const added = [];
	for (const g of missing.filter((m) => !m.ciSkip && !m.bg)) {
		const at = gates.findIndex((x) => x.name === g.name);
		const before = gates
			.slice(0, at)
			.reverse()
			.find((x) => names.includes(x.name));
		const after = gates.slice(at + 1).find((x) => names.includes(x.name));
		const i = before ? names.indexOf(before.name) + 1 : after ? names.indexOf(after.name) : names.length;
		names.splice(i, 0, g.name);
		cmds.splice(i, 0, `\t"${g.cmd}"`);
		added.push(g.name);
	}
	if (added.length === 0) return { text, added, held, runs: runs() };
	const next = text.replace(namesLine[0], `NAMES=(${names.join(' ')})`).replace(cmdsBlock[0], `CMDS=(\n${cmds.join('\n')}\n)`);
	return { text: next, added, held, runs: runs() };
}

/**
 * A re-run on a host whose lefthook.yml already has a hook block: the jobs that
 * repo-gates' own block for that hook has and the host's block lacks, each with
 * the exact YAML to paste under the host block's `commands:`. Reads jobs at four
 * spaces under a top-level key, which is how lefthookBlocks writes them.
 *
 * @param {string} existing the host's lefthook.yml
 * @param {Record<string, string>} blocks lefthookBlocks' output
 * @returns {{hook: string, name: string, yaml: string}[]}
 */
export function missingLefthookJobs(existing, blocks) {
	const section = (text, key) => {
		const m = text.match(new RegExp(`^${key}:[^\\n]*\\n((?:[ \\t#].*\\n?|\\n)*)`, 'm'));
		return m ? m[1] : null;
	};
	const jobs = (body) => {
		const out = [];
		const lines = body.split('\n');
		for (let i = 0; i < lines.length; i++) {
			const head = lines[i].match(/^ {4}([A-Za-z0-9_.-]+):\s*$/);
			if (!head) continue;
			let j = i + 1;
			while (j < lines.length && /^ {6,}\S/.test(lines[j])) j++;
			out.push({ name: head[1], yaml: lines.slice(i, j).join('\n') });
		}
		return out;
	};
	const missing = [];
	for (const [hook, block] of Object.entries(blocks)) {
		const host = section(existing, hook);
		if (host === null) continue;
		const have = new Set(jobs(host).map((j) => j.name));
		for (const j of jobs(section(`${block}\n`, hook) ?? '')) {
			if (!have.has(j.name)) missing.push({ hook, ...j });
		}
	}
	return missing;
}

/**
 * The line injected into gates.sh at @@BG_GATE@@: the name of the one gate that
 * may run in the background, or an empty BG_ROW when no row is marked. At most
 * one row is marked; the plan cannot tell two slow rows apart, so more than one
 * is a programming error here rather than a guess.
 */
export function bgGateLine(gates) {
	const marked = gates.filter((g) => g.bg);
	if (marked.length > 1) throw new Error(`at most one gate may run in the background, not ${marked.length}`);
	if (marked.length === 0) return 'BG_ROW=""';
	if (!/^[a-z0-9-]+$/.test(marked[0].name)) throw new Error(`background gate name ${marked[0].name} must be a plain word`);
	return `BG_ROW=${marked[0].name}`;
}

/**
 * The CI skip pair injected into gates.sh at @@CI_SKIPS@@: every gate row that
 * carries a `ciSkip` reason, in NAMES order. CI_SKIP_NAMES stays on ONE line,
 * because scripts/check-ci-skips.mjs reads it with a one-line parser.
 */
export function ciSkipArrays(gates) {
	const skips = gates.filter((g) => g.ciSkip);
	if (skips.length === 0) return 'CI_SKIP_NAMES=()\nCI_SKIP_WHY=()';
	for (const g of skips) {
		if (/["$`\\\n]/.test(g.ciSkip)) throw new Error(`ciSkip reason for ${g.name} must not need shell quoting`);
	}
	return `CI_SKIP_NAMES=(${skips.map((g) => g.name).join(' ')})\nCI_SKIP_WHY=(\n${skips.map((g) => `\t"${g.ciSkip}"`).join('\n')}\n)`;
}

/**
 * The CI workflow's install command and its package-manager setup steps
 * (YAML, six-space indent, to sit under `steps:` at @@CI_SETUP@@).
 *
 * The install is the lockfile-enforcing form when a lockfile was detected: a
 * CI install that may rewrite the lockfile tests a tree nobody committed. With
 * no lockfile (npm as the fallback) the frozen form would fail on every run,
 * so it is the plain install.
 */
export function ciSteps(d) {
	const { pm } = d;
	const install = d.lock ? pm.frozen : pm.install;
	if (pm.name === 'bun') return { install, setup: '      - uses: oven-sh/setup-bun@v2' };
	const node = d.nodeVersionFile ? `node-version-file: ${d.nodeVersionFile}` : "node-version: 'lts/*'";
	const setup = [`      - uses: actions/setup-node@v4\n        with:\n          ${node}`];
	// pnpm and modern yarn are not on the runner image; corepack provides the
	// version package.json's `packageManager` names, or its own default.
	if (pm.name !== 'npm') setup.push('      - run: corepack enable');
	return { install, setup: setup.join('\n') };
}

export function lefthookBlocks(d, opts) {
	const { pm } = d;
	const blocks = {};
	const fixers = [];
	if (d.biome) {
		fixers.push(`    biome:\n      run: ${pm.exec} biome check --write --no-errors-on-unmatched --files-ignore-unknown=true {staged_files}\n      stage_fixed: true`);
	}
	if (d.eslint) {
		fixers.push(`    eslint:\n      glob: '*.{ts,tsx,js,jsx,mjs,cjs}'\n      run: ${pm.exec} eslint --fix --no-warn-ignored {staged_files}\n      stage_fixed: true`);
	}
	if (slopCheckOn(d)) {
		// Same predicate as the `slop-check` gate row. Check-only: no rule of the
		// anti-slop plugin has a fixer, so there is nothing to stage_fixed. Whole-repo,
		// not {staged_files}, BY DESIGN: these rules look across files, so a change in
		// one file can leave a stale double in another that is not staged.
		fixers.push(`    slop:\n      run: ${pm.exec} oxlint`);
	}
	if (plainOxlint(d)) {
		// `--fix` writes the safe fixes only (suggestions need --fix-suggestions; measured: `no-var` and
		// `prefer-const` are rewritten, `eqeqeq` is left alone, a second run changes nothing). No glob and
		// `--no-error-on-unmatched-pattern` instead: with only a file oxlint does not lint staged it
		// would exit 1 on "No files found", and a glob would skip the .vue and .svelte files it does lint.
		fixers.push(`    oxlint:\n      run: ${pm.exec} oxlint --fix --no-error-on-unmatched-pattern {staged_files}\n      stage_fixed: true`);
	}
	// The formatter goes AFTER the lint fixers: a formatter that ran first would have its layout
	// overwritten by whatever a fixer rewrites after it.
	const { owner } = formatterPlan(d);
	if (owner && owner !== 'biome') {
		fixers.push(`    ${owner}:\n      run: ${pm.exec} ${FORMATTERS[owner].fix} {staged_files}\n      stage_fixed: true`);
	}
	// No drift-referents job here: the guard is the `drift-referents` gate row (see driftGuardCmd).
	if (fixers.length) {
		blocks['pre-commit'] =
			`pre-commit:\n  # NOT parallel: two passes that both rewrite the same staged files with\n  # --write/--fix + stage_fixed will, run concurrently, have whichever writes\n  # last silently discard the other's fixes. Sequential = deterministic.\n  parallel: false\n  commands:\n${fixers.join('\n')}`;
	}

	const mergeCheck = d.biome ? `${pm.exec} biome check --no-errors-on-unmatched --files-ignore-unknown=true .` : d.eslint ? `${pm.exec} eslint .` : plainOxlint(d) ? oxlintCheck(pm) : null;
	const mergeJobs = [];
	if (mergeCheck) mergeJobs.push(`    lint:\n      run: ${mergeCheck}`);
	// Plain oxlint beside biome or eslint is a second linter the `lint` job did not take: its own job.
	if (plainOxlint(d) && mergeCheck !== oxlintCheck(pm)) mergeJobs.push(`    oxlint:\n      run: ${oxlintCheck(pm)}`);
	// Biome's check above already judges the format; prettier and oxfmt have only this.
	if (owner && owner !== 'biome') mergeJobs.push(`    format:\n      run: ${pm.exec} ${FORMATTERS[owner].check}`);
	if (opts.board) {
		mergeJobs.push(
			"    # A merge must not land a review or lane report that still names an undone\n    # item nobody has disposed of. HERE as well as in the gate set, because\n    # pre-commit does not fire for a CLEAN merge, and a merge is the moment the\n    # branch's claims become the main branch's. During the merge a `-> fixed: <sha>`\n    # on the incoming branch counts as reachable. A CONFLICTED merge is finished\n    # by `git commit`, which runs pre-commit instead; the gate row covers that.\n    review-undone:\n      run: node scripts/check-review-undone.mjs",
		);
	}
	if (opts.docledger) {
		mergeJobs.push(
			"    # A lane must not merge without its docledger step recorded for the code it\n    # brings. HERE as well as in the gate set, because a merge is the last moment\n    # before the lane's text becomes the main branch's, and pre-commit does not\n    # fire for a clean merge. It judges each incoming head, not HEAD.\n    docledger-step:\n      run: node scripts/check-docledger-step.mjs",
		);
	}
	if (mergeJobs.length) {
		blocks['pre-merge-commit'] =
			`pre-merge-commit:\n  # git runs \`pre-merge-commit\` for a merge commit made by \`git merge\` itself,\n  # and not \`pre-commit\` (a merge that CONFLICTS is finished by \`git commit\`,\n  # which runs \`pre-commit\` instead). Without this block a clean\n  # three-way merge is checked by NOTHING: two branches can each add one\n  # far-apart entry that is individually clean, git auto-merges them with no\n  # conflict, and the duplicate lands unchecked.\n  #\n  # No --write/--fix here: a merge in progress should fail loud and leave the\n  # merge UNCOMMITTED for a human to fix, not get silently rewritten mid-merge.\n  #\n  # Note what still does NOT go through here: a FAST-FORWARD merge invokes no\n  # hook at all (safe by construction — it only lands a commit that passed its\n  # own commit-time hooks), and the host's server-side "Merge pull request"\n  # button runs no local git process whatsoever. Merge locally.\n  commands:\n${mergeJobs.join('\n')}`;
	}

	if (receiptsFor(d, opts)) {
		blocks['commit-msg'] =
			`commit-msg:\n  # The stage exists for one command. Git runs \`pre-commit\` (or, for a merge,\n  # \`pre-merge-commit\`), then \`prepare-commit-msg\`, then \`commit-msg\`, and\n  # aborts the commit if an earlier hook exits non-zero — so a commit carrying\n  # the trailer this writes is a commit whose commit-stage hooks ran and passed.\n  # Every hook stage can be switched off from the command line; without the\n  # trailer nothing can afterwards tell such a commit from any other. With it,\n  # the \`hook-receipts\` gate refuses a branch carrying one.\n  #\n  # NOT A BLOCKING CHECK. This job rewrites the message and exits 0. Refusing\n  # is the gate's job, later, where a red does not cost someone their staged\n  # work. Cost: one \`sh\` and one \`git interpret-trailers\` per commit.\n  commands:\n    receipt:\n      run: scripts/hook-receipt.sh {1}`;
	}

	blocks['pre-push'] =
		`pre-push:\n  commands:\n    # ONE command, milliseconds, no network. The gate set itself is\n    # \`scripts/gates.sh\` (run it as \`${pm.run} gates\`); this only confirms it\n    # passed on exactly this commit.\n    #\n    # WHY NOT THE GATES THEMSELVES: git resolves the remote refs BEFORE invoking\n    # the hook, so a long hook leaves that connection idle and the push is killed\n    # by SIGPIPE (exit 141) having transferred NOTHING — every command green, git\n    # printing no message, because a signalled process has none.\n    #\n    # Escape hatch is git's own \`--no-verify\`. No custom env var: one obvious,\n    # greppable bypass beats two.\n    gates-stamp:\n      run: scripts/check-gates.sh`;

	return blocks;
}
