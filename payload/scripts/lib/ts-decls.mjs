/**
 * Shared syntax-tree machinery for the derivation gates (`check-mirrors.mjs`,
 * `check-test-clones.mjs`, `check-type-laundering.mjs`). They need the same
 * thing: the git-tracked source of this repo, parsed, with each named
 * declaration reduced to a NORMALISED body string that two copies can be
 * compared by. Copying that into a second gate would make the anti-duplication
 * machinery itself a duplicate derivation, which is the defect this whole gate
 * family exists to catch.
 *
 * Ported from a production app's drift-gate set (repo-gates' own origin, see
 * this package's README), generalised: the origin repo's `NOT_OURS` and
 * file-tracking helpers live in `repo-root.mjs`, with no parser import, so a
 * CSS-only consumer need not install the parser.
 *
 * THE PARSER IS oxc-parser, NOT `typescript`. TypeScript 7 is the native
 * compiler and its package exports no JS compiler API, so these gates used to
 * be left out of a TypeScript 7 host. `oxc-parser` parses TS, TSX and JS with
 * no `typescript` package at all.
 *
 * THE NORMALISED TEXT IS THE OLD ONE, BYTE FOR BYTE. Before the port a body was
 * `ts.createPrinter({ removeComments: true })` output with whitespace runs
 * collapsed to one space. That text is load-bearing: `check-test-clones.mjs`
 * keys every allowlist entry by a hash of it and filters by its length, and a
 * host's seeded allowlist holds those keys. `print` below re-creates that
 * printer's output from the oxc tree, rule by rule from the TypeScript 6.0.3
 * emitter, including where the TypeScript printer keeps a line break from the
 * source (a property access split across lines, an array literal that starts
 * on its own line). test/parity/ in repo-gates compares the two on whole
 * repositories. A node type the printer does not know stops the run as BROKEN,
 * because a guessed text would change a hash with no signal.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, resolve } from 'node:path';
import { NOT_OURS, ROOT, trackedFiles as trackedAny, trackedFilesByContent } from './repo-root.mjs';

export { NOT_OURS, ROOT };

/**
 * THE version of this file's exports. This file and check-mirrors.mjs,
 * check-test-clones.mjs and check-type-laundering.mjs are ONE UNIT: each check
 * loads this file through its `loadTsDecls`, which refuses another version, and
 * the repo-gates installer refreshes the four together. Raise it when an export
 * a check uses changes.
 */
export const TS_DECLS_VERSION = 2;

/**
 * The other direction: a check from before this version (it parsed with
 * `typescript` and never asks for TS_DECLS_VERSION) that imports this file.
 * Unstopped, check-test-clones of that version reads every tree as empty and
 * passes with "0 scanned", and the other two crash with a stack trace.
 */
const UNIT_CHECKS = ['check-mirrors.mjs', 'check-test-clones.mjs', 'check-type-laundering.mjs'];
const entry = process.argv[1] ? resolve(process.argv[1]) : '';
if (UNIT_CHECKS.includes(basename(entry))) {
	let caller = null;
	try {
		caller = readFileSync(entry, 'utf8');
	} catch {
		// Not readable: nothing to compare, and the check runs as it is.
	}
	if (caller !== null && !caller.includes('TS_DECLS_VERSION')) {
		console.error(
			`BROKEN  scripts/${basename(entry)} is from a repo-gates version before scripts/lib/ts-decls.mjs\n` +
				`  version ${TS_DECLS_VERSION}. The four files scripts/lib/ts-decls.mjs, check-mirrors.mjs,\n` +
				'  check-test-clones.mjs and check-type-laundering.mjs are one unit and must come from the\n' +
				'  same repo-gates version. Fix: re-run the repo-gates installer with\n' +
				'  `--refresh scripts/lib/ts-decls.mjs`, which refreshes all four, then read `git diff`.',
		);
		process.exit(1);
	}
}

/**
 * Not used by any check of this version. A check-type-laundering from before
 * TS_DECLS_VERSION imports it, and without it that import fails to link before
 * the guard above can say what is wrong.
 */
export function scriptKindOf() {
	throw new Error('scriptKindOf: no check of this version calls it');
}

/**
 * THE oxc-parser version `print` is measured against (repo-gates' parity runs).
 * A 0.x release can rename the tree's fields or move a span, and a body text
 * printed from a changed tree changes every test-clones key with no signal, so
 * another minor stops the run here. repo-gates installs this exact version; its
 * own devDependency is the same number (a test holds the two equal).
 */
export const OXC_PARSER = '0.161.0';
const minorOf = (v) => v.split('.').slice(0, 2).join('.');
let installed = null;
try {
	installed = createRequire(import.meta.url)('oxc-parser/package.json').version;
} catch {
	// Not resolvable: the import below says so.
}
if (installed && minorOf(installed) !== minorOf(OXC_PARSER)) {
	console.error(
		`BROKEN  the installed \`oxc-parser\` is ${installed}; mirrors, test-clones and type-laundering\n` +
			`  are measured against ${OXC_PARSER}, and another 0.x minor can change the tree they print\n` +
			`  (and every test-clones key with it). Install \`oxc-parser@${OXC_PARSER}\` as an exact devDependency.`,
	);
	process.exit(1);
}

// The parser is a native module with one binary per platform. An install that
// skipped it (an `--omit=optional`, a lockfile from another platform) fails
// here, at import, and says so instead of a stack trace.
let oxc;
try {
	oxc = await import('oxc-parser');
} catch (err) {
	console.error(
		`BROKEN  the \`oxc-parser\` package does not load (${err instanceof Error ? err.message.split('\n')[0] : String(err)}).\n` +
			'  mirrors, test-clones and type-laundering parse with it. Install it as a devDependency,\n' +
			'  with the native binding for this platform (npm installs it as an optional dependency).',
	);
	process.exit(1);
}
const { parseSync, visitorKeys } = oxc;

/**
 * THE list of what the derivation gates parse, declared once. `SCANNED`, the
 * TypeScript-only subset, the prose naming them and the language per file all
 * derive from it; no gate keeps its own copy.
 */
const TS_EXTS = ['ts', 'tsx', 'mts', 'cts'];
const JS_EXTS = ['js', 'jsx', 'mjs', 'cjs'];
const JS_FAMILY = new RegExp(`\\.(?:${JS_EXTS.join('|')})$`);
export const SCANNED = new RegExp(`\\.(?:${[...TS_EXTS, ...JS_EXTS].join('|')}|svelte)$`);
/** Files that can hold a type assertion (the `.js` family cannot). */
export const TS_SOURCE = new RegExp(`\\.(?:${TS_EXTS.join('|')})$`);
/** The scanned extensions as prose, for gate messages. */
export const SCANNED_NAMES = [...TS_EXTS, ...JS_EXTS, 'svelte'].map((e) => `.${e}`).join('/');

/**
 * `<T>x` is a cast in `.ts` and an element in `.tsx`, so `.tsx` is read as TSX.
 * The `.js` family is read as TSX too: React hosts keep JSX in `.js`, and the
 * TypeScript parser these gates used before read a `.js` file as JSX with type
 * syntax allowed (a type annotation there is a type-check error, not a parse
 * error). oxc's plain `jsx` refuses a type annotation, so `tsx` is the reading
 * that keeps the old verdicts. A declaration file (`.d.ts`, `.d.mts`, `.d.cts`)
 * is `dts`, where `const x: T;` needs no initializer. `.svelte` script blocks
 * and the rest are TS.
 */
export function langOf(rel) {
	if (/\.d\.[cm]?ts$/.test(rel)) return 'dts';
	if (rel.endsWith('.tsx') || JS_FAMILY.test(rel)) return 'tsx';
	return 'ts';
}

/** Git-tracked, parser-SCANNED files, optionally narrowed further. */
export function trackedFiles(keep = () => true) {
	return trackedAny((f) => SCANNED.test(f) && keep(f));
}

/** Every tracked file of ANY type whose text contains `needle`, so a gate can
 *  tell "no annotation here" apart from "not a file I can parse" instead of
 *  collapsing both into silence. */
export const trackedFilesContaining = trackedFilesByContent;

/**
 * `.svelte` is not TypeScript, but its `<script>` block is. Everything outside
 * the script blocks is blanked to spaces rather than removed, so every offset
 * and line number in the parsed text still names the real position in the real
 * file, which is what the failure messages print.
 */
export function blankOutsideScripts(raw) {
	const blanked = raw.replace(/[^\n]/g, ' ').split('');
	for (const m of raw.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)) {
		const start = m.index + m[0].indexOf(m[1]);
		for (let i = 0; i < m[1].length; i++) blanked[start + i] = raw[start + i];
	}
	return blanked.join('');
}

export function sourceTextOf(rel) {
	const raw = readFileSync(`${ROOT}/${rel}`, 'utf8');
	return rel.endsWith('.svelte') ? blankOutsideScripts(raw) : raw;
}

// ------------------------------------------------------------------- parse ---

/** Line starts the way TypeScript counts lines: CR, LF, CRLF, U+2028, U+2029. */
function lineStartsOf(text) {
	const starts = [0];
	for (let i = 0; i < text.length; i++) {
		const c = text.charCodeAt(i);
		if (c === 13) {
			if (text.charCodeAt(i + 1) === 10) i++;
			starts.push(i + 1);
		} else if (c === 10 || c === 0x2028 || c === 0x2029) starts.push(i + 1);
	}
	return starts;
}

