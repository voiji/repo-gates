// The PARITY ORACLE for the oxc port: the drift gates' old TypeScript-compiler-API
// logic, kept as a test-only reference after the gates moved to oxc-parser.
//
// Each function here is a faithful copy of what payload/scripts/lib/ts-decls.mjs,
// check-mirrors.mjs and check-type-laundering.mjs computed with `typescript`
// before the port (kept byte for byte in test/fixtures/drift-typescript/), minus
// the process exits, run on the `typescript6` alias (npm:typescript@6.0.3). test/parity/compare.mjs runs it
// beside the new code and reports every difference.
import ts from 'typescript6';

const TS_EXTS = ['ts', 'tsx', 'mts', 'cts'];
const JS_EXTS = ['js', 'jsx', 'mjs', 'cjs'];
const JS_FAMILY = new RegExp(`\\.(?:${JS_EXTS.join('|')})$`);
export const TS_SOURCE = new RegExp(`\\.(?:${TS_EXTS.join('|')})$`);

function scriptKindOf(rel) {
	if (rel.endsWith('.tsx')) return ts.ScriptKind.TSX;
	if (JS_FAMILY.test(rel)) return ts.ScriptKind.JSX;
	return ts.ScriptKind.TS;
}

const printer = ts.createPrinter({ removeComments: true, omitTrailingSemicolon: false });

export const version = ts.version;

/** Parse; `errors` is the parse-diagnostic count and the first message. */
export function parse(rel, text) {
	const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, scriptKindOf(rel));
	const diagnostics = sf.parseDiagnostics ?? [];
	return {
		sf,
		errors: diagnostics.map((d) => ({
			line: d.start === undefined ? '?' : sf.getLineAndCharacterOfPosition(d.start).line + 1,
			message: ts.flattenDiagnosticMessageText(d.messageText, ' '),
		})),
	};
}

const print = (node, sf) => printer.printNode(ts.EmitHint.Unspecified, node, sf).replace(/\s+/g, ' ').trim();

function nameOf(node) {
	if (ts.isVariableDeclaration(node) || ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) {
		return node.name && ts.isIdentifier(node.name) ? node.name.text : null;
	}
	if (ts.isMethodDeclaration(node) || ts.isPropertyDeclaration(node)) {
		return ts.isIdentifier(node.name) ? node.name.text : null;
	}
	return null;
}

const paramOf = (p, sf) =>
	(p.dotDotDotToken ? '...' : '') +
	print(p.name, sf) +
	(p.questionToken ? '?' : '') +
	(p.initializer ? `=${print(p.initializer, sf)}` : '');

function bodyOf(node, sf) {
	const fn = ts.isVariableDeclaration(node) ? node.initializer : node;
	if (!fn) return null;
	if (ts.isFunctionLike(fn) && fn.body) {
		const isAsync = ts.getModifiers?.(fn)?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword);
		const params = fn.parameters.map((p) => paramOf(p, sf)).join(',');
		return `${isAsync ? 'async ' : ''}${fn.asteriskToken ? '*' : ''}(${params})=>${print(fn.body, sf)}`;
	}
	if (ts.isVariableDeclaration(node) && node.initializer) return print(node.initializer, sf);
	if (ts.isClassDeclaration(node)) {
		const heritage = (node.heritageClauses ?? []).map((h) => print(h, sf));
		return [...heritage, ...node.members.map((m) => print(m, sf))].join('\n');
	}
	return print(fn, sf);
}

/** check-test-clones.mjs's `isSubject`. */
function isSubject(node) {
	if (ts.isClassDeclaration(node) || ts.isFunctionDeclaration(node)) return true;
	return ts.isVariableDeclaration(node) && !!node.initializer && ts.isFunctionLike(node.initializer);
}

/** check-mirrors.mjs's `triviaStart`. */
function triviaStart(node) {
	if (
		ts.isVariableDeclaration(node) &&
		node.parent?.declarations?.length === 1 &&
		node.parent.parent &&
		ts.isVariableStatement(node.parent.parent)
	) {
		return node.parent.parent.pos;
	}
	return node.pos;
}

