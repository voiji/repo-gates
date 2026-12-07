#!/usr/bin/env bash
# Is every Playwright spec on disk still DISCOVERED by Playwright?
# Installed by `repo-gates`. ~1s per config, no browser — meant for the INNER loop.
#
# WHY THIS EXISTS. In the repo this came from, a vitest file placed in
# `tests/e2e/` was loaded by Playwright (its default testMatch takes any
# `.test.ts` under testDir), threw on vitest's `describe`, and killed discovery
# for the WHOLE suite — `playwright test --list` reported "0 tests in 0 files".
# Every targeted run kept passing, because naming a spec explicitly still works.
# The gate was dead and nothing said so.
#
# That is the failure mode that makes deferring a full sweep dangerous: a suite
# can stop existing without a single red tick. So this compares the SET of spec
# files on disk against the SET Playwright actually lists — not merely "is the
# total above zero", which would still pass if one spec quietly dropped out.
#
# Config: E2E_CONFIG (default: the playwright.config.* Playwright itself finds;
# with none at the repo root the gate has nothing to check and passes), E2E_PORT
# (default 3999 — a port nothing serves, so listing never starts a server),
# E2E_SPEC_GLOB (no default; see below).
#
# WHICH FILES ARE THE SPECS is Playwright's own answer, never a reading of the
# config as text. A JavaScript config can build its projects in unboundedly many
# ways (a spread base, a wrapper call, `export default shared`), and three rounds
# of a text reader each met a new shape it read wrong. So the gate runs
# `playwright test --list --reporter=json` and takes, from the report, each
# project's resolved `testDir`, `testMatch` and `testIgnore`. It then walks each
# testDir on disk as Playwright's own discovery walks it, keeps the files
# Playwright's own matcher accepts, and compares that set with the files the
# same report lists. The JSON fields it relies on, as Playwright 1.63.0 writes
# them (checked against that version's reporter source and output):
#   config.version              "1.63.0"
#   config.configFile           absolute path of the loaded config (absent: none)
#   config.rootDir              absolute; every suites[].file is relative to it
#   config.projects[].testDir   absolute, resolved by Playwright
#   config.projects[].testMatch and .testIgnore
#                               arrays of strings: a glob as written, a regex as
#                               its toString(), such as "/\\.pw\\.ts$/i"
#   suites[].file               one top-level suite per listed file
#   errors[]                    load errors ({message, location?}); zero tests
#                               is the error "No tests found"
# A report that lacks one of them, or a matcher that cannot be loaded from the
# host's Playwright, is BROKEN with the Playwright version it saw. The gate
# never falls back to a guessed set.
#
# HOW PLAYWRIGHT 1.63.0 WALKS A testDir (playwright/lib/runner, collectFiles),
# and so how this gate walks it:
#   - It reads each directory with its entry types, so a SYMLINK inside the
#     testDir, to a file or to a directory, is neither a file nor a directory
#     and is skipped. A testDir that is itself a symlink is followed. Measured
#     on 1.63.0: both hold, and listed paths stay under the unresolved testDir.
#   - It skips every directory named node_modules.
#   - It loads only .js .ts .mjs .mts .cjs .cts .jsx .tsx .mjsx .mtsx .cjsx
#     .ctsx files: a README or a snapshot .png that a pattern names is never
#     listed, so it is never expected.
#   - A file is a test when no testIgnore pattern matches it and a testMatch
#     pattern does. A regex is tested against the absolute path with its
#     lastIndex reset; a glob gets a `**/` prefix and goes through minimatch
#     with { nocase: true, dot: true }. This gate loads that same minimatch from
#     the host's playwright-core and refuses one of another version.
#   - .gitignore files count only when the project's respectGitIgnore is on,
#     and only those at or below the testDir. Its default is on exactly when
#     the config sets no testDir. The report does not carry respectGitIgnore,
#     so the gate takes it as on for a project whose testDir is the config's
#     own directory. A config that sets respectGitIgnore explicitly can break
#     that: when Playwright then lists a file the gate's walk does not produce,
#     the gate says so and is BROKEN rather than guessing again.
# A project runs a file; the expected set is the union over all projects.
#
# E2E_SPEC_GLOB, when set, NAMES THE SET BY HAND and wins: a bash glob of
# repo-relative paths, without ** (bash 3.2 has no globstar). The report is
# still read, for the listing and for testIgnore. This gate runs as the
# e2e-discovery row of CMDS in scripts/gates.sh through sh -c and reads no
# settings file, so the variable goes in that row:
#     "E2E_SPEC_GLOB='<dir>/*.spec.ts' bash scripts/e2e-integrity.sh"
#
# FILES ARE COMPARED BY PATH, never by name: two specs called foo.spec.ts in two
# directories are two specs, and listing one must not cover the other.
#
# testIgnore'd specs are legitimately absent from discovery, and Playwright
# itself says which: a file is skipped when it is not run by any project and
# some project whose testDir holds it ignores it. In E2E_SPEC_GLOB mode a file
# that no project runs and none ignores stays expected, so it reds as missing.
#
# THE SAME LESSON ONE LEVEL IN, which this check does not cover and cannot. A
# FILTERED run (`--grep`) whose pattern matches nothing prints "No tests found",
# and a reader scanning for "N passed" / "N failed" sees neither — silence reads
# as green. In the origin repo four planted-defect falsification runs used a
# `--grep` with '>' between titles; Playwright joins titles with U+203A, so every
# one matched zero tests and would have been recorded as done while proving
# nothing. The rule, for any filtered invocation: require the run to have
# REPORTED a count before reading anything into its output. A zero-test run is
# a broken harness, never a result.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