/** Every child node, in source order, with `parent` set on it. */
export function childrenOf(node) {
	const keys = visitorKeys[node.type];
	if (!keys) return [];
	const out = [];
	for (const k of keys) {
		const v = node[k];
		if (Array.isArray(v)) {
			for (const c of v) if (c && typeof c.type === 'string') out.push(c);
		} else if (v && typeof v.type === 'string') out.push(v);
	}
	return out.sort((a, b) => a.start - b.start);
}

function linkParents(node) {
	for (const c of childrenOf(node)) {
		c.parent = node;
		linkParents(c);
	}
}

/**
 * Parse one text. Never exits: `errors` carries what the parser refused, and
 * `parse` below decides what that means for a gate.
 *
 * `sourceType: 'unambiguous'`: the TypeScript parser these gates used before
 * applied no strict-mode or module rule at parse time, so a file is not
 * refused here for being a script.
 */
export function parseText(rel, text) {
	const options = { lang: langOf(rel), sourceType: 'unambiguous', astType: 'ts', preserveParens: true };
	let r = parseSync(rel, text, options);
	// Read as TSX, a `.js` file meets TypeScript's own grammar rules, and some
	// valid JavaScript breaks one (a setter parameter with a default). The old
	// parser applied those rules only when type-checking, so such a file is read
	// again as plain JSX, where they do not apply.
	if (r.errors.length > 0 && JS_FAMILY.test(rel)) {
		const asJsx = parseSync(rel, text, { ...options, lang: 'jsx' });
		if (asJsx.errors.length === 0) r = asJsx;
	}
	const program = r.program;
	linkParents(program);
	return {
		rel,
		text,
		program,
		comments: r.comments.map((c) => (c.type === 'Line' ? trimLineComment(text, c) : c)),
		errors: r.errors,
		lineStarts: lineStartsOf(text),
	};
}

/**
 * A `//` comment that ends at its last character that is not whitespace.
 *
 * oxc ends a line comment at the line break, so the span holds any trailing
 * spaces and tabs. The trivia walks below step back over whitespace and then
 * look for a comment that ends there: with the trailing whitespace inside the
 * span, they stepped into the comment and missed it, and the comment was not a
 * declaration's leading trivia, as it was for the TypeScript parser.
 */
function trimLineComment(text, c) {
	let end = c.end;
	while (end > c.start + 2 && isWs(text.charCodeAt(end - 1))) end--;
	return end === c.end ? c : { ...c, end };
}

/** 1-based line of an offset. */
export function lineOf(sf, pos) {
	const s = sf.lineStarts;
	let lo = 0;
	let hi = s.length - 1;
	while (lo < hi) {
		const mid = (lo + hi + 1) >> 1;
		if (s[mid] <= pos) lo = mid;
		else hi = mid - 1;
	}
	return lo + 1;
}

const parsed = new Map();

/**
 * Stop the run as BROKEN when the parser reported an error in `sf`; else hand `sf` back.
 *
 * WHY THIS IS FATAL AND NOT A SKIP. A parser that recovers from a syntax error
 * returns a tree anyway, with the damage recorded and the tree cut short at
 * the break. Every consumer then walks that tree and finds fewer declarations
 * than are really there: a clone count of zero, a mirror reported as broken
 * that is really just unseen. A gate that scores an unreadable file as clean is
 * the vacuous pass this whole gate family exists to prevent, so the unreadable
 * file stops the run instead.
 *
 * Measured in the origin repo: 0 of 1330 tracked files carried a parse error,
 * so this costs nothing in the common case and fires only on a real break:
 * new syntax the pinned parser does not know, or a `.svelte` file whose script
 * block the blanker in `sourceTextOf` cut through.
 */
export function refuseUnreadable(rel, sf) {
	if (sf.errors.length === 0) return sf;
	console.error(`ts-decls is BROKEN on ${rel}: the parser reported`);
	console.error(`${sf.errors.length} syntax error(s), so its declaration list is TRUNCATED.`);
	for (const d of sf.errors.slice(0, 5)) {
		const at = d.labels?.[0] ? lineOf(sf, d.labels[0].start) : '?';
		console.error(`  ${rel}:${at}  ${d.message}`);
	}
	console.error('');
	console.error('A file the parser cannot read contributes ZERO declarations to every gate');
	console.error('that reads it, and zero reads as clean. Fix the syntax, or, if this is');
	console.error('valid code the pinned `oxc-parser` does not know, upgrade the parser. Do');
	console.error('not let the file be skipped.');
	process.exit(1);
}

/** Parse a tracked file once, and REFUSE it when the parser could not read it (see refuseUnreadable). */
export function parse(rel) {
	if (!parsed.has(rel)) parsed.set(rel, refuseUnreadable(rel, parseText(rel, sourceTextOf(rel))));
	return parsed.get(rel);
}

// ------------------------------------------------------- trivia and offsets ---

/** Statements whose head can hold a variable declaration that is not a statement of its own. */
const STATEMENT_PARENTS = new Set(['ForStatement', 'ForInStatement', 'ForOfStatement']);

const isWs = (c) => c === 32 || c === 9 || c === 10 || c === 13 || c === 11 || c === 12 || c === 0xa0 || c === 0xfeff || c === 0x2028 || c === 0x2029 || (c >= 0x2000 && c <= 0x200a) || c === 0x1680 || c === 0x202f || c === 0x205f || c === 0x3000 || c === 0x85;

/** The comment that starts at `pos`, or undefined. */
function commentStartingAt(sf, pos) {
	if (!sf.byStart) sf.byStart = new Map(sf.comments.map((c) => [c.start, c]));
	return sf.byStart.get(pos);
}
function commentEndingAt(sf, pos) {
	if (!sf.byEnd) sf.byEnd = new Map(sf.comments.map((c) => [c.end, c]));
	return sf.byEnd.get(pos);
}

/** The first offset at or after `pos` that is neither whitespace nor comment. */
export function skipTrivia(sf, pos) {
	const t = sf.text;
	for (;;) {
		while (pos < t.length && isWs(t.charCodeAt(pos))) pos++;
		const c = commentStartingAt(sf, pos);
		if (!c) return pos;
		pos = c.end;
	}
}

/**
 * The end of the token before `pos`: what TypeScript calls a node's `pos`, its
 * full start, leading trivia included. A hashbang line is trivia too.
 */
export function fullStartOf(sf, pos) {
	const t = sf.text;
	for (;;) {
		while (pos > 0 && isWs(t.charCodeAt(pos - 1))) pos--;
		const c = commentEndingAt(sf, pos);
		if (!c) break;
		pos = c.start;
	}
	const hb = sf.program.hashbang;
	if (hb && pos <= hb.end) return 0;
	return pos;
}

/** The comment that holds `pos`, or undefined. (The parser reports every comment, with its span.) */
function commentAt(sf, pos) {
	if (!sf.sortedComments) sf.sortedComments = [...sf.comments].sort((a, b) => a.start - b.start);
	const cs = sf.sortedComments;
	let lo = 0;
	let hi = cs.length - 1;
	while (lo <= hi) {
		const mid = (lo + hi) >> 1;
		if (cs[mid].end <= pos) lo = mid + 1;
		else if (cs[mid].start > pos) hi = mid - 1;
		else return cs[mid];
	}
	return undefined;
}

/**
 * Is `pos` inside a comment, as the parser these gates used to import read
 * the file? `check-mirrors.mjs` asks it of every `@mirrors`, and counts one
 * that is not in a comment as code, not as a claim.
 *
 * That parser read a `/** … *\/` comment it attached to a node as JSDoc, and
 * parts of that JSDoc were nodes of its tree. check-mirrors took a position
 * inside a leaf node as code. So `@mirrors <path>#<symbol>` written in a
 * JSDoc's text to document the annotation (in backticks, in braces, beside a
 * `{@link}`) was often code there: a JSDoc with no tag and no link was one
 * leaf. A tag written out was a comment. The JSDoc rules below give the same
 * answer from the comment's text: which comments are attached (jsDocAttached)
 * and which spans of one were leaves (jsDocTokenSpans). Every other comment is
 * a comment throughout. test/parity/ in repo-gates holds the answers equal.
 */
export function inComment(sf, pos) {
	const c = commentAt(sf, pos);
	if (!c) return false;
	const t = sf.text;
	const jsDocLike = c.type === 'Block' && t.charCodeAt(c.start + 2) === 42 && t.charCodeAt(c.start + 3) !== 47;
	if (!jsDocLike || !jsDocAttached(sf, c)) return true;
	if (!sf.jsDocSpans) sf.jsDocSpans = new Map();
	if (!sf.jsDocSpans.has(c.start)) sf.jsDocSpans.set(c.start, jsDocTokenSpans(t, c.start, c.end));
	return !sf.jsDocSpans.get(c.start).some(([s, e]) => pos >= s && pos < e);
}

// --------------------------------------------- JSDoc, as the old parser read it ---