/** Every named declaration, in the old traversal order, with what each gate read off it. */
export function declarations(sf) {
	const out = [];
	const visit = (node) => {
		const name = nameOf(node);
		if (name) {
			const start = node.getStart(sf);
			out.push({
				name,
				start,
				line: sf.getLineAndCharacterOfPosition(start).line + 1,
				trivia: triviaStart(node),
				subject: isSubject(node),
				body: bodyOf(node, sf),
			});
		}
		ts.forEachChild(node, visit);
	};
	ts.forEachChild(sf, visit);
	return out;
}

/** The `tokenSpans` that check-mirrors.mjs used to have (removed with the port), as a predicate: is `pos` outside every token? */
export function commentTest(sf) {
	const spans = [];
	const walk = (node) => {
		const kids = node.getChildren(sf);
		if (kids.length === 0) {
			if (node.end > node.getStart(sf)) spans.push([node.getStart(sf), node.end]);
		} else for (const k of kids) walk(k);
	};
	walk(sf);
	return (pos) => !spans.some(([s, e]) => pos >= s && pos < e);
}

// ------------------------------------------------- check-type-laundering.mjs ---
const isLocalSpecifier = (s) => s.startsWith('.') || s.startsWith('$') || s === '@' || s.startsWith('@/');

function importTypeName(node) {
	if (!ts.isImportTypeNode(node)) return null;
	const arg = node.argument;
	if (!ts.isLiteralTypeNode(arg) || !ts.isStringLiteral(arg.literal)) return null;
	if (!isLocalSpecifier(arg.literal.text)) return null;
	let q = node.qualifier;
	if (!q) return `import('${arg.literal.text}')`;
	while (ts.isQualifiedName(q)) q = q.left;
	return q.text;
}

function targetTypeNames(node, out = new Set()) {
	if (!node) return out;
	if (ts.isTypeReferenceNode(node)) {
		let n = node.typeName;
		while (ts.isQualifiedName(n)) n = n.left;
		out.add(n.text);
		for (const arg of node.typeArguments ?? []) targetTypeNames(arg, out);
		return out;
	}
	if (ts.isTypeQueryNode(node)) {
		let n = node.exprName;
		while (ts.isQualifiedName(n)) n = n.left;
		out.add(n.text);
		for (const arg of node.typeArguments ?? []) targetTypeNames(arg, out);
		return out;
	}
	if (ts.isImportTypeNode(node)) {
		const n = importTypeName(node);
		if (n) out.add(n);
		for (const arg of node.typeArguments ?? []) targetTypeNames(arg, out);
		return out;
	}
	ts.forEachChild(node, (child) => {
		targetTypeNames(child, out);
	});
	return out;
}

function localTargetKey(node, local) {
	const hits = [...targetTypeNames(node)].filter((n) => local.has(n)).sort();
	if (hits.length === 0) return null;
	return hits.length === 1 ? hits[0] : `{${hits.join('|')}}`;
}

function projectLocalNames(sf) {
	const local = new Set();
	const visit = (node) => {
		if (
			ts.isInterfaceDeclaration(node) ||
			ts.isTypeAliasDeclaration(node) ||
			ts.isClassDeclaration(node) ||
			ts.isEnumDeclaration(node)
		) {
			if (node.name) local.add(node.name.text);
		}
		const imported = importTypeName(node);
		if (imported) local.add(imported);
		if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
			if (!isLocalSpecifier(node.moduleSpecifier.text)) return;
			const clause = node.importClause;
			if (!clause) return;
			if (clause.name) local.add(clause.name.text);
			const nb = clause.namedBindings;
			if (nb && ts.isNamedImports(nb)) for (const e of nb.elements) local.add(e.name.text);
			if (nb && ts.isNamespaceImport(nb)) local.add(nb.name.text);
		}
		ts.forEachChild(node, visit);
	};
	ts.forEachChild(sf, visit);
	return local;
}

/** One file's laundering: every chain, as `{ line, key }` (key null when not project-local). */
export function laundering(rel, text) {
	const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, scriptKindOf(rel));
	const local = projectLocalNames(sf);
	const chains = [];
	const visit = (node) => {
		if (
			ts.isAsExpression(node) &&
			ts.isAsExpression(node.expression) &&
			node.expression.type.kind === ts.SyntaxKind.UnknownKeyword
		) {
			chains.push({
				line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
				key: localTargetKey(node.type, local),
			});
		}
		ts.forEachChild(node, visit);
	};
	ts.forEachChild(sf, visit);
	return chains;
}