TMP="$(mktemp -d "${TMPDIR:-/tmp}/e2e-integrity.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT
TAB="$(printf '\t')"

# The report's reader. Mode `expect <report> <config|glob>` (glob mode reads the
# E2E_SPEC_GLOB files on stdin) prints, one per line and tab-separated:
#   C <the loaded config, repo-relative; empty when there is none>
#   V <Playwright's version>
#   R <a spec the listing must name>      I <a spec testIgnore'd out of it>
#   S <a listed file>                     M <an R the listing does not name>
#   X <a listed file the gate's walk does not produce (glob mode: one it ignores)>
#   E <a load error, one line>
#   A <a spec dropped only by .gitignore where the report cannot say it applies>
# Mode `listed <report>` prints only the S and E lines. When the report or the
# matcher cannot be read it prints the reason on stderr and exits 3.
discovery_js() {
	cat <<'JS'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';

const [mode, reportFile, setFrom] = process.argv.slice(1);
const ROOT = process.cwd();
const EXTENSIONS = new Set(['.js', '.ts', '.mjs', '.mts', '.cjs', '.cts', '.jsx', '.tsx', '.mjsx', '.mtsx', '.cjsx', '.ctsx']);
const MM_OPTS = { nocase: true, dot: true };
class Refuse extends Error {}
const rel = (f) => relative(ROOT, f).split(sep).join('/');
const lines = [];
const emit = (tag, values) => {
	for (const v of [...new Set(values)].sort()) lines.push(`${tag}\t${v}`);
};

function readReport(file, full) {
	let r;
	try {
		r = JSON.parse(readFileSync(file, 'utf8'));
	} catch (err) {
		throw new Refuse(`Playwright wrote no readable JSON report (${err.code ?? err.message})`);
	}
	const c = r?.config;
	const version = typeof c?.version === 'string' ? c.version : null;
	const strings = (a) => Array.isArray(a) && a.every((x) => typeof x === 'string');
	const lacks = [];
	if (version === null) lacks.push('config.version');
	if (typeof c?.rootDir !== 'string' || !isAbsolute(c.rootDir)) lacks.push('config.rootDir');
	if (!Array.isArray(r?.suites) || !r.suites.every((s) => typeof s?.file === 'string')) lacks.push('suites[].file');
	if (!Array.isArray(r?.errors)) lacks.push('errors');
	if (full) {
		if (c?.configFile !== undefined && typeof c.configFile !== 'string') lacks.push('config.configFile');
		if (!Array.isArray(c?.projects) || c.projects.length === 0) lacks.push('config.projects');
		else {
			c.projects.forEach((p, i) => {
				if (typeof p?.testDir !== 'string' || !isAbsolute(p.testDir)) lacks.push(`config.projects[${i}].testDir`);
				if (!strings(p?.testMatch)) lacks.push(`config.projects[${i}].testMatch`);
				if (!strings(p?.testIgnore)) lacks.push(`config.projects[${i}].testIgnore`);
			});
		}
	}
	if (lacks.length > 0) {
		throw new Refuse(`the JSON report of Playwright ${version ?? '(version not reported)'} lacks ${lacks.join(', ')}; this gate reads the report shape of Playwright 1.63.0`);
	}
	return r;
}

/** The directory of package `name` as `from` (a file path) resolves it, or null. */
function packageDir(from, name) {
	const req = createRequire(from);
	try {
		return dirname(req.resolve(`${name}/package.json`));
	} catch {
		// An exports map that does not export package.json: resolve the entry and walk up.
	}
	try {
		let d = dirname(req.resolve(name));
		while (!existsSync(join(d, 'package.json')) || !d.split(sep).join('/').endsWith(`/node_modules/${name}`)) {
			if (dirname(d) === d) return null;
			d = dirname(d);
		}
		return d;
	} catch {
		return null;
	}
}

// Playwright's own minimatch, from the playwright-core the host's Playwright depends
// on, resolved as Node resolves it from the config's own directory upward (so a
// nested apps/web/node_modules counts, and pnpm nesting too), and loaded by file path
// so an exports map does not hide it. Loaded only when a glob or a .gitignore needs
// it, and refused when its version is not the version that wrote the report.
let version = '';
let configDir = ROOT;
let minimatch = null;
function playwrightMinimatch() {
	if (minimatch) return minimatch;
	let core = null;
	for (const chain of [['@playwright/test', 'playwright', 'playwright-core'], ['playwright', 'playwright-core'], ['playwright-core']]) {
		let from = join(configDir, 'package.json');
		for (const name of chain) {
			const d = from && packageDir(from, name);
			from = d ? join(d, 'package.json') : null;
		}
		if (from) {
			core = dirname(from);
			break;
		}
	}
	if (core === null) {
		const searched = [];
		for (let d = configDir; ; d = dirname(d)) {
			searched.push(join(d, 'node_modules'));
			if (dirname(d) === d) break;
		}
		throw new Refuse(`no playwright-core resolves from the config's directory, so Playwright ${version}'s glob matcher cannot be loaded; searched: ${searched.join(', ')}`);
	}
	const coreVersion = JSON.parse(readFileSync(join(core, 'package.json'), 'utf8')).version;
	if (coreVersion !== version) {
		throw new Refuse(`the report came from Playwright ${version}, but the playwright-core installed at ${core} is ${coreVersion}`);
	}
	let mm;
	try {
		mm = createRequire(join(core, 'package.json'))(join(core, 'lib', 'utilsBundle.js')).minimatch;
	} catch (err) {
		throw new Refuse(`Playwright ${version}'s glob matcher cannot be loaded from ${core}/lib/utilsBundle.js (${err.message.split('\n')[0]})`);
	}
	const works = typeof mm === 'function' && typeof mm.Minimatch === 'function' && mm('/r/A/b.spec.ts', '**/a/*.spec.ts', MM_OPTS) && !mm('/r/a/b.spec.ts', '**/*.test.ts', MM_OPTS);
	if (!works) throw new Refuse(`the glob matcher in Playwright ${version}'s ${core}/lib/utilsBundle.js does not behave as minimatch`);
	minimatch = mm;
	return mm;
}

// Playwright's createFileMatcher, from the report's strings. A regex comes back with
// its flags; a string that has the shape /source/flags is read as a regex, as a glob
// can not be told apart from one in the report.
function fileMatcher(patterns) {
	const regexes = [];
	const globs = [];
	for (const p of patterns) {
		const m = /^\/(.+)\/([dgimsuvy]*)$/s.exec(p);
		if (m) {
			try {
				regexes.push(new RegExp(m[1], m[2]));
				continue;
			} catch {
				// Not a regex after all: a glob such as /abs/dir/ is one.
			}
		}
		globs.push(p.startsWith('**/') ? p : `**/${p}`);
	}
	return (file) => {
		for (const re of regexes) {
			re.lastIndex = 0;
			if (re.test(file)) return true;
		}
		return globs.some((g) => playwrightMinimatch()(file, g, MM_OPTS));
	};
}

// Playwright 1.63.0's collectFiles, synchronously: entry types (no symlinks), no
// node_modules, and .gitignore rules at or below testDir when respectGitIgnore is on.
function collectFiles(testDir, respectGitIgnore) {
	if (!existsSync(testDir) || !statSync(testDir).isDirectory()) return [];
	const checkIgnores = (entryPath, rules, isDirectory, parentStatus) => {
		let status = parentStatus;
		for (const rule of rules) {
			const ruleIncludes = rule.negate;
			if ((status === 'included') === ruleIncludes) continue;
			const fromRule = relative(rule.dir, entryPath);
			if (rule.match(`/${fromRule}`) || rule.match(fromRule)) {
				status = ruleIncludes ? 'included' : 'ignored';
			} else if (isDirectory && (rule.match(`/${fromRule}/`) || rule.match(`${fromRule}/`))) {
				status = ruleIncludes ? 'included' : 'ignored';
			} else if (isDirectory && ruleIncludes && (rule.match(`/${fromRule}`, true) || rule.match(fromRule, true))) {
				status = 'ignored-but-recurse';
			}
		}
		return status;
	};
	const files = [];
	const visit = (dir, rules, status) => {
		const entries = readdirSync(dir, { withFileTypes: true });
		entries.sort((a, b) => a.name.localeCompare(b.name));
		if (respectGitIgnore) {
			const gitignore = entries.find((e) => e.isFile() && e.name === '.gitignore');
			if (gitignore) {
				const { Minimatch } = playwrightMinimatch();
				const newRules = readFileSync(join(dir, gitignore.name), 'utf8')
					.split(/\r?\n/)
					.map((s) => {
						s = s.trim();
						if (!s) return undefined;
						const rule = new Minimatch(s, { matchBase: true, dot: true, flipNegate: true });
						if (rule.comment) return undefined;
						rule.dir = dir;
						return rule;
					})
					.filter((rule) => !!rule);
				rules = [...rules, ...newRules];
			}
		}
		for (const entry of entries) {
			if (entry.name === '.' || entry.name === '..') continue;
			if (entry.isFile() && entry.name === '.gitignore') continue;
			if (entry.isDirectory() && entry.name === 'node_modules') continue;
			const entryPath = join(dir, entry.name);
			const entryStatus = checkIgnores(entryPath, rules, entry.isDirectory(), status);
			if (entry.isDirectory() && entryStatus !== 'ignored') visit(entryPath, rules, entryStatus);
			else if (entry.isFile() && entryStatus === 'included') files.push(entryPath);
		}
	};
	visit(testDir, [], 'included');
	return files;
}

function errorLines(r) {
	return r.errors.map((e) => {
		const message = String(e?.message ?? e?.value ?? JSON.stringify(e))
			.replace(/\u001b\[[0-9;]*m/g, '')
			.split('\n')[0];
		const at = typeof e?.location?.file === 'string' ? `${rel(e.location.file)}:${e.location.line}: ` : '';
		return `${at}${message}`;
	});
}

try {
	if (mode === 'listed') {
		const r = readReport(reportFile, false);
		emit('S', r.suites.map((s) => rel(resolve(r.config.rootDir, s.file))));
		emit('E', errorLines(r));
	} else {
		const r = readReport(reportFile, true);
		const c = r.config;
		version = c.version;
		configDir = c.configFile ? dirname(c.configFile) : ROOT;
		const listed = new Set(r.suites.map((s) => resolve(c.rootDir, s.file)));
		const code = (files) => files.filter((f) => EXTENSIONS.has(extname(f)));
		// Playwright honours .gitignore only when the config sets no testDir, and the
		// report cannot tell that from a testDir that is the config's own directory. So
		// there a spec dropped only by .gitignore is UNSURE: Playwright listing one of
		// them proves .gitignore is not honoured; listing none leaves it open.
		const projects = c.projects.map((p) => {
			const match = fileMatcher(p.testMatch);
			const ignore = fileMatcher(p.testIgnore);
			const all = code(collectFiles(p.testDir, false));
			if (p.testDir !== configDir) return { files: new Set(all), match, ignore, unsure: [] };
			const kept = new Set(code(collectFiles(p.testDir, true)));
			const dropped = all.filter((f) => !kept.has(f) && match(f) && !ignore(f));
			if (dropped.some((f) => listed.has(f))) return { files: new Set(all), match, ignore, unsure: [] };
			return { files: kept, match, ignore, unsure: dropped };
		});
		const runs = (f) => projects.some((p) => p.files.has(f) && p.match(f) && !p.ignore(f));
		const byGlob = setFrom === 'glob';
		const candidates = byGlob
			? readFileSync(0, 'utf8')
					.split('\n')
					.filter((f) => f !== '')
					.map((f) => resolve(ROOT, f))
					.filter((f) => EXTENSIONS.has(extname(f)))
			: projects.flatMap((p) => [...p.files].filter((f) => p.match(f)));
		const expected = new Set();
		const ignored = new Set();
		for (const f of new Set(candidates)) {
			if (runs(f)) expected.add(f);
			else if (projects.some((p) => p.files.has(f) && p.ignore(f) && (byGlob || p.match(f)))) ignored.add(f);
			// Only in glob mode: the glob names it, and no project runs or ignores it.
			else expected.add(f);
		}
		lines.push(`C\t${c.configFile ? rel(c.configFile) : ''}`, `V\t${c.version}`);
		emit('R', [...expected].map(rel));
		emit('I', [...ignored].map(rel));
		emit('S', [...listed].map(rel));
		emit('M', [...expected].filter((f) => !listed.has(f)).map(rel));
		// With E2E_SPEC_GLOB the set is named by hand, and only the ignored part still
		// rests on the gate's walk: a listed file it would skip is the contradiction.
		emit('X', [...listed].filter((f) => (byGlob ? ignored.has(f) : !runs(f))).map(rel));
		emit('E', errorLines(r));
		// With E2E_SPEC_GLOB the glob says which files are specs, the unsure ones included.
		if (!byGlob) emit('A', projects.flatMap((p) => p.unsure).map(rel));
	}
	console.log(lines.join('\n'));
} catch (err) {
	// exitCode, not exit(): an exit() can cut off the line on a pipe.
	console.error(`  ${err instanceof Refuse ? err.message : `the report reader failed: ${err.stack ?? err}`}`);
	process.exitCode = 3;
}
JS
}

# `|| true` on the run, deliberately. When discovery is broken Playwright exits
# non-zero, and under `set -euo pipefail` that killed this script silently — it
# reported nothing and exited 0 through a pipe, so the first version of this
# check passed on the exact bug it exists to catch. An instrument that dies
# quietly is worse than no instrument. The report goes to a file of its own, so
# a config that prints at load time cannot corrupt it; Playwright's own output is
# kept for the diagnostics.
# It runs from RUN_DIR, the config's own directory, so npx finds the Playwright
# installed nearest that config (apps/web/node_modules, say) as Node would, not one
# fetched for the repo root.
RUN_DIR=.
list_json() {
	local report="$1"
	shift
	(cd "$RUN_DIR" && PLAYWRIGHT_JSON_OUTPUT_FILE="$report" E2E_PORT="${E2E_PORT:-3999}" npx playwright test "$@" --list --reporter=json 2>&1) || true
}
# One tag's values out of the reader's output ($2), one per line.
tagged() {
	printf '%s\n' "$2" | sed -n "s/^$1$TAB//p"
}
broken_report() {
	echo "e2e-integrity is BROKEN — it cannot read what Playwright discovers through $1" >&2
	echo "(reason above), and refuses to guess the spec set. Playwright's own output ends" >&2
	echo "(stack frames left out):" >&2
	printf '%s\n' "$2" | grep -vE '^[[:space:]]+at ' | grep -v '^[[:space:]]*$' | tail -8 | sed 's/^/    /' >&2
	exit 1
}

# `--config` only when E2E_CONFIG names one: otherwise Playwright finds its own
# default, and the report says which file that was. A named config that is not a
# file is BROKEN, never a fall back to another config.
CONFIG_ARG=()
if [ -n "${E2E_CONFIG:-}" ]; then
	if [ -d "$E2E_CONFIG" ]; then
		echo "e2e-integrity is BROKEN — E2E_CONFIG=$E2E_CONFIG is a directory, not a Playwright config." >&2
		echo "Set it to the config file this repository's Playwright runs, or unset it." >&2
		exit 1
	fi
	if [ ! -f "$E2E_CONFIG" ]; then
		echo "e2e-integrity is BROKEN — E2E_CONFIG=$E2E_CONFIG does not exist, and the gate refuses" >&2
		echo "to fall back to another config. Set it to the config file this repository's" >&2
		echo "Playwright runs, or unset it to use the one Playwright finds." >&2
		exit 1
	fi
	RUN_DIR="$(dirname "$E2E_CONFIG")"
	CONFIG_ARG=(--config="$(cd "$RUN_DIR" && pwd)/$(basename "$E2E_CONFIG")")
elif [ -z "${E2E_SPEC_GLOB:-}" ]; then
	# NO CONFIG, NOTHING TO CHECK. Without a config file Playwright takes the repo
	# root as its testDir and loads every *.test.ts, so a vitest file there (the
	# installer's own tests/drift-referents.test.ts, say) reads as a crash of an e2e
	# suite this host does not have. The names are the ones Playwright 1.63.0 tries,
	# in its own order. Only without E2E_SPEC_GLOB: a glob names specs, and then
	# Playwright runs with its defaults, as it always did here.
	found=""
	for ext in ts js mts mjs cts cjs; do
		if [ -f "playwright.config.$ext" ]; then
			found="playwright.config.$ext"
			break
		fi
	done
	if [ -z "$found" ]; then
		echo "e2e-integrity: no Playwright config found (playwright.config.{ts,js,mts,mjs,cts,cjs}) — nothing to check." >&2
		echo "  (set E2E_CONFIG if the config lives elsewhere.)" >&2
		exit 0
	fi
fi

SET_FROM=config
GLOB_FILES=""
if [ -n "${E2E_SPEC_GLOB:-}" ]; then
	SET_FROM=glob
	GLOB_FILES="$(for f in $E2E_SPEC_GLOB; do if [ -e "$f" ]; then printf '%s\n' "$f"; fi; done)"
fi

RAW="$(list_json "$TMP/main.json" ${CONFIG_ARG[@]+"${CONFIG_ARG[@]}"})"
# Its exit status is checked, never swallowed: a failed substitution here must not read as "no specs".
STATUS=0
OUT="$(printf '%s\n' "$GLOB_FILES" | node --input-type=module -e "$(discovery_js)" expect "$TMP/main.json" "$SET_FROM")" || STATUS=$?
[ "$STATUS" -eq 0 ] || broken_report "${E2E_CONFIG:-its config}" "$RAW"

CONFIG="$(tagged C "$OUT")"
VERSION="$(tagged V "$OUT")"
disk="$(tagged R "$OUT")"
IGNORED="$(tagged I "$OUT")"
seen="$(tagged S "$OUT")"
missing="$(tagged M "$OUT")"
unexplained="$(tagged X "$OUT")"
errors="$(tagged E "$OUT")"
unsure="$(tagged A "$OUT")"
if [ "$SET_FROM" = glob ]; then
	SPEC_SOURCE="E2E_SPEC_GLOB=$E2E_SPEC_GLOB, Playwright $VERSION"
else
	SPEC_SOURCE="the projects of ${CONFIG:-the default config}, Playwright $VERSION"
fi

if [ -n "$unexplained" ]; then
	echo "e2e-integrity is BROKEN — Playwright $VERSION lists files that this gate's copy of its" >&2
	echo "discovery does not produce, so the gate's spec set cannot be trusted:" >&2
	echo "$unexplained" | sed 's/^/  /' >&2
	echo >&2
	echo "A config that sets respectGitIgnore explicitly does this (the JSON report does not carry" >&2
	echo "it), and so would a Playwright whose discovery changed. Name the set by hand in the" >&2
	echo "e2e-discovery row of CMDS in scripts/gates.sh:" >&2
	echo "    \"E2E_SPEC_GLOB='<dir>/*.spec.ts' bash scripts/e2e-integrity.sh\"" >&2
	exit 1
fi

# Zero specs on disk is nothing to check, and then Playwright's own "No tests found"
# is the truth, not a fault. Any other error, or an unsure spec, still reds.
if [ -z "$disk" ] && [ -z "$unsure" ] && [ -z "$(printf '%s\n' "$errors" | grep -vxF 'Error: No tests found' | grep -v '^$' || true)" ]; then
	echo "e2e-integrity: no spec files in the spec set [$SPEC_SOURCE] — nothing to check." >&2
	echo "  (set E2E_SPEC_GLOB if your specs live where no project's testDir and testMatch reach.)" >&2
	exit 0
fi

if [ -n "$errors" ]; then
	echo "e2e discovery is BROKEN — Playwright reported errors while it loaded the specs, so its" >&2
	echo "listing is not the suite:" >&2
	echo "$errors" | sed 's/^/  /' >&2
	echo >&2
	echo "Most likely a non-Playwright test (or a module-level throw) inside the spec" >&2
	echo "directory is crashing discovery. Run: npx playwright test --list" >&2
	exit 1
fi

if [ -n "$unsure" ]; then
	echo "e2e discovery is BROKEN — these spec files are dropped only by .gitignore, and Playwright" >&2
	echo "does not list them:" >&2
	echo "$unsure" | sed 's/^/  /' >&2
	echo >&2
	echo "The config's testDir is its own directory. Playwright honours .gitignore there only when" >&2
	echo "the config sets no testDir at all, and its JSON report cannot tell testDir: '.' from no" >&2
	echo "testDir. So the gate cannot tell a file Playwright skips from a spec that stopped" >&2
	echo "loading. Name the set by hand in the e2e-discovery row of CMDS in scripts/gates.sh:" >&2
	echo "    \"E2E_SPEC_GLOB='<dir>/*.spec.ts' bash scripts/e2e-integrity.sh\"" >&2
	echo "Or give the config a testDir below its own directory (for example testDir: './e2e')," >&2
	echo "which removes the doubt." >&2
	exit 1
fi

if [ -z "$seen" ]; then
	echo "e2e discovery is BROKEN — Playwright listed NO specs at all." >&2
	echo "Last lines of its output:" >&2
	printf '%s\n' "$RAW" | tail -6 | sed 's/^/  /' >&2
	exit 1
fi

if [ -n "$missing" ]; then
	echo "e2e discovery is BROKEN — these spec files exist but Playwright does not list them:" >&2
	echo "$missing" | sed 's/^/  /' >&2
	echo >&2
	echo "Most likely a spec with no test() left in it, or a non-Playwright test (or a" >&2
	echo "module-level throw) inside the spec directory. Run: npx playwright test --list" >&2
	exit 1
fi

# THE SIBLING BLIND SPOT. Everything above SUBTRACTS the ignored specs from the
# on-disk set before comparing against the main config's listing — so a spec
# testIgnore'd there is correctly never expected to show up. But subtracting is
# not verifying: it never checks that the config those specs are supposed to be
# reachable through still lists them. Break that config's `testMatch` and BOTH
# configs stop discovering them, while this script still prints "OK".
#
# EVERY SIBLING CONFIG, FOUND BY GLOB, not a named one: a hardcoded name would
# report a new sibling's spec as discovered by NEITHER config — a true-looking
# red for a false reason — and would go on ignoring any third one. The union of
# what all siblings list is the set that matters. Each sibling's own JSON report
# says what it lists; a sibling that reports a load error is BROKEN by name.
#
# ONLY WHEN A SIBLING EXISTS. With no `playwright.*.config.*` (.ts, .js, .mts, .mjs,
# .cts or .cjs) beside the main one, nothing claims to own the ignored specs, and
# they are simply ignored. The main config is the file Playwright loaded, so an
# E2E_CONFIG that names a playwright.<x>.config.ts is not its own sibling.
SIBLINGS=""
for cfg in playwright.*.config.ts playwright.*.config.js playwright.*.config.mts playwright.*.config.mjs playwright.*.config.cts playwright.*.config.cjs; do
	if [ -f "$cfg" ] && [ "$cfg" != "$CONFIG" ]; then SIBLINGS="$SIBLINGS $cfg"; fi
done
if [ -n "$IGNORED" ] && [ -n "$SIBLINGS" ]; then
	SIBLING_SEEN=""
	n=0
	for cfg in $SIBLINGS; do
		n=$((n + 1))
		RAW_SIB="$(RUN_DIR=. list_json "$TMP/sibling-$n.json" --config="$cfg")"
		SIB_STATUS=0
		SIB_OUT="$(node --input-type=module -e "$(discovery_js)" listed "$TMP/sibling-$n.json" </dev/null)" || SIB_STATUS=$?
		[ "$SIB_STATUS" -eq 0 ] || broken_report "$cfg" "$RAW_SIB"
		# A sibling that lists nothing says "No tests found": that is a listing, not a
		# load error, and the coverage check below names what it fails to cover.
		sib_errors="$(tagged E "$SIB_OUT" | grep -vxF 'Error: No tests found' || true)"
		if [ -n "$sib_errors" ]; then
			echo "e2e discovery is BROKEN — Playwright reported errors while it loaded $cfg," >&2
			echo "so its listing cannot cover the specs $CONFIG testIgnores:" >&2
			echo "$sib_errors" | sed 's/^/  /' >&2
			exit 1
		fi
		CFG_SEEN="$(tagged S "$SIB_OUT" | LC_ALL=C sort -u)"
		# AND A SIBLING MAY NOT REACH PAST WHAT THE MAIN SUITE IGNORES. The union
		# below only asks whether every ignored spec is listed SOMEWHERE; delete a
		# sibling's `testMatch` and it inherits Playwright's default, lists every
		# spec, and covers every ignored file forever — a real break in another
		# sibling would then read OK. Subset is the property that cannot be
		# satisfied by becoming broader. "Lists a spec the main sweep runs" is
		# CFG_SEEN against $disk (the specs the main config runs), not against
		# IGNORED: a sibling may list files that are not specs at all, such as a
		# setup project's `auth.setup.ts`, and those run in no main sweep.
		cfg_extra="$(LC_ALL=C comm -12 <(printf '%s\n' "$disk" | LC_ALL=C sort -u) <(printf '%s\n' "$CFG_SEEN") | grep -v '^$' || true)"
		if [ -n "$cfg_extra" ]; then
			echo "e2e discovery is BROKEN — $cfg lists specs that $CONFIG does NOT" >&2
			echo "testIgnore, so they would run in BOTH the main sweep and this config:" >&2
			echo "$cfg_extra" | sed 's/^/  /' >&2
			echo >&2
			echo "A sibling config exists to own specs the main suite skips. Check its testMatch." >&2
			exit 1
		fi
		SIBLING_SEEN="$SIBLING_SEEN
$CFG_SEEN"
	done
	sibling_missing="$(LC_ALL=C comm -23 <(printf '%s\n' "$IGNORED" | LC_ALL=C sort -u) <(printf '%s\n' "$SIBLING_SEEN" | grep -v '^$' | LC_ALL=C sort -u) | grep -v '^$' || true)"
	if [ -n "$sibling_missing" ]; then
		echo "e2e discovery is BROKEN — these specs are testIgnore'd out of $CONFIG" >&2
		echo "and NO sibling playwright.*.config.* lists them either, so they are" >&2
		echo "discovered by no config at all:" >&2
		echo "$sibling_missing" | sed 's/^/  /' >&2
		echo >&2
		echo "Check the testMatch of the config that is supposed to own them. Run, per config:" >&2
		echo "  npx playwright test --config=playwright.<name>.config.ts --list" >&2
		exit 1
	fi
fi

echo "e2e discovery OK: $(echo "$disk" | wc -l | tr -d ' ') spec files, all listed [$SPEC_SOURCE]"