/** Node types the old parser attached a JSDoc to, when it led them (measured, test/parity/). */
const JSDOC_HOSTS = new Set([
	'ExpressionStatement', 'BlockStatement', 'EmptyStatement', 'DebuggerStatement', 'WithStatement', 'ReturnStatement',
	'LabeledStatement', 'BreakStatement', 'ContinueStatement', 'IfStatement', 'SwitchStatement', 'ThrowStatement',
	'TryStatement', 'WhileStatement', 'DoWhileStatement', 'ForStatement', 'ForInStatement', 'ForOfStatement',
	'FunctionDeclaration', 'TSDeclareFunction', 'VariableDeclaration', 'ClassDeclaration', 'ImportDeclaration',
	'ExportNamedDeclaration', 'ExportDefaultDeclaration', 'ExportAllDeclaration', 'TSTypeAliasDeclaration',
	'TSInterfaceDeclaration', 'TSEnumDeclaration', 'TSModuleDeclaration', 'TSImportEqualsDeclaration',
	'TSExportAssignment', 'TSNamespaceExportDeclaration',
	'MethodDefinition', 'PropertyDefinition', 'AccessorProperty', 'StaticBlock', 'TSIndexSignature',
	'TSAbstractMethodDefinition', 'TSAbstractPropertyDefinition', 'TSAbstractAccessorProperty',
	'TSPropertySignature', 'TSMethodSignature', 'TSCallSignatureDeclaration', 'TSConstructSignatureDeclaration',
	'TSEnumMember', 'SwitchCase', 'TSNamedTupleMember', 'ClassExpression',
	// Also attached when on the same line as the token before them (the old parser's comment-range rule for these kinds).
	'ArrowFunctionExpression', 'FunctionExpression', 'ParenthesizedExpression', 'VariableDeclarator', 'ExportSpecifier',
]);
const JSDOC_TRAILING_HOSTS = new Set(['Parameter', 'ArrowFunctionExpression', 'FunctionExpression', 'ParenthesizedExpression', 'VariableDeclarator', 'ExportSpecifier']);
const STATEMENT_LISTS = new Set(['Program', 'BlockStatement', 'StaticBlock', 'TSModuleBlock', 'SwitchCase']);
const FUNCTIONS = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression', 'TSDeclareFunction', 'TSEmptyBodyFunctionExpression']);

/** The kind of JSDoc host the old parser's tree holds `node` as, or null: the type, and where it sits. */
function jsDocHostKind(node) {
	const p = node.parent;
	if (FUNCTIONS.has(p?.type) && p.params?.includes(node)) return 'Parameter';
	// A catch clause's binding is a variable declaration to the old parser.
	if (p?.type === 'CatchClause' && p.param === node) return 'VariableDeclarator';
	if (p?.type === 'TSParameterProperty') return null;
	if (!JSDOC_HOSTS.has(node.type)) {
		return (node.type === 'Property' || node.type === 'SpreadElement') && p?.type === 'ObjectExpression' ? node.type : null;
	}
	// `export function f`: the export statement is the host, not the declaration it holds.
	if (p && (p.type === 'ExportNamedDeclaration' || p.type === 'ExportDefaultDeclaration') && p.declaration === node) return null;
	// A method's function is part of the method, a `for (let …)` head is not a statement.
	if (node.type === 'FunctionExpression' && (CLASS_METHODS.has(p?.type) || p?.type === 'Property' || p?.type === 'TSAbstractMethodDefinition')) return null;
	if (node.type === 'VariableDeclaration' && !STATEMENT_LISTS.has(p?.type) && !p?.type?.endsWith('Statement')) return null;
	if (node.type === 'VariableDeclaration' && STATEMENT_PARENTS.has(p?.type) && (p.init === node || p.left === node)) return null;
	return node.type;
}

/** Offset -> the JSDoc hosts that start there, with `;` class elements and the end of the file. */
function jsDocHosts(sf) {
	const at = new Map();
	const add = (pos, kind) => {
		if (!at.has(pos)) at.set(pos, []);
		at.get(pos).push(kind);
	};
	const visit = (node) => {
		const kind = jsDocHostKind(node);
		if (kind) add(startOf(node), kind);
		if (node.type === 'ClassBody') {
			// A `;` between class members is a member of its own to the old parser (SemicolonClassElement).
			let from = node.start + 1;
			for (const m of [...node.body, { start: node.end - 1 }]) {
				for (let q = skipTrivia(sf, from); q < startOf(m) && sf.text.charCodeAt(q) === 59; q = skipTrivia(sf, q + 1)) add(q, 'SemicolonClassElement');
				if (m.end !== undefined) from = m.end;
			}
		}
		for (const c of childrenOf(node)) visit(c);
	};
	for (const c of childrenOf(sf.program)) visit(c);
	add(sf.text.length, 'EndOfFileToken');
	return at;
}

/**
 * Did the old parser attach this `/**` comment to a node? It does when the
 * next token starts a host, and the comment is in the host's leading comments:
 * after a line break that follows the token before it, or anywhere before a
 * host of JSDOC_TRAILING_HOSTS.
 */
function jsDocAttached(sf, c) {
	if (!sf.jsDocHostsAt) sf.jsDocHostsAt = jsDocHosts(sf);
	const hosts = sf.jsDocHostsAt.get(skipTrivia(sf, c.end));
	if (!hosts) return false;
	if (hosts.some((h) => JSDOC_TRAILING_HOSTS.has(h))) return true;
	const t = sf.text;
	let q = fullStartOf(sf, c.start);
	if (q === 0) return true;
	while (q < c.start) {
		const ch = t.charCodeAt(q);
		if (ch === 10 || ch === 13 || ch === 0x2028 || ch === 0x2029) return true;
		const inner = commentStartingAt(sf, q);
		if (inner) {
			// A `//` comment ends at a line break, which the old parser counts; a `/* */` one does not count its own.
			q = inner.end;
			continue;
		}
		q++;
	}
	return false;
}

const isLineBreak = (c) => c === 10 || c === 13 || c === 0x2028 || c === 0x2029;
const isSpace = (c) => c === 32 || c === 9 || c === 11 || c === 12 || c === 0xa0 || c === 0x85 || c === 0x1680 || (c >= 0x2000 && c <= 0x200b) || c === 0x202f || c === 0x205f || c === 0x3000 || c === 0xfeff;
const ID_START = /[\p{ID_Start}$_]/u;
const ID_PART = /[\p{ID_Continue}$‌‍-]/u;
/** Tags whose name is followed by a `{type}`, as the old parser read them. */
const TYPE_TAGS = new Set(['param', 'arg', 'argument', 'return', 'returns', 'type', 'this', 'enum', 'satisfies', 'throws', 'exception', 'typedef', 'template', 'implements', 'augments', 'extends', 'property', 'prop']);
const LINK_TAGS = new Set(['link', 'linkcode', 'linkplain']);

/**
 * The spans of the JSDoc comment [cs, ce) that the old parser held as leaf
 * nodes. Its tree held: the whole comment, when it has no tag and no `{@link}`;
 * else the text of the description (up to the first tag) and of each tag's
 * comment that holds a `{@link}`, as text nodes; a `{@link}` with no name as one
 * node, and with a name only that name; and each tag's `{type}`. A `@` that
 * starts a tag is never in one. The scan follows the old parser's: a `@` starts
 * a tag at the start of a line or after a space, but not in a tag comment's
 * backticks, and a `{` starts a link only as `{@link`, `{@linkcode` or
 * `{@linkplain`.
 */
