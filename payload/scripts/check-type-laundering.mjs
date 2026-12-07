/**
 * TYPE-LAUNDERING RATCHET — `node scripts/check-type-laundering.mjs`.
 *
 * SCOPE: `SCOPE` below, and nowhere else in this file. It is every git-tracked
 * TypeScript file (the extensions `TS_SOURCE` in `scripts/lib/ts-decls.mjs` names) that `isTestFile` (in `scripts/lib/repo-root.mjs`) calls a test,
 * minus vendored source. Every sentence in this file's output that names the
 * scanned scope reads that one constant rather than restating it.
 *
 * WHY THIS EXISTS. In the production app this gate was extracted from, a
 * duplicate-derivation census found hundreds of `as unknown as <OwnType>`
 * casts under the test tree, the great majority targeting the project's own
 * types. Each one switches off the only mechanism that keeps a test double in
 * step with the class it doubles — one such file said so of itself: *"the
 * compiler cannot tell you when this stub falls behind the real class — which
 * is why this same break has happened before."* It had happened more than
 * once by the time the census counted it.
 *
 * A lint rule banning chained type assertions in source code does not reach
 * this: a repo can reasonably hold `src/` to a stricter standard than its test
 * doubles while never having turned the same rule on for the test tree at
 * all, which is a gap this gate is aimed at closing without flagging every
 * site at once with no way to record the ones that are a genuine library
 * typing gap.
 *
 * WHAT IS AN ERROR, AND WHAT STAYS ALLOWED. A cast is counted when its target
 * type is **project-local**: declared in the same file, or imported from a
 * relative or `$`/`@`-prefixed local specifier (see `isLocalSpecifier` below —
 * widen it for a host repo's own alias conventions). A cast to a library or
 * ambient type — a utility generic, a DOM type, anything from a bare package
 * specifier — is the legitimate case type-safety rules usually allow ("parse,
 * validate, guard at a trust boundary, then a justified cast") and is not
 * counted. The compiler cannot check a library's missing typing; it CAN check
 * a repo's own, and that is the difference this gate draws.
 *
 * WHY A RATCHET AND NOT A BAN. Collapsing hundreds of sites is not one pass's
 * work. The allowlist records the count per FILE AND TARGET TYPE as measured,
 * and the rule is EQUALITY, not a ceiling: an entry may not gain a site, and
 * when it loses one the gate says so and asks for the number to come down.
 *
 * The key is file PLUS type because file alone collides: a file that drops one
 * laundering site and gains one unrelated laundering site sums to the same
 * per-file number and passes green, letting a collapse cancel a new site in
 * the same commit.
 *
 * `--write` regenerates the allowlist and may only ratchet DOWN — see
 * `scripts/lib/ratchet.mjs`. The total is printed on every run, passing or
 * failing, so the number stays visible rather than buried in a file nobody
 * opens.
 *
 * WHAT IT IS BLIND TO:
 *   - `as SomeType` on its own. Only the `as unknown as` LAUNDERING chain is
 *     counted — the construct that discards all evidence.
 *   - `as any as T`, and an angle-bracket assertion (`<T>x`). Both discard
 *     evidence the same way as `as unknown as` and neither is counted. The
 *     origin repo measured zero of either when this was written, so it was
 *     latent there; in a host repo, grep for them before trusting a green.
 *   - Whether a counted cast is bad. A stub that is faithful today launders
 *     the same way as one that is several methods behind; the point is that
 *     neither can be checked, and the count can only go down.
 *   - Test files that are not TypeScript. `.js/.jsx/.mjs/.cjs` tests are out on
 *     purpose: they carry no type assertions to count. A `.svelte` component
 *     used as a hand-written double is this gate's subject too, and is not scanned.
 *
 * Fails BROKEN — never quietly clean — if the allowlist will not parse, or if
 * the scan finds ZERO casts anywhere. "Found none" must never read as "found
 * no problem"; it almost always means the detector broke.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { git } from './lib/git-env.mjs';
import { acceptEmptyReason, writeDecision } from './lib/ratchet.mjs';
import { isTestFile, NOT_OURS } from './lib/repo-root.mjs';
const { childrenOf, lineOf, parseText, refuseUnreadable, TS_SOURCE } = await loadTsDecls();

/**
 * Load scripts/lib/ts-decls.mjs and REFUSE one of another version. It and the
 * three parser checks are one unit (see TS_DECLS_VERSION there). A check with a
 * library of another version fails to link on a missing export, crashes, or
 * reads every tree as empty and passes. So the library is loaded here, where a
 * failure can be caught, and asked for its version. This function is the same,
 * byte for byte, in check-mirrors.mjs, check-test-clones.mjs and
 * check-type-laundering.mjs.
 */