function jsDocTokenSpans(text, cs, ce) {
	const end = ce - 2;
	let p = cs + 3;
	const tok = (kind, start) => ({ kind, start, end: p });
	// One token, as the old parser's JSDoc scanner reads it.
	const scan = () => {
		const s = p;
		if (p >= end) return { kind: 'eof', start: end, end };
		const c = text.charCodeAt(p);
		if (isLineBreak(c)) {
			p += c === 13 && text.charCodeAt(p + 1) === 10 ? 2 : 1;
			return tok('nl', s);
		}
		if (isSpace(c)) {
			while (p < end && isSpace(text.charCodeAt(p))) p++;
			return tok('ws', s);
		}
		if (ID_START.test(text[p])) {
			p++;
			while (p < end && ID_PART.test(text[p])) p++;
			return tok('id', s);
		}
		p++;
		return tok(text[s], s);
	};
	// A run of comment text: it stops at a line break, a backtick, and outside backticks at `{` and at a `@` after a space.
	const scanText = (inBackticks) => {
		const s = p;
		while (p < end) {
			const c = text.charCodeAt(p);
			if (isLineBreak(c) || c === 96) break;
			if (!inBackticks && (c === 123 || (c === 64 && isSpace(text.charCodeAt(p - 1)) && !(p + 1 < end && (isSpace(text.charCodeAt(p + 1)) || isLineBreak(text.charCodeAt(p + 1))))))) break;
			p++;
		}
		return p === s ? scan() : tok('text', s);
	};
	// `{@link name text}` at the `{` just read: its span and its name's, or null (p is left as it was).
	const link = (brace) => {
		const save = p;
		const a = scan();
		const k = a.kind === '@' ? scan() : null;
		if (!k || k.kind !== 'id' || !LINK_TAGS.has(text.slice(k.start, k.end))) {
			p = save;
			return null;
		}
		let t = scan();
		while ((t.kind === 'ws' || t.kind === 'nl') && /\S/.test(text.slice(t.end, end))) t = scan();
		let name = null;
		if (t.kind === 'id') {
			name = [t.start, t.end];
			for (t = scan(); t.kind === 'ws'; t = scan());
			while (t.kind === '.') {
				for (t = scan(); t.kind === 'ws'; t = scan());
				if (t.kind === 'id') {
					name[1] = t.end;
					for (t = scan(); t.kind === 'ws'; t = scan());
				}
			}
		}
		while (t.kind !== '}' && t.kind !== 'nl' && t.kind !== 'eof') t = scan();
		return { start: brace, end: t.end, name };
	};
	// The text nodes of a run of comment that holds a link: all of it, but a named link is only its name.
	const textSpans = (from, to, links) => {
		const out = [];
		let at = from;
		for (const l of links) {
			out.push([at, l.start]);
			out.push(l.name ?? [l.start, l.end]);
			at = l.end;
		}
		out.push([at, to]);
		return out;
	};
	// skipWhitespaceOrAsterisk: spaces and line breaks, and one `*` after each line break.
	const skipToText = () => {
		let lineBreak = false;
		for (;;) {
			const save = p;
			const t = scan();
			if (t.kind === 'ws') continue;
			if (t.kind === 'nl') {
				lineBreak = true;
				continue;
			}
			if (t.kind === '*' && lineBreak) {
				lineBreak = false;
				continue;
			}
			p = save;
			return;
		}
	};
	// `{type}` at p, if there is one: the spans of its string and template literals, the only leaves of a type
	// that can hold a `@`. The old parser read a type up to the first token that cannot go on with it, and its
	// tag's comment began there; a `@` there began the next tag (so `@returns {@link x}` is two tags). This
	// reads a type as far as a literal followed by something other than `}`, `|`, `&`, `[`, `]`, `,`, `>`, `)`,
	// or as far as a `@`, or a first character that starts no type; else to its closing `}`.
	const typeAt = () => {
		if (text.charCodeAt(p) !== 123) return null;
		const literals = [];
		let q = p + 1;
		while (q < end && isSpace(text.charCodeAt(q))) q++;
		if (q < end && (!/[\p{ID_Start}$_(\[{'"`\d|&?!*.<-]/u.test(text[q]) || (text[q] === '-' && !/\d/.test(text[q + 1] ?? '')))) {
			p = q;
			return literals;
		}
		let depth = 1;
		for (; q < end; q++) {
			const c = text.charCodeAt(q);
			if (c === 34 || c === 39 || c === 96) {
				let close = q + 1;
				while (close < end && text.charCodeAt(close) !== c && (c === 96 || !isLineBreak(text.charCodeAt(close)))) close += text.charCodeAt(close) === 92 ? 2 : 1;
				literals.push([q, Math.min(close + 1, end)]);
				if (close >= end || text.charCodeAt(close) !== c) {
					p = Math.min(close, end);
					return literals;
				}
				let r = close + 1;
				while (r < end && isSpace(text.charCodeAt(r))) r++;
				if (r < end && !'}|&[],>)'.includes(text[r])) {
					p = r;
					return literals;
				}
				q = close;
			} else if (c === 64) {
				p = q;
				return literals;
			} else if (c === 123) depth++;
			else if (c === 125 && --depth === 0) {
				p = q + 1;
				return literals;
			}
		}
		p = end;
		return literals;
	};
	// `@see`'s name (parseJSDocNameReference): an optional `{`, a dotted name, an optional `}`.
	const seeName = () => {
		if (text.charCodeAt(p) === 91 || /^\{@link(?:code|plain)?(?![\w$-])/.test(text.slice(p, end))) return;
		const skip = () => {
			while (p < end && isSpace(text.charCodeAt(p))) p++;
		};
		if (text.charCodeAt(p) === 123) p++;
		skip();
		while (p < end && ID_START.test(text[p])) {
			p++;
			while (p < end && /[\p{ID_Continue}$\u200c\u200d]/u.test(text[p])) p++;
			skip();
			if (text.charCodeAt(p) !== 46) break;
			p++;
			skip();
		}
		if (text.charCodeAt(p) === 125) p++;
	};
	// `@author`'s name and email: a text node up to a line break, or a `@` outside `<…>`, or the `>` that closes it.
	const authorText = () => {
		const from = p;
		let inEmail = false;
		for (;;) {
			const save = p;
			const t = scan();
			if (t.kind === 'eof' || t.kind === 'nl' || (t.kind === '@' && !inEmail)) {
				p = save;
				break;
			}
			if (t.kind === '<') inEmail = true;
			else if (t.kind === '>' && inEmail) break;
		}
		return [from, p];
	};
	const spans = [];
	// One tag at the `@` just read. Returns the offset of the next tag's `@`, or the end.
	const tag = () => {
		const n = scan();
		const name = n.kind === 'id' ? text.slice(n.start, n.end) : '';
		if (n.kind !== 'id') p = n.start;
		skipToText();
		let typed = false;
		if (TYPE_TAGS.has(name)) {
			const ty = typeAt();
			if (ty) {
				spans.push(...ty);
				typed = true;
			}
			skipToText();
		}
		if (name === 'see') seeName();
		const author = name === 'author' ? authorText() : null;
		if (name === 'param' || name === 'arg' || name === 'argument' || name === 'property' || name === 'prop') {
			const save = p;
			const t = scan();
			if (t.kind === '[') {
				while (p < end && text.charCodeAt(p) !== 93) p++;
				p = Math.min(end, p + 1);
			} else if (t.kind === 'id') {
				while (text.charCodeAt(p) === 46 && ID_START.test(text[p + 1] ?? '')) {
					p++;
					scan();
				}
			} else p = save;
			// A type after the name, only where none came before it, and not a `{@link`.
			const save2 = p;
			skipToText();
			const ty = typed || /^\{\s*@link(?:code|plain)?(?![\w$-])/.test(text.slice(p, end)) ? null : typeAt();
			if (ty) spans.push(...ty);
			else p = save2;
			skipToText();
		}
		// The tag's comment (parseTagComments): it starts as after an asterisk.
		const from = p;
		const links = [];
		let state = 1;
		let words = false;
		let t = scan();
		for (;;) {
			if (t.kind === '@' || t.kind === 'eof') break;
			if (t.kind !== 'ws' && t.kind !== 'nl' && !(t.kind === '*' && state <= 1)) words = true;
			if (t.kind === 'nl') state = 0;
			else if (t.kind === '{') {
				const l = link(t.start);
				if (l) links.push(l);
				state = state === 3 ? 3 : 2;
			} else if (t.kind === '`') state = state === 3 ? 2 : 3;
			else if (t.kind === '*' && state === 0) state = 1;
			else if (t.kind !== 'ws') state = state === 3 ? 3 : 2;
			t = state >= 2 ? scanText(state === 3) : scan();
		}
		if (links.length) spans.push(...textSpans(from, t.start, links));
		// The author text is a node of its own, unless the tag goes on with plain text (then the two are one string).
		if (author && (links.length || !words)) spans.push(author);
		return t.start;
	};
	// The description (the old parser's doJSDocScan), then the tags.
	let firstTag = null;
	const links = [];
	let state = 1;
	let t = scan();
	while (t.kind === 'ws') t = scan();
	if (t.kind === 'nl') {
		state = 0;
		t = scan();
	}
	for (;;) {
		if (t.kind === 'eof') break;
		if (t.kind === '@') {
			if (firstTag === null) firstTag = t.start;
			p = tag();
			state = 0;
			t = scan();
			continue;
		}
		if (t.kind === 'nl') state = 0;
		else if (t.kind === '*') state = state === 1 ? 2 : 1;
		else if (t.kind === '{') {
			const l = link(t.start);
			if (l) links.push(l);
			state = 2;
		} else if (t.kind !== 'ws') state = 2;
		t = state === 2 ? scanText(false) : scan();
	}
	if (links.length) spans.push(...textSpans(cs, firstTag ?? end, links));
	else if (firstTag === null) spans.push([cs, ce]);
	return spans;
}

/**
 * Where a declaration starts, as the TypeScript parser these gates used to
 * import saw it (`getStart()`): its decorators and modifiers included, so `export function f` starts at
 * `export`, `@d class A` at `@`. A catch-clause binding is its identifier.
 */
export function startOf(node) {
	let s = node.start;
	if (node.decorators?.length) s = Math.min(s, node.decorators[0].start);
	const p = node.parent;
	if (p && (p.type === 'ExportNamedDeclaration' || p.type === 'ExportDefaultDeclaration') && p.declaration === node) {
		s = Math.min(s, p.start);
	}
	return s;
}

/**
 * Where a declaration's leading trivia begins, i.e. where its JSDoc would sit:
 * the end of the token before it. `check-mirrors.mjs` reads an annotation as
 * attached to the declaration whose leading trivia holds it.
 *
 * For a `const x = …` the comment sits before the whole statement, not before
 * the declarator that carries the name, so for a statement with ONE declarator
 * this walks out to the statement (and its `export`). That is not a
 * hypothetical off-by-one: it is the first real case the mirrors scanner
 * reported as UNATTACHED, until it walked out to the statement. A declarator in
 * a `for (…)` head, or one of several in a statement, keeps its own start.
 */
export function leadingTriviaStart(sf, node) {
	if (node.type === 'VariableDeclarator') {
		const decl = node.parent;
		const holder = decl?.parent;
		const inHead = holder && STATEMENT_PARENTS.has(holder.type) && (holder.init === decl || holder.left === decl);
		if (decl?.declarations?.length === 1 && !inHead) return fullStartOf(sf, startOf(decl));
	}
	return fullStartOf(sf, startOf(node));
}

// ------------------------------------------------------------ declarations ---

const CLASS_METHODS = new Set(['MethodDefinition', 'TSAbstractMethodDefinition']);
const CLASS_PROPERTIES = new Set(['PropertyDefinition', 'TSAbstractPropertyDefinition', 'AccessorProperty', 'TSAbstractAccessorProperty']);
/** A catch clause's binding: a variable declaration to the old parser, a bare identifier here. */
const catchBindings = new WeakSet();

/**
 * The name a declaration is addressable by, or null if it has none. The kinds
 * are the old parser's: a variable, function or class DECLARATION (not a class
 * or function expression), a method (of a class or an object literal; not a
 * constructor, getter or setter) and a class property. A computed, private or
 * literal name gives null.
 */
export function nameOf(node) {
	const id = (n) => (n && n.type === 'Identifier' ? n.name : null);
	switch (node.type) {
		case 'VariableDeclarator':
			return id(node.id);
		case 'FunctionDeclaration':
		case 'TSDeclareFunction':
		case 'ClassDeclaration':
			return id(node.id);
		case 'Property':
			return node.method && node.kind === 'init' && !node.computed && node.parent?.type === 'ObjectExpression' ? id(node.key) : null;
		case 'Identifier':
			return catchBindings.has(node) ? node.name : null;
		default:
			if (CLASS_METHODS.has(node.type)) return node.kind === 'method' && !node.computed ? id(node.key) : null;
			if (CLASS_PROPERTIES.has(node.type)) return !node.computed ? id(node.key) : null;
			return null;
	}
}

/** Every named declaration in a file, including ones nested in a block, in source order. */
export function declarationsOf(sf) {
	const out = [];
	const visit = (node) => {
		if (node.type === 'CatchClause' && node.param?.type === 'Identifier') catchBindings.add(node.param);
		const name = nameOf(node);
		if (name) out.push({ name, node });
		for (const c of childrenOf(node)) visit(c);
	};
	for (const c of childrenOf(sf.program)) visit(c);
	return out;
}

/** A function node with a body: what `bodyOf` compares by parameters and body. */
function functionOf(node) {
	if (node.type === 'VariableDeclarator') {
		const f = node.init;
		return f && (f.type === 'ArrowFunctionExpression' || f.type === 'FunctionExpression') ? f : null;
	}
	if (node.type === 'FunctionDeclaration') return node.body ? node : null;
	if (CLASS_METHODS.has(node.type) || node.type === 'Property') {
		return node.value?.type === 'FunctionExpression' && node.value.body ? node.value : null;
	}
	return null;
}

/** Is this declaration a function or class the clone gate compares? (The clone gate's `isSubject` used to say.) */
export function isFunctionOrClass(node) {
	if (node.type === 'ClassDeclaration' || node.type === 'FunctionDeclaration' || node.type === 'TSDeclareFunction') return true;
	return node.type === 'VariableDeclarator' && !!node.init && (node.init.type === 'ArrowFunctionExpression' || node.init.type === 'FunctionExpression');
}

/**
 * One parameter, reduced to the parts that are BEHAVIOUR: the name, `...rest`,
 * `?`, and the DEFAULT VALUE. A default is executable code that runs on every
 * call that omits the argument, so `(x, tol = 0.5)` and `(x, tol = 1.5)` are
 * two different functions; printing only the name would make them compare
 * EQUAL. The type annotation stays out, for the reason `check-mirrors.mjs`'s
 * header gives: two modules legitimately spell one shape two different ways.
 */
function paramOf(p, sf) {
	const q = param(p);
	return (q.rest ? '...' : '') + print(q.name, sf) + (q.optional ? '?' : '') + (q.init ? `=${print(q.init, sf)}` : '');
}

/**
 * The comparable part of a declaration: what it DOES, never what it is called
 * or how its arguments are typed. Parameter NAMES, DEFAULTS, `...rest` and `?`
 * are in; parameter and return TYPES are out (see `check-mirrors.mjs`'s
 * header for why, and why the comparison is deliberately identifier-sensitive).
 *
 * `async` and `function*` are part of the body for the same reason a default
 * is: they change what a call returns (a Promise, a generator) at every call
 * site. A class's EXTENDS and IMPLEMENTS clauses are in too: a class is its
 * members plus what it inherits, and comparing members alone would make a
 * re-parented copy (`class Foo extends Other` against `class Foo`) compare
 * equal, which is the kind of silent contract change this gate family exists
 * to catch.
 */
export function bodyOf(node, sf) {
	try {
		return bodyText(node, sf);
	} catch (err) {
		if (!(err instanceof UnprintableNode)) throw err;
		console.error(`ts-decls is BROKEN: ${err.message}.`);
		console.error('The normalised text of a declaration is compared and hashed, so a guessed');
		console.error('text would change a verdict with no signal. Teach the printer this node type');
		console.error('(scripts/lib/ts-decls.mjs, with the old printer text as the reference).');
		process.exit(1);
	}
}

/** `bodyOf` without the exit: throws `UnprintableNode` instead (the parity harness reads this). */
export function bodyText(node, sf) {
	if (node.type === 'Identifier') return null;
	const fn = functionOf(node);
	if (fn) {
		const params = fn.params.map((p) => paramOf(p, sf)).join(',');
		return `${fn.async ? 'async ' : ''}${fn.generator ? '*' : ''}(${params})=>${print(fn.body, sf)}`;
	}
	if (node.type === 'VariableDeclarator') return node.init ? print(node.init, sf) : null;
	if (node.type === 'ClassDeclaration') {
		// Emitted only when there IS heritage, so a class with no heritage prints
		// exactly what it printed before: the MIN_BODY threshold in
		// `check-test-clones.mjs` measures body length, and a marker on every
		// class would shift bodies across it and report threshold noise as new
		// clone families.
		return [...heritageOf(node).map((h) => print(h, sf)), ...classMembers(node, sf).map((m) => print(m, sf))].join('\n');
	}
	return print(node, sf);
}

// ----------------------------------------------------------------- printer ---
//
// One function per node type, each a transcription of the TypeScript 6.0.3
// emitter's function for the matching node, with the settings that
// `printNode` used to get from these gates: no comments, no substitution (so no parentheses are added; the source's own
// `ParenthesizedExpression`s are kept), literal text taken from the source. A
// space in the strings below stands for any whitespace the emitter writes (a
// space or a line break), because `print` collapses every run to one space.

/** Thrown for a node type with no rule below; the gates turn it into BROKEN. */
export class UnprintableNode extends Error {}

/** A node re-printed from the tree: comments gone, whitespace collapsed. */
export function print(node, sf) {
	const saved = S;
	S = sf;
	try {
		return e(node).replace(/\s+/g, ' ').trim();
	} finally {
		S = saved;
	}
}

let S;
const src = (n) => S.text.slice(n.start, n.end);
const sameLine = (a, b) => lineOf(S, a) === lineOf(S, b);
const list = (xs, sep = ', ') => xs.map(e).join(sep);
const anno = (a) => (a ? `: ${e(a.typeAnnotation)}` : '');
const typeArgs = (t) => (t && t.params.length ? `<${list(t.params)}>` : '');

/** TypeScript keeps a numeric literal's source text unless it has a `_` separator; then it prints the value. */
function numberText(raw) {
	if (raw.endsWith('n') && !/^0[xX]/.test(raw)) {
		const s = raw.slice(0, -1).replace(/_/g, '');
		return `${/^0[bBoO]/.test(s) ? BigInt(s).toString() : s}n`;
	}
	if (raw.endsWith('n')) return `0x${raw.slice(2, -1).replace(/_/g, '').toLowerCase()}n`;
	return raw.includes('_') ? String(Number(raw.replace(/_/g, ''))) : raw;
}

/** Does the source have a comma between the last element and the closing token at `close`? */
function trailingComma(lastEnd, close) {
	const at = skipTrivia(S, lastEnd);
	return at < close && S.text[at] === ',';
}

/** Words in a source range that TypeScript parses as modifiers, with decorators, in source order. */
const MODIFIERS = new Set(['export', 'default', 'declare', 'abstract', 'async', 'public', 'private', 'protected', 'static', 'readonly', 'override', 'accessor', 'const', 'in', 'out']);
function modifiers(node, from, to, { decorators = true } = {}) {
	const items = [];
	// The old printer wrote a line break BEFORE each run of decorators (its
	// decorator list is multi-line), so a decorated first parameter prints as
	// `( @Inject() x`. Elsewhere that break meets other whitespace or the trim.
	if (decorators) for (const d of node.decorators ?? []) items.push([d.start, ` @${e(d.expression)}`]);
	const skip = (node.decorators ?? []).map((d) => [d.start, d.end]);
	let pos = from;
	while (pos < to) {
		pos = skipTrivia(S, pos);
		if (pos >= to) break;
		const inDecorator = skip.find(([s, en]) => pos >= s && pos < en);
		if (inDecorator) {
			pos = inDecorator[1];
			continue;
		}
		const m = /^[A-Za-z_$][\w$]*/.exec(S.text.slice(pos, to));
		if (m) {
			if (MODIFIERS.has(m[0])) items.push([pos, m[0]]);
			pos += m[0].length;
		} else pos++;
	}
	return items
		.sort((a, b) => a[0] - b[0])
		.map(([, t]) => `${t} `)
		.join('');
}

/** A parameter in the old parser's shape: modifiers, `...`, name, `?`, type, default. */
function param(p) {
	let node = p;
	let mods = null;
	if (node.type === 'TSParameterProperty') {
		mods = node;
		node = node.parameter;
	}
	let init = null;
	if (node.type === 'AssignmentPattern') {
		init = node.right;
		node = node.left;
	}
	let rest = false;
	let type = node.typeAnnotation;
	let optional = node.optional;
	if (node.type === 'RestElement') {
		rest = true;
		type = node.typeAnnotation ?? node.argument.typeAnnotation;
		optional = node.optional || node.argument.optional;
		node = node.argument;
	}
	return { outer: p, mods, decorated: mods ?? (p.decorators?.length ? p : node.decorators?.length ? node : null), name: node, rest, optional, type, init };
}

function printParam(p) {
	const q = param(p);
	const head = q.decorated ? modifiers(q.decorated, q.decorated.start, q.rest ? q.outer.start : q.name.start) : '';
	return `${head}${q.rest ? '...' : ''}${e(q.name)}${q.optional ? '?' : ''}${anno(q.type)}${q.init ? ` = ${e(q.init)}` : ''}`;
}

function typeParams(t, { arrow = false } = {}) {
	if (!t || !t.params.length) return '';
	const comma = arrow && trailingComma(t.params.at(-1).end, t.end) ? ',' : '';
	return `<${list(t.params)}${comma}>`;
}

/** `<T>(a: A, b?): R`, the head TypeScript prints for every signature. */
function signature(f) {
	return `${typeParams(f.typeParameters)}(${f.params.map(printParam).join(', ')})${anno(f.returnType)}`;
}

function heritageOf(c) {
	const out = [];
	if (c.superClass) out.push({ type: '#Extends', start: c.superClass.start, cls: c });
	if (c.implements?.length) out.push({ type: '#Implements', start: c.implements[0].start, cls: c });
	return out.sort((a, b) => a.start - b.start);
}

/**
 * A class body's members, with the `;` the old parser kept as members of their
 * own (`m() {};`) put back: ESTree drops them, and the old text printed each.
 */
function classMembers(c, sf) {
	const saved = S;
	S = sf;
	try {
		const out = [];
		const body = c.body;
		let pos = body.start + 1;
		const scan = (to) => {
			for (;;) {
				pos = skipTrivia(S, pos);
				if (pos >= to || S.text[pos] !== ';') return;
				out.push({ type: '#Semicolon', start: pos, end: pos + 1 });
				pos++;
			}
		};
		for (const m of body.body) {
			scan(m.start);
			out.push(m);
			pos = m.end;
		}
		scan(body.end - 1);
		return out;
	} finally {
		S = saved;
	}
}

function classText(c) {
	const kw = classKeyword(c);
	const mods = modifiers(c, exportStart(c), kw);
	const members = classMembers(c, S).map(e);
	return `${mods}class${c.id ? ` ${e(c.id)}` : ''}${typeParams(c.typeParameters)}${heritageOf(c)
		.map((h) => ` ${e(h)}`)
		.join('')} {${members.length ? ` ${members.join(' ')}` : ''} }`;
}

/**
 * The offset of the first token at or after `from` that is `word` (or, with
 * `word` null, the character `ch`), stepping over comments, decorators and
 * other words. A missing token gives `fallback`.
 */
function tokenAt(node, from, { word = null, ch = null, fallback }) {
	const decorators = (node.decorators ?? []).map((d) => [d.start, d.end]);
	let pos = from;
	while (pos < node.end) {
		pos = skipTrivia(S, pos);
		const inDecorator = decorators.find(([s, en]) => pos >= s && pos < en);
		if (inDecorator) {
			pos = inDecorator[1];
			continue;
		}
		if (ch !== null && S.text[pos] === ch) return pos;
		const m = /^[A-Za-z_$][\w$]*/.exec(S.text.slice(pos, pos + 40));
		if (m) {
			if (m[0] === word) return pos;
			pos += m[0].length;
		} else pos++;
	}
	return fallback;
}

/** Where the `class` keyword sits. */
function classKeyword(c) {
	return tokenAt(c, exportStart(c), { word: 'class', fallback: c.start });
}

function exportStart(n) {
	const p = n.parent;
	const from = p && (p.type === 'ExportNamedDeclaration' || p.type === 'ExportDefaultDeclaration') && p.declaration === n ? Math.min(p.start, n.start) : n.start;
	return Math.min(from, n.decorators?.[0]?.start ?? from);
}

function block(b) {
	return b.body.length ? `{ ${list(b.body, ' ')} }` : '{ }';
}

function functionText(f, keywordless = false) {
	const kw = keywordless ? '' : `function${f.generator ? '*' : ''} `;
	const mods = f.type === 'FunctionExpression' ? (f.async ? 'async ' : '') : modifiers(f, exportStart(f), tokenAt(f, exportStart(f), { word: 'function', fallback: f.start }));
	return `${mods}${kw}${f.id ? e(f.id) : ''}${signature(f)}${f.body ? ` ${block(f.body)}` : ';'}`;
}

function key(n) {
	return n.computed ? `[${e(n.key)}]` : e(n.key);
}

function arrayLiteral(n, elements) {
	if (!elements.length) return '[]';
	const close = n.end - 1;
	const comma = trailingComma(elementEnd(elements, elements.length - 1, n), close);
	const multiLine = !sameLine(n.start, skipTrivia(S, n.start + 1));
	const first = elements[0] ? elements[0].start : skipTrivia(S, n.start + 1);
	const lead = multiLine || !sameLine(n.start, first) ? ' ' : '';
	const tail = multiLine || !sameLine(n.end, elementEnd(elements, elements.length - 1, n)) ? ' ' : '';
	return `[${lead}${elements.map((x) => (x ? e(x) : '')).join(', ')}${comma ? ',' : ''}${tail}]`;
}

/** The end of element i of an array literal; a hole ends at the comma before it. */
function elementEnd(elements, i, n) {
	if (elements[i]) return elements[i].end;
	let pos = i > 0 ? elementEnd(elements, i - 1, n) : n.start + 1;
	if (i > 0) pos = skipTrivia(S, pos) + 1;
	return pos;
}

/** Is this array or object pattern an assignment target (an array LITERAL to the old parser)? */
function isAssignmentTarget(n) {
	let c = n;
	for (let p = c.parent; p; c = p, p = p.parent) {
		if (p.type === 'AssignmentExpression') return p.left === c;
		if (p.type === 'ForInStatement' || p.type === 'ForOfStatement') return p.left === c;
		if (p.type === 'ArrayPattern' || p.type === 'ObjectPattern' || p.type === 'RestElement') continue;
		if (p.type === 'Property' && p.parent?.type === 'ObjectPattern') continue;
		if (p.type === 'AssignmentPattern' && p.left === c) continue;
		return false;
	}
	return false;
}

function objectLike(n, props) {
	if (!props.length) return '{}';
	const comma = trailingComma(props.at(-1).end, n.end - 1) ? ',' : '';
	return `{ ${list(props)}${comma} }`;
}

/** A member access, with the line breaks the old printer kept around its dot. */
function member(n) {
	const obj = e(n.object);
	if (n.computed) return `${obj}${n.optional ? '?.' : ''}[${e(n.property)}]`;
	const dot = skipTrivia(S, n.object.end);
	const dotEnd = dot + (n.optional ? 2 : 1);
	const before = !sameLine(n.object.end, dot);
	const after = !sameLine(dotEnd, n.property.start);
	let dotdot = '';
	if (!n.optional && !before && n.object.type === 'Literal' && typeof n.object.value === 'number') {
		const text = numberText(src(n.object));
		if (!/^0[xXbBoO]/.test(src(n.object)) && !/[.eE]/.test(text)) dotdot = '.';
	}
	return `${obj}${before ? ' ' : ''}${dotdot}${n.optional ? '?.' : '.'}${after ? ' ' : ''}${e(n.property)}`;
}

/**
 * An identifier as written: the old printer took its text from the source, so
 * `\u0275x` stays escaped. (The node's span can run on over a type
 * annotation, so the token is read from its start.)
 */
const IDENTIFIER_TOKEN = /^#?(?:[\p{ID_Continue}$\u200c\u200d]|\\u\{[0-9a-fA-F]+\}|\\u[0-9a-fA-F]{4})+/u;
function identifierText(n) {
	const name = n.type === 'PrivateIdentifier' ? `#${n.name}` : n.name;
	if (S.text.startsWith(name, n.start)) return name;
	return IDENTIFIER_TOKEN.exec(S.text.slice(n.start, n.start + 4 * name.length + 8))?.[0] ?? name;
}

const KEYWORD_TYPES = {
	TSAnyKeyword: 'any',
	TSUnknownKeyword: 'unknown',
	TSNumberKeyword: 'number',
	TSStringKeyword: 'string',
	TSBooleanKeyword: 'boolean',
	TSBigIntKeyword: 'bigint',
	TSSymbolKeyword: 'symbol',
	TSObjectKeyword: 'object',
	TSNeverKeyword: 'never',
	TSVoidKeyword: 'void',
	TSUndefinedKeyword: 'undefined',
	TSNullKeyword: 'null',
	TSIntrinsicKeyword: 'intrinsic',
	TSThisType: 'this',
};


/**
 * Is `n` written where an assignment writes (`x = …`, `x++`, `for (x of …)`,
 * or inside a destructuring assignment)? oxc drops the parentheses around a
 * node there (`(x as T) = v` gives no ParenthesizedExpression), while the old
 * parser kept them and the old printer printed them.
 */
function isWriteTarget(n) {
	const p = n.parent;
	if (!p) return false;
	if (p.type === 'AssignmentExpression' || p.type === 'ForInStatement' || p.type === 'ForOfStatement') return p.left === n;
	if (p.type === 'UpdateExpression') return true;
	if (p.type === 'ArrayPattern' || p.type === 'RestElement' || (p.type === 'AssignmentPattern' && p.left === n) || (p.type === 'Property' && p.value === n && p.parent?.type === 'ObjectPattern')) {
		return isAssignmentTarget(p.type === 'Property' ? p.parent : p);
	}
	return false;
}

/** How many `( … )` pairs the source wraps around `n` that the tree does not hold. */
function droppedParens(n) {
	let k = 0;
	let before = n.start;
	let after = n.end;
	for (;;) {
		const open = fullStartOf(S, before) - 1;
		const close = skipTrivia(S, after);
		if (open < 0 || S.text[open] !== '(' || S.text[close] !== ')') return k;
		k++;
		before = open;
		after = close + 1;
	}
}

function e(n) {
	if (n == null) return '';
	const out = emit(n);
	if (!isWriteTarget(n)) return out;
	const k = droppedParens(n);
	return `${'('.repeat(k)}${out}${')'.repeat(k)}`;
}

function emit(n) {
	if (KEYWORD_TYPES[n.type]) return KEYWORD_TYPES[n.type];
	switch (n.type) {
		// ------------------------------------------------------ names, literals
		case 'Identifier':
		case 'PrivateIdentifier':
			return identifierText(n);
		case 'JSXIdentifier':
			return n.name;
		case 'Literal':
			if (typeof n.value === 'number' || typeof n.value === 'bigint' || (n.bigint !== undefined && n.bigint !== null)) return numberText(src(n));
			return src(n);
		case 'TemplateLiteral':
			return n.quasis.map((q, i) => src(q) + (i < n.expressions.length ? e(n.expressions[i]) : '')).join('');
		case 'TemplateElement':
			return src(n);
		case 'ThisExpression':
			return 'this';
		case 'Super':
			return 'super';
		// ----------------------------------------------------------- statements
		case 'BlockStatement':
		case 'StaticBlock':
			return n.type === 'StaticBlock' ? `static ${block(n)}` : block(n);
		case 'EmptyStatement':
			return ';';
		case 'ExpressionStatement':
			return `${e(n.expression)};`;
		case 'DebuggerStatement':
			return 'debugger;';
		case 'ReturnStatement':
			return `return${n.argument ? ` ${e(n.argument)}` : ''};`;
		case 'ThrowStatement':
			return `throw ${e(n.argument)};`;
		case 'BreakStatement':
		case 'ContinueStatement':
			return `${n.type === 'BreakStatement' ? 'break' : 'continue'}${n.label ? ` ${e(n.label)}` : ''};`;
		case 'LabeledStatement':
			return `${e(n.label)}: ${e(n.body)}`;
		case 'IfStatement':
			return `if (${e(n.test)}) ${e(n.consequent)}${n.alternate ? ` else ${e(n.alternate)}` : ''}`;
		case 'WhileStatement':
			return `while (${e(n.test)}) ${e(n.body)}`;
		case 'DoWhileStatement':
			return `do ${e(n.body)} while (${e(n.test)});`;
		case 'WithStatement':
			return `with (${e(n.object)}) ${e(n.body)}`;
		case 'ForStatement':
			return `for (${e(n.init)};${n.test ? ` ${e(n.test)}` : ''};${n.update ? ` ${e(n.update)}` : ''}) ${e(n.body)}`;
		case 'ForInStatement':
			return `for (${e(n.left)} in ${e(n.right)}) ${e(n.body)}`;
		case 'ForOfStatement':
			return `for ${n.await ? 'await ' : ''}(${e(n.left)} of ${e(n.right)}) ${e(n.body)}`;
		case 'SwitchStatement':
			return `switch (${e(n.discriminant)}) ${n.cases.length ? `{ ${list(n.cases, ' ')} }` : '{ }'}`;
		case 'SwitchCase':
			return `${n.test ? `case ${e(n.test)}` : 'default'}:${n.consequent.length ? ` ${list(n.consequent, ' ')}` : ''}`;
		case 'TryStatement':
			return `try ${e(n.block)}${n.handler ? ` ${e(n.handler)}` : ''}${n.finalizer ? ` finally ${e(n.finalizer)}` : ''}`;
		case 'CatchClause':
			return `catch ${n.param ? `(${e(n.param)}${anno(n.param.typeAnnotation)}) ` : ''}${e(n.body)}`;
		case 'VariableDeclaration': {
			const text = `${n.kind} ${list(n.declarations)}`;
			const p = n.parent;
			const inHead = p && STATEMENT_PARENTS.has(p.type) && (p.init === n || p.left === n);
			return inHead ? text : `${text};`;
		}
		case 'VariableDeclarator':
			return `${e(n.id)}${n.definite ? '!' : ''}${anno(n.id.typeAnnotation)}${n.init ? ` = ${e(n.init)}` : ''}`;
		case 'FunctionDeclaration':
		case 'TSDeclareFunction':
			return functionText(n);
		case 'ClassDeclaration':
		case 'ClassExpression':
			return classText(n);
		case '#Extends':
			return `extends ${e(n.cls.superClass)}${typeArgs(n.cls.superTypeArguments)}`;
		case '#Implements':
			return `implements ${list(n.cls.implements)}`;
		case 'TSClassImplements':
		case 'TSInterfaceHeritage':
			return `${e(n.expression)}${typeArgs(n.typeArguments)}`;
		case '#Semicolon':
			return ';';
		case 'TSTypeAliasDeclaration':
			return `${modifiers(n, exportStart(n), n.id.start)}type ${e(n.id)}${typeParams(n.typeParameters)} = ${e(n.typeAnnotation)};`;
		case 'TSInterfaceDeclaration':
			return `${modifiers(n, exportStart(n), n.id.start)}interface ${e(n.id)}${typeParams(n.typeParameters)}${n.extends?.length ? ` extends ${list(n.extends)}` : ''} ${n.body.body.length ? `{ ${list(n.body.body, ' ')} }` : '{ }'}`;
		case 'TSEnumDeclaration': {
			const members = n.body?.members ?? n.members;
			return `${modifiers(n, exportStart(n), n.id.start)}enum ${e(n.id)} ${members.length ? `{ ${list(members)} }` : '{ }'}`;
		}
		case 'TSEnumMember':
			return `${n.computed ? `[${e(n.id)}]` : e(n.id)}${n.initializer ? ` = ${e(n.initializer)}` : ''}`;
		// ---------------------------------------------------------- class parts
		case 'MethodDefinition':
		case 'TSAbstractMethodDefinition': {
			const f = n.value;
			const mods = modifiers(n, n.start, n.key.start);
			if (n.kind === 'constructor') return `${mods}constructor${signature(f)}${f.body ? ` ${block(f.body)}` : ';'}`;
			const acc = n.kind === 'get' ? 'get ' : n.kind === 'set' ? 'set ' : '';
			return `${mods}${acc}${f.generator ? '*' : ''}${key(n)}${n.optional ? '?' : ''}${signature(f)}${f.body ? ` ${block(f.body)}` : ';'}`;
		}
		case 'PropertyDefinition':
		case 'TSAbstractPropertyDefinition':
		case 'AccessorProperty':
		case 'TSAbstractAccessorProperty':
			return `${modifiers(n, n.start, n.key.start)}${key(n)}${n.optional ? '?' : ''}${n.definite ? '!' : ''}${anno(n.typeAnnotation)}${n.value ? ` = ${e(n.value)}` : ''};`;
		case 'TSIndexSignature':
			return `${modifiers(n, n.start, n.parameters[0]?.start ?? n.end)}[${n.parameters.map(printParam).join(', ')}]${anno(n.typeAnnotation)};`;
		case 'Decorator':
			return `@${e(n.expression)}`;
		// ---------------------------------------------------------- expressions
		case 'ParenthesizedExpression':
			return `(${e(n.expression)})`;
		case 'ArrayExpression':
			return arrayLiteral(n, n.elements);
		case 'ArrayPattern':
			if (isAssignmentTarget(n)) return arrayLiteral(n, n.elements);
			return n.elements.length ? `[${n.elements.map((x) => (x ? e(x) : '')).join(', ')}${trailingComma(elementEnd(n.elements, n.elements.length - 1, n), n.end - 1) ? ',' : ''}]` : '[]';
		case 'ObjectExpression':
		case 'ObjectPattern':
			return objectLike(n, n.properties);
		case 'Property': {
			if (n.kind === 'get' || n.kind === 'set') return `${n.kind} ${key(n)}${signature(n.value)} ${block(n.value.body)}`;
			if (n.method) return `${n.value.async ? 'async ' : ''}${n.value.generator ? '*' : ''}${key(n)}${signature(n.value)} ${block(n.value.body)}`;
			if (n.shorthand) return e(n.value);
			return `${key(n)}: ${e(n.value)}`;
		}
		case 'SpreadElement':
		case 'RestElement':
			return `...${e(n.argument)}`;
		case 'AssignmentPattern':
			return `${e(n.left)} = ${e(n.right)}`;
		case 'ArrowFunctionExpression': {
			const p = n.params[0];
			const simple = !n.async && !n.typeParameters && !n.returnType && n.params.length === 1 && p.type === 'Identifier' && !p.typeAnnotation && !p.optional && !p.decorators?.length && p.start === n.start;
			const head = simple ? e(p) : `${typeParams(n.typeParameters, { arrow: true })}(${n.params.map(printParam).join(', ')})${anno(n.returnType)}`;
			return `${n.async ? 'async ' : ''}${head} => ${n.body.type === 'BlockStatement' ? block(n.body) : e(n.body)}`;
		}
		case 'FunctionExpression':
			return functionText(n);
		case 'CallExpression':
			return `${e(n.callee)}${n.optional ? '?.' : ''}${typeArgs(n.typeArguments)}(${list(n.arguments)})`;
		case 'NewExpression': {
			const head = `new ${e(n.callee)}${typeArgs(n.typeArguments)}`;
			const after = n.typeArguments ? n.typeArguments.end : n.callee.end;
			return n.end > after ? `${head}(${list(n.arguments)})` : head;
		}
		case 'ImportExpression':
			return `import(${e(n.source)}${n.options ? `, ${e(n.options)}` : ''})`;
		case 'MetaProperty':
			return `${e(n.meta)}.${e(n.property)}`;
		case 'MemberExpression':
			return member(n);
		case 'ChainExpression':
			return e(n.expression);
		case 'TaggedTemplateExpression':
			return `${e(n.tag)}${typeArgs(n.typeArguments)} ${e(n.quasi)}`;
		case 'UnaryExpression': {
			if (n.operator === 'typeof' || n.operator === 'void' || n.operator === 'delete') return `${n.operator} ${e(n.argument)}`;
			const a = n.argument;
			const op = n.operator;
			const inner = a.type === 'UnaryExpression' ? a.operator : a.type === 'UpdateExpression' && a.prefix ? a.operator : null;
			const space = (op === '+' && (inner === '+' || inner === '++')) || (op === '-' && (inner === '-' || inner === '--'));
			return `${op}${space ? ' ' : ''}${e(a)}`;
		}
		case 'UpdateExpression':
			return n.prefix ? `${n.operator}${e(n.argument)}` : `${e(n.argument)}${n.operator}`;
		case 'AwaitExpression':
			return `await ${e(n.argument)}`;
		case 'YieldExpression':
			return `yield${n.delegate ? '*' : ''}${n.argument ? ` ${e(n.argument)}` : ''}`;
		case 'BinaryExpression':
		case 'LogicalExpression':
		case 'AssignmentExpression':
			return `${e(n.left)} ${n.operator} ${e(n.right)}`;
		case 'SequenceExpression':
			return n.expressions
				.map((x, i) => {
					if (i === 0) return e(x);
					const prevEnd = n.expressions[i - 1].end;
					return `${sameLine(prevEnd, skipTrivia(S, prevEnd)) ? '' : ' '}, ${e(x)}`;
				})
				.join('');
		case 'ConditionalExpression':
			return `${e(n.test)} ? ${e(n.consequent)} : ${e(n.alternate)}`;
		case 'TSAsExpression':
			return `${e(n.expression)} as ${e(n.typeAnnotation)}`;
		case 'TSSatisfiesExpression':
			return `${e(n.expression)} satisfies ${e(n.typeAnnotation)}`;
		case 'TSNonNullExpression':
			return `${e(n.expression)}!`;
		case 'TSTypeAssertion':
			return `<${e(n.typeAnnotation)}>${e(n.expression)}`;
		case 'TSInstantiationExpression':
			return `${e(n.expression)}${typeArgs(n.typeArguments)}`;
		// ------------------------------------------------------------------ JSX
		case 'JSXElement': {
			const o = n.openingElement;
			const tag = `${e(o.name)}${typeArgs(o.typeArguments)}`;
			if (o.selfClosing) return `<${tag} ${list(o.attributes, ' ')}/>`;
			return `<${tag}${o.attributes.length ? ` ${list(o.attributes, ' ')}` : ''}>${n.children.map(e).join('')}</${e(n.closingElement.name)}>`;
		}
		case 'JSXFragment':
			return `<>${n.children.map(e).join('')}</>`;
		case 'JSXText':
			return src(n);
		case 'JSXExpressionContainer':
			return n.expression.type === 'JSXEmptyExpression' ? '' : `{${e(n.expression)}}`;
		case 'JSXSpreadChild':
			return `{...${e(n.expression)}}`;
		case 'JSXAttribute':
			return `${e(n.name)}${n.value ? `=${e(n.value)}` : ''}`;
		case 'JSXSpreadAttribute':
			return `{...${e(n.argument)}}`;
		case 'JSXNamespacedName':
			return `${e(n.namespace)}:${e(n.name)}`;
		case 'JSXMemberExpression':
			return `${e(n.object)}.${e(n.property)}`;
		// ---------------------------------------------------------------- types
		case 'TSTypeAnnotation':
			return e(n.typeAnnotation);
		case 'TSTypeReference':
			return `${e(n.typeName)}${typeArgs(n.typeArguments)}`;
		case 'TSQualifiedName':
			return `${e(n.left)}.${e(n.right)}`;
		case 'TSTypeParameter':
			return `${modifiers(n, n.start, n.name.start)}${e(n.name)}${n.constraint ? ` extends ${e(n.constraint)}` : ''}${n.default ? ` = ${e(n.default)}` : ''}`;
		case 'TSArrayType':
			return `${e(n.elementType)}[]`;
		case 'TSIndexedAccessType':
			return `${e(n.objectType)}[${e(n.indexType)}]`;
		case 'TSTupleType':
			return n.elementTypes.length ? `[ ${list(n.elementTypes)} ]` : '[ ]';
		case 'TSNamedTupleMember':
			return `${e(n.label)}${n.optional ? '?' : ''}: ${e(n.elementType)}`;
		case 'TSOptionalType':
			return `${e(n.typeAnnotation)}?`;
		case 'TSRestType':
			return `...${e(n.typeAnnotation)}`;
		case 'TSUnionType':
			return list(n.types, ' | ');
		case 'TSIntersectionType':
			return list(n.types, ' & ');
		case 'TSFunctionType':
			return `${typeParams(n.typeParameters)}(${n.params.map(printParam).join(', ')}) => ${e(n.returnType)}`;
		case 'TSConstructorType':
			return `${n.abstract ? 'abstract ' : ''}new ${typeParams(n.typeParameters)}(${n.params.map(printParam).join(', ')}) => ${e(n.returnType)}`;
		case 'TSTypeLiteral':
			return n.members.length ? `{ ${list(n.members, ' ')} }` : '{}';
		case 'TSPropertySignature':
			return `${n.readonly ? 'readonly ' : ''}${key(n)}${n.optional ? '?' : ''}${anno(n.typeAnnotation)};`;
		case 'TSMethodSignature': {
			const acc = n.kind === 'get' ? 'get ' : n.kind === 'set' ? 'set ' : '';
			return `${acc}${key(n)}${n.optional ? '?' : ''}${signature(n)};`;
		}
		case 'TSCallSignatureDeclaration':
			return `${signature(n)};`;
		case 'TSConstructSignatureDeclaration':
			return `new ${signature(n)};`;
		case 'TSTypeQuery':
			if (n.exprName.type === 'TSImportType') return `typeof ${e(n.exprName)}${typeArgs(n.typeArguments)}`;
			return `typeof ${e(n.exprName)}${typeArgs(n.typeArguments)}`;
		case 'TSImportType':
			return `import(${e(n.source ?? n.argument)}${n.options ? `, ${e(n.options)}` : ''})${n.qualifier ? `.${e(n.qualifier)}` : ''}${typeArgs(n.typeArguments)}`;
		case 'TSTypeOperator':
			return `${n.operator} ${e(n.typeAnnotation)}`;
		case 'TSMappedType': {
			const ro = n.readonly === true ? 'readonly ' : n.readonly === '+' ? '+readonly ' : n.readonly === '-' ? '-readonly ' : '';
			const opt = n.optional === true ? '?' : n.optional === '+' ? '+?' : n.optional === '-' ? '-?' : '';
			const k = n.key ?? n.typeParameter?.name;
			const c = n.constraint ?? n.typeParameter?.constraint;
			return `{ ${ro}[${e(k)} in ${e(c)}${n.nameType ? ` as ${e(n.nameType)}` : ''}]${opt}: ${e(n.typeAnnotation)}; }`;
		}
		case 'TSConditionalType':
			return `${e(n.checkType)} extends ${e(n.extendsType)} ? ${e(n.trueType)} : ${e(n.falseType)}`;
		case 'TSInferType':
			return `infer ${e(n.typeParameter)}`;
		case 'TSParenthesizedType':
			return `(${e(n.typeAnnotation)})`;
		case 'TSLiteralType':
			return e(n.literal);
		case 'TSTemplateLiteralType':
			return n.quasis.map((q, i) => src(q) + (i < n.types.length ? e(n.types[i]) : '')).join('');
		case 'TSTypePredicate':
			return `${n.asserts ? 'asserts ' : ''}${e(n.parameterName)}${n.typeAnnotation ? ` is ${e(n.typeAnnotation)}` : ''}`;
		case 'TSTypeParameterInstantiation':
			return typeArgs(n);
		case 'TSParameterProperty':
			return printParam(n);
		default:
			throw new UnprintableNode(`no printer rule for a ${n.type} node (at offset ${n.start} of ${S.rel})`);
	}
}