async function loadTsDecls() {
	const broken = (why) => {
		console.error(`BROKEN  ${why}`);
		console.error('  scripts/lib/ts-decls.mjs, check-mirrors.mjs, check-test-clones.mjs and');
		console.error('  check-type-laundering.mjs are one unit and must come from the same repo-gates');
		console.error('  version. Fix: re-run the repo-gates installer with');
		console.error('  `--refresh scripts/lib/ts-decls.mjs`, which refreshes all four, then read `git diff`.');
		process.exit(1);
	};
	let lib;
	try {
		lib = await import('./lib/ts-decls.mjs');
	} catch (err) {
		broken(`scripts/lib/ts-decls.mjs does not load (${err instanceof Error ? err.message.split('\n')[0] : String(err)}).`);
	}
	if (lib.TS_DECLS_VERSION !== 2) broken(`scripts/lib/ts-decls.mjs is version ${lib.TS_DECLS_VERSION ?? 'none'}; this check needs version 2.`);
	return lib;
}

const ALLOWLIST = 'scripts/type-laundering-allowlist.json';

const die = (...lines) => {
	for (const l of lines) console.error(l);
	process.exit(1);
};

/**
 * Where to scan. `--root <dir>` exists for inversion tests, which build
 * throwaway repos; everything else uses the worktree this script sits in.
 *
 * ONE DISCOVERY PATH, not a test-only second one: `--root` only moves the `cwd`
 * the single `git ls-files` runs in. A gate with a test-only scan would be two
 * derivations of what is in scope.
 *
 * EVERY ARGUMENT IS ACCOUNTED FOR. `--rooot /x` or `--root=/x` falling through
 * to the enclosing worktree would print a verdict about a tree the caller never
 * asked about, and a green over the wrong subject is the worst outcome a gate
 * has. `--write` and `--raise-baseline` are the two the ratchet reads.
 *
 * `--write` IS NOT TESTED THROUGH `--root`, stated rather than implied:
 * `writeDecision()` runs git in the process's own cwd, so a write against a
 * throwaway root would stamp it with this repo's HEAD. Pointing it at the
 * fixture would mean changing the shared ratchet for a test's convenience.
 */
function resolveRoot() {
	const here = join(dirname(fileURLToPath(import.meta.url)), '..');
	const argv = process.argv.slice(2);
	const known = new Set(['--write', '--raise-baseline']);
	const eq = argv.find((a) => a.startsWith('--root='));
	const unknown = argv.filter(
		(a, n) =>
			!known.has(a) &&
			a !== '--accept-empty' &&
			!a.startsWith('--accept-empty=') &&
			a !== '--root' &&
			!a.startsWith('--root=') &&
			argv[n - 1] !== '--root',
	);
	if (unknown.length > 0)
		die(
			`type-laundering is BROKEN — unrecognised argument(s): ${unknown.join(' ')}`,
			'Usage: node scripts/check-type-laundering.mjs [--root <dir>] [--write [--raise-baseline] [--accept-empty="<why>"]]',
			'An ignored argument means this ran against something other than what was',
			'asked for, and printed a verdict. That is not a pass.',
		);
	// A SECOND `--root` USED TO BE DROPPED IN SILENCE, in both spellings — the
	// same failure this function's own "EVERY ARGUMENT IS ACCOUNTED FOR"
	// paragraph refuses one branch above, and the only form of it the
	// unrecognised-argument filter cannot see, because every token of a `--root`
	// pair is accounted for by construction. `--root <good> --root /nope` printed
	// a normal verdict about <good>.
	const roots = argv.filter((a) => a === '--root' || a.startsWith('--root='));
	if (roots.length > 1)
		die(
			`type-laundering is BROKEN — --root was given ${roots.length} times: ${roots.join(' ')}`,
			'Only one root can be scanned per run, and the others were being dropped in',
			'silence — a verdict about a tree the caller did not name. That is not a pass.',
		);
	if (eq) return validateRoot(eq.slice('--root='.length));
	const i = argv.indexOf('--root');
	if (i === -1) return here;
	return validateRoot(argv[i + 1]);
}

/** The shared half of `resolveRoot`, so `--root X` and `--root=X` cannot differ. */
function validateRoot(given) {
	if (!given || given.startsWith('-'))
		die(
			'type-laundering is BROKEN — --root was given without a directory.',
			`Saw: ${given === undefined ? '(end of arguments)' : given}`,
			'A scan with no root is not a scan, and not a pass.',
		);
	if (!existsSync(given))
		die(
			`type-laundering is BROKEN — --root ${given} does not exist.`,
			'Nothing was scanned, which is not a pass.',
		);
	try {
		git(['rev-parse', '--git-dir'], { cwd: given, stdio: 'ignore' });
	} catch {
		die(
			`type-laundering is BROKEN — --root ${given} is not inside a git repository.`,
			'This scan discovers files with `git ls-files`, so outside a repository it can',
			'see nothing. A scan of nothing is not a pass.',
		);
	}
	return given;
}

const ROOT = resolveRoot();

let allow;
try {
	allow = JSON.parse(readFileSync(join(ROOT, ALLOWLIST), 'utf8'));
} catch (err) {
	die(
		`type-laundering is BROKEN — ${ALLOWLIST} will not read as JSON.`,
		`  ${err instanceof Error ? err.message : String(err)}`,
		'An allowlist that cannot be read is not an empty allowlist.',
	);
}
if (!allow?.perFile || typeof allow.perFile !== 'object') {
	die(`type-laundering is BROKEN — ${ALLOWLIST} has no \`perFile\` object.`);
}

// SCOPE IS DECLARED ONCE: `isTestFile`, plus the `TS_SOURCE` filter here. Every
// sentence in this file that names the scanned scope — the BROKEN message, the
// per-run summary line — reads `SCOPE` rather than restating it. In the origin
// repo, widening the scope left five sentences still naming the old one, so the
// gate's own output told a reader the wrong answer about its own coverage.
//
// The listing runs through `git()` with `cwd: ROOT`, so the file list and the
// path root that `readFileSync(join(ROOT, rel))` reads against are the SAME
// repository even when the environment carries a leaked `GIT_DIR` — see
// `scripts/lib/git-env.mjs`.
const SCOPE = 'the test tree';

const files = git(['ls-files'], {
	cwd: ROOT,
	encoding: 'utf8',
})
	.split('\n')
	.filter((f) => f && !NOT_OURS.test(f) && TS_SOURCE.test(f) && isTestFile(f));

/**
 * A specifier that names a file in this repo rather than a package.
 *
 * `.` relative, a bare `@` or `@/…` path-alias convention, and a `$`-prefixed
 * alias (SvelteKit's `$lib`/`$app` and similar framework conventions). The
 * distinction matters: `@scope/pkg` IS a package, so only a bare `@` or a
 * `@/…` path counts — missing that would make every cast to a type imported
 * through such an alias read as a library cast and go uncounted.
 *
 * ponytail: widen this for a host repo's own alias conventions (a `~/` import
 * root, a `#`-prefixed subpath import) if its project-local casts go uncounted.
 */
const isLocalSpecifier = (s) =>
	s.startsWith('.') || s.startsWith('$') || s === '@' || s.startsWith('@/');

/**
 * The name an `import('<specifier>').T` TYPE contributes, or `null` when its
 * specifier names a package rather than a file in this repo.
 *
 * ONE DERIVATION, READ BY BOTH HALVES, and that is the whole point of it being
 * a function. An import type is the only target shape that carries its own
 * locality: the name is not imported by an ImportDeclaration anywhere, so
 * `projectLocalNames` cannot know it and the walk alone cannot either. Both
 * read this, so the two halves cannot disagree about a name.
 *
 * An `as unknown as import('$lib/…').Client` cast was live in the origin repo
 * and counted ZERO: an import type is neither a TypeReference nor a TypeQuery,
 * and its qualifier is a bare `Identifier`, so nothing was added. One type, two
 * spellings, counted differently — exactly what this gate exists to refuse.
 *
 * A QUALIFIER-LESS MODULE TYPE (`typeof import('./plan')`, or a bare
 * `import('./plan')`) names a project-local type and no identifier at all, so
 * it is keyed by the SPECIFIER. That is the one key half that is not a type
 * name.
 */
function importTypeName(node) {
	if (node.type !== 'TSImportType') return null;
	const spec = node.source;
	if (spec?.type !== 'Literal' || typeof spec.value !== 'string') return null;
	if (!isLocalSpecifier(spec.value)) return null;
	let q = node.qualifier;
	if (!q) return `import('${spec.value}')`;
	return leftmost(q);
}

/** `A.B.C` → `A`: the leftmost name of a qualified name. */
function leftmost(n) {
	while (n.type === 'TSQualifiedName') n = n.left;
	return n.name;
}

/**
 * The names the target reaches — `A.B<C>` → `A` and `C`, `typeof X` → `X`,
 * `{ p: Plan }` → `Plan`, `(Plan | null)[]` → `Plan`,
 * `import('./plan').Plan` → `Plan`.
 *
 * WHAT IT HANDLES, ENUMERATED RATHER THAN CALLED "EVERY". A TypeReference, a
 * TypeQuery and an import type each contribute the leftmost of their name and
 * then their own type arguments; every other node is walked generically, child
 * by child (`childrenOf`), which is what reaches a name nested in a type literal, union,
 * tuple, function type, intersection or array shorthand. A shape that carries a
 * name in none of those places is not reached, and the only way to know is to
 * aim an arm at it.
 *
 * WHY IT WALKS THE WHOLE NODE. An earlier version returned a name only for a
 * bare TypeReference, a TypeQuery, a type operator, a parenthesized type and
 * the array shorthand — and `null` for everything else. Unnamed targets were not
 * counted at all, so these shapes launder to a project-local type and were
 * invisible. Confirmed by inversion in the origin repo, with a control arm
 * (`as unknown as Plan`, which went red) proving the instrument was aimed:
 *
 *   | target                            | before | after |
 *   | `as unknown as Plan`              | RED    | RED   |  control
 *   | `as unknown as { p: Plan }`       | green  | RED   |  TypeLiteral
 *   | `as unknown as (Plan|null)`       | green  | RED   |  UnionType
 *   | `as unknown as [Plan]`            | green  | RED   |  TupleType
 *   | `as unknown as (() => Plan)`      | green  | RED   |  FunctionType
 *   | `as unknown as (Plan & {})`       | green  | RED   |  IntersectionType
 *   | `as unknown as Array<Plan>`       | green  | RED   |  typeArguments
 *   | `as unknown as Partial<Plan>`     | green  | RED   |  typeArguments
 *   | `as unknown as import('$lib/x').T`| green  | RED   |  ImportTypeNode
 *
 * Note for whoever closes the next shape: the import-type row needed BOTH the
 * branch here and `importTypeName` being read by `projectLocalNames`; the branch
 * alone measured as NO CHANGE, because the name is not imported by any
 * ImportDeclaration.
 *
 * `Plan[]` was counted (the array shorthand had a branch of its own) while
 * `Array<Plan>` — the same type — was not, because nothing descended into
 * `typeArguments`. A predicate that treats two spellings of one type differently
 * is the lookalike shape this gate exists to refuse, so the walk descends into
 * type arguments too.
 *
 * STILL NOT REACHED, deliberately: a name this file never introduces. `local`
 * does the filtering, so `Record<string, unknown>`, `Window` and
 * `{ buf: Uint8Array }` stay uncounted however deep the walk goes — that is the
 * library/ambient allowance, not an oversight.
 */
function targetTypeNames(node, out = new Set()) {
	if (!node) return out;
	const args = (n) => n.typeArguments?.params ?? [];
	if (node.type === 'TSTypeReference') {
		if (node.typeName.type !== 'ThisExpression') out.add(leftmost(node.typeName));
		for (const arg of args(node)) targetTypeNames(arg, out);
		return out;
	}
	// `typeof import('./plan')` is a type query around an import type here; the
	// old parser read it as one import type. Both spellings reach the same names.
	if (node.type === 'TSTypeQuery' && node.exprName.type !== 'TSImportType') {
		out.add(leftmost(node.exprName));
		for (const arg of args(node)) targetTypeNames(arg, out);
		return out;
	}
	if (node.type === 'TSTypeQuery' || node.type === 'TSImportType') {
		const imp = node.type === 'TSImportType' ? node : node.exprName;
		const n = importTypeName(imp);
		if (n) out.add(n);
		// The type arguments are walked EXPLICITLY. The generic walk below
		// already reached them, so returning here without this line would make
		// `import('pkg').Mock<Plan>` stop counting, buying one shape by losing
		// another.
		for (const arg of [...args(node), ...(imp === node ? [] : args(imp))]) targetTypeNames(arg, out);
		return out;
	}
	for (const child of childrenOf(node)) targetTypeNames(child, out);
	return out;
}

/**
 * The allowlist key's type half for one cast target, or `null` when the target
 * reaches no project-local type at all.
 *
 * ONE SITE COUNTS ONCE. The gate's unit is laundering SITES and the ratchet
 * compares counts, so a target that reaches two project-local types must not
 * add two. It is keyed by the SORTED SET of them — `{A|B}` — which keeps the
 * property the file-plus-type key was introduced for: a file that drops one
 * cast to `A` and gains one cast to `B` cannot sum to the same number, because
 * the two live under different keys.
 */
function localTargetKey(node, local) {
	const hits = [...targetTypeNames(node)].filter((n) => local.has(n)).sort();
	if (hits.length === 0) return null;
	return hits.length === 1 ? hits[0] : `{${hits.join('|')}}`;
}

/**
 * Names this file declares itself, and names it imports from a repo-local
 * module. Everything else — a bare package specifier, or a name the file
 * never introduces at all — is a library or ambient type, and casting to one
 * of those stays allowed.
 */
const DECLARES_A_TYPE = new Set(['TSInterfaceDeclaration', 'TSTypeAliasDeclaration', 'ClassDeclaration', 'TSEnumDeclaration']);

function projectLocalNames(sf) {
	const local = new Set();
	const visit = (node) => {
		if (DECLARES_A_TYPE.has(node.type) && node.id) local.add(node.id.name);
		// THE OTHER HALF of the import-type fix, and the half that is easy to
		// miss. `targetTypeNames` emitting the name changes NOTHING on its own:
		// nothing imports it through an ImportDeclaration, so it never reaches
		// this set and `localTargetKey` filters it straight back out. Locality
		// comes from the import type's OWN specifier, via the one derivation both
		// halves read.
		const imported = importTypeName(node);
		if (imported) local.add(imported);
		if (node.type === 'ImportDeclaration' && typeof node.source.value === 'string') {
			if (!isLocalSpecifier(node.source.value)) return;
			// Default, namespace and named imports alike: the LOCAL name, the one
			// a cast in this file spells (`import { A as B }` gives `B`).
			for (const spec of node.specifiers) local.add(spec.local.name);
		}
		for (const child of childrenOf(node)) visit(child);
	};
	visit(sf.program);
	return local;
}

let totalChains = 0;
const counted = new Map();
const examples = new Map();

for (const rel of files) {
	const text = readFileSync(join(ROOT, rel), 'utf8');
	if (!text.includes('as unknown as')) continue;
	// A file the parser cannot read stops the run (see refuseUnreadable in
	// lib/ts-decls.mjs). On a fatal error oxc returns an empty program, so a
	// cast in such a file would otherwise be counted as no cast at all.
	const sf = refuseUnreadable(rel, parseText(rel, text));
	const local = projectLocalNames(sf);

	const visit = (node) => {
		// `X as unknown as T` parses as  As( As(X, unknown), T ).
		if (
			node.type === 'TSAsExpression' &&
			node.expression.type === 'TSAsExpression' &&
			node.expression.typeAnnotation.type === 'TSUnknownKeyword'
		) {
			totalChains++;
			const name = localTargetKey(node.typeAnnotation, local);
			if (name) {
				// KEYED BY FILE **AND TARGET TYPE** — see the header for why file
				// alone collides.
				const key = `${rel}|${name}`;
				counted.set(key, (counted.get(key) ?? 0) + 1);
				if (!examples.has(key)) {
					examples.set(
						key,
						// NOT `as unknown as ${name}`: since the target may be any type
						// expression reaching that name — `{ p: Plan }`, `Array<Plan>`
						// — quoting it as source text would print a line that is not in the
						// file. "launders to" is true for every shape.
						`${lineOf(sf, node.start)}: launders to ${name}`,
					);
				}
			}
		}
		for (const child of childrenOf(node)) visit(child);
	};
	visit(sf.program);
}

// ponytail: only a SEEDED allowlist makes zero suspicious — see the matching
// comment in check-breakpoints.mjs. A repo that never writes `as unknown as`
// at all is not a broken scanner; a seeded repo whose casts all vanish in one
// commit almost certainly is.
//
// THE COST, stated: a seeded allowlist whose every site was really fixed meets this
// die too, and that is the outcome the ratchet exists to drive. The way out is
// explicit, on a clean tree, with the reason written into the allowlist's `note`:
//
//     node scripts/check-type-laundering.mjs --write --accept-empty="<why>"
const EMPTY_FLAG = '--accept-empty';
const emptyReason = acceptEmptyReason(process.argv, {
	flag: EMPTY_FLAG,
	why: 'no laundering site is left',
	recordedIn: ALLOWLIST,
});
if (emptyReason !== null && totalChains > 0) {
	die(`${EMPTY_FLAG} is for a scan that found ZERO \`as unknown as\` chains, and this one found ${totalChains}.`);
}
if (totalChains === 0 && Object.keys(allow.perFile).length > 0 && emptyReason === null) {
	die(
		`type-laundering is BROKEN — the scan found ZERO \`as unknown as\` chains under ${SCOPE}.`,
		'',
		'Either the AST shape changed or the walk stopped walking. "Found none" must',
		'never read as "found no problem".',
		'',
		'If every site really was fixed, say so out loud, on a clean tree:',
		`    node scripts/check-type-laundering.mjs --write ${EMPTY_FLAG}="<reason>"`,
		`The reason is recorded in the \`note\` field of ${ALLOWLIST}.`,
	);
}
if (totalChains === 0 && emptyReason === null) {
	console.log(`type laundering: 0 \`as unknown as\` chains found under ${SCOPE} — nothing to hold yet.`);
	// Nothing was compared with the allowlist, so this run must not read as `ok`
	// in scripts/gates.sh: a `SKIP: ` last line is a `skip` row there.
	console.log('SKIP: 0 `as unknown as` chains and an empty allowlist — nothing was held');
	process.exit(0);
}

const total = [...counted.values()].reduce((a, b) => a + b, 0);

// `--write` rewrites the allowlist from the tree so the counts have exactly ONE
// derivation — a separate generator script would be a second copy of this
// detector. `writeDecision` is what stops it being a BYPASS: it may only
// ratchet down, and a run that would raise a count or add an entry refuses and
// names them. See scripts/lib/ratchet.mjs.
// One pass: every unmet precondition together, and the stamp with the verdict.
const decision = writeDecision({
	argv: process.argv,
	previous: allow.perFile,
	current: counted,
	allowlistPath: ALLOWLIST,
	command: 'node scripts/check-type-laundering.mjs',
	unit: 'laundering sites',
});
if (decision.write) {
	const perFile = {};
	for (const [key, n] of [...counted].sort()) perFile[key] = n;
	const record = { _: allow._, baselineTotal: total, baselineCommit: decision.stamp };
	if (emptyReason !== null) record.note = `${EMPTY_FLAG}: ${emptyReason}`;
	record.perFile = perFile;
	writeFileSync(join(ROOT, ALLOWLIST), `${JSON.stringify(record, null, '\t')}\n`);
	console.log(`wrote ${ALLOWLIST}: ${total} site(s) in ${counted.size} file/type pair(s).`);
	process.exit(0);
}

/**
 * The FILE half of a key is everything before its FIRST pipe.
 *
 * A path from `git ls-files` cannot contain a pipe; the type half can, because a
 * target reaching two project-local types is keyed `{A|B}`. Splitting on the
 * LAST pipe was right only while every key had exactly one — once composite keys
 * existed, the headline over-counted test files and the `e.g.` navigation line
 * printed a path no editor can open.
 */
const fileHalf = (key) => key.slice(0, key.indexOf('|'));

const failures = [];
const filesLaundering = new Set([...counted.keys()].map(fileHalf)).size;

for (const [key, n] of [...counted].sort()) {
	const rel = fileHalf(key);
	const allowed = allow.perFile[key];
	if (allowed === undefined) {
		failures.push(
			`NEW LAUNDERING  ${key}  (${n} site${n === 1 ? '' : 's'})`,
			`  e.g. ${rel}:${examples.get(key)}`,
			'  `as unknown as <a type this repo owns>` switches off the only thing that',
			'  keeps a double in step with what it doubles. Type the double against the',
			'  real class, or narrow at a boundary. If this genuinely has to land, add the',
			`  file to ${ALLOWLIST} with a written reason.`,
		);
		continue;
	}
	if (n > allowed) {
		failures.push(
			`RATCHET BROKEN  ${key}  ${allowed} allowed, ${n} found`,
			`  e.g. ${rel}:${examples.get(key)}`,
			'  The number may go down. It may not go up.',
		);
	} else if (n < allowed) {
		failures.push(
			`RATCHET SLACK  ${key}  ${allowed} allowed, ${n} found`,
			`  Sites were removed — thank you. Run \`node scripts/check-type-laundering.mjs --write\``,
			'  so the allowlist keeps describing the tree instead of drifting from it.',
			'  That command cannot absorb an increase; it refuses one by name.',
		);
	}
}
for (const key of Object.keys(allow.perFile)) {
	if (counted.has(key)) continue;
	failures.push(
		`STALE ALLOWLIST ENTRY  ${key}`,
		'  No project-local laundering to that type here any more (file deleted, type',
		`  renamed, or all sites fixed). Run \`node scripts/check-type-laundering.mjs --write\` —`,
		'  it can remove an entry, and refuses by name anything that would go up.',
	);
}

console.log(
	`type laundering: ${total} \`as unknown as <project-local type>\` in ${filesLaundering} test file(s) ` +
		`(of ${totalChains} \`as unknown as\` chains under ${SCOPE}; the rest target library or ambient types). ` +
		`Ratchet baseline ${allow.baselineTotal ?? '?'} at ${allow.baselineCommit ?? '?'}.`,
);

if (failures.length > 0) {
	console.error('');
	for (const line of failures) console.error(line);
	console.error('');
	console.error("type-laundering FAILED. See this file's own header for what counts and why.");
	process.exit(1);
}
