// Old-against-new parity for the drift gates' syntax layer.
//
//   node test/parity/compare.mjs <dir>... [--show N]
//
// For every file a drift gate would scan under each <dir> (git-tracked when the
// dir is a repository, else every file found), this compares what the old
// TypeScript-6 code (test/parity/ts6-oracle.mjs) and the new oxc code
// (payload/scripts/lib/ts-decls.mjs) compute:
//   verdict  whether the file parses (a parse error stops every gate)
//   decls    each named declaration: name, start, line, where its leading
//            trivia starts, whether test-clones compares it, its normalised body
//   comments for every `@` in the file, whether it sits in a comment
// and prints the totals and the first N differences of each kind. Exit 1 on
// any difference. `compareText` is the same comparison for one text, used by
// test/parity.test.js.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as oracle from './ts6-oracle.mjs';
import { blankOutsideScripts, bodyText, declarationsOf, inComment, isFunctionOrClass, leadingTriviaStart, lineOf, parseText, SCANNED, startOf } from '../../payload/scripts/lib/ts-decls.mjs';

const NOT_OURS = /^(?:reference|vendor|third_party)\//;

function body(node, sf) {
	try {
		return bodyText(node, sf);
	} catch (err) {
		return `UNPRINTABLE ${err.message}`;
	}
}

/**
 * Every difference between old and new for one file's text, as `{ kind, detail }`.
 * `tamper` rewrites each new body before the comparison: a fault for a test to
 * plant, so it can show the comparison reports one.
 */
export function compareText(rel, raw, { tamper = (b) => b } = {}) {
	const text = rel.endsWith('.svelte') ? blankOutsideScripts(raw) : raw;
	const diffs = [];
	const old = oracle.parse(rel, text);
	const sf = parseText(rel, text);
	const oldBad = old.errors.length > 0;
	const newBad = sf.errors.length > 0;
	if (oldBad !== newBad) {
		diffs.push({
			kind: 'verdict',
			detail: `${rel}: old ${oldBad ? `REFUSES (${old.errors[0].line}: ${old.errors[0].message})` : 'parses'}, new ${newBad ? `REFUSES (${sf.errors[0].message})` : 'parses'}`,
		});
		return diffs;
	}
	if (oldBad) return diffs;
	const before = oracle.declarations(old.sf);
	const after = declarationsOf(sf).map(({ name, node }) => {
		const start = startOf(node);
		return { name, start, line: lineOf(sf, start), trivia: leadingTriviaStart(sf, node), subject: isFunctionOrClass(node), body: tamper(body(node, sf)) };
	});
	const n = Math.max(before.length, after.length);
	for (let i = 0; i < n; i++) {
		const a = before[i];
		const b = after[i];
		if (!a || !b || a.name !== b.name || a.start !== b.start) {
			diffs.push({ kind: 'decls', detail: `${rel}: declaration ${i}: old ${a ? `${a.name}@${a.start}` : '(none)'}, new ${b ? `${b.name}@${b.start}` : '(none)'}` });
			break;
		}
		for (const f of ['line', 'trivia', 'subject']) {
			if (a[f] !== b[f]) diffs.push({ kind: f, detail: `${rel}:${a.line} ${a.name}: ${f} old ${a[f]}, new ${b[f]}` });
		}
		if (a.body !== b.body) diffs.push({ kind: 'body', detail: `${rel}:${a.line} ${a.name}\n    old: ${a.body}\n    new: ${b.body}` });
	}
	const oldComment = oracle.commentTest(old.sf);
	// Only an `@mirrors` occurrence is ever asked "in a comment?" by a gate, so
	// this compares what check-mirrors.mjs DOES with each one: count it as code,
	// pass it over as prose, or check it. Any other `@` that differs is reported
	// apart, as information.
	const ANNOTATION = /^@mirrors\s+(\S+?)#([A-Za-z_$][\w$]*)(?![\w$])/;
	const isTag = (at) => /^[\s*/<!#-]*$/.test(text.slice(text.lastIndexOf('\n', at - 1) + 1, at));
	const outcome = (comment, at) => {
		const complete = ANNOTATION.test(text.slice(at, at + 400));
		if (!comment) return complete ? 'counted as code' : 'ignored';
		return !complete && !isTag(at) ? 'ignored' : 'checked';
	};
	for (const m of text.matchAll(/@/g)) {
		const o = oldComment(m.index);
		const c = inComment(sf, m.index);
		if (o === c) continue;
		const line = text.slice(0, m.index).split('\n').length;
		const where = `${rel}:${line}: ${text.slice(m.index, m.index + 50).split('\n')[0]}`;
		if (!/^@mirrors(?![\w$])/.test(text.slice(m.index))) {
			diffs.push({ kind: 'info: other @, comment verdict differs', detail: where });
			continue;
		}
		const before = outcome(o, m.index);
		const after = outcome(c, m.index);
		diffs.push(
			before === after
				? { kind: 'info: @mirrors, comment verdict differs, outcome same', detail: `${where} (${after})` }
				: { kind: 'mirrors outcome', detail: `${where}: old ${before}, new ${after}` },
		);
	}
	return diffs;
}

function filesUnder(dir) {
	if (existsSync(join(dir, '.git'))) {
		return execFileSync('git', ['ls-files'], { cwd: dir, encoding: 'utf8', maxBuffer: 1 << 28 })
			.split('\n')
			.filter((f) => f && SCANNED.test(f) && !NOT_OURS.test(f) && existsSync(join(dir, f)));
	}
	const out = [];
	const walk = (d) => {
		for (const name of readdirSync(d)) {
			const p = join(d, name);
			const st = statSync(p);
			if (st.isDirectory()) walk(p);
			else if (SCANNED.test(name)) out.push(relative(dir, p));
		}
	};
	walk(dir);
	return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const args = process.argv.slice(2);
	const showAt = args.indexOf('--show');
	const show = showAt === -1 ? 5 : Number(args[showAt + 1]);
	const dirs = args.filter((a, i) => a !== '--show' && args[i - 1] !== '--show');
	const byKind = new Map();
	let files = 0;
	let refused = 0;
	for (const dir of dirs) {
		for (const rel of filesUnder(dir)) {
			const raw = readFileSync(join(dir, rel), 'utf8');
			files++;
			let diffs;
			try {
				diffs = compareText(rel, raw);
			} catch (err) {
				diffs = [{ kind: 'crash', detail: `${dir}/${rel}: ${err.stack.split('\n').slice(0, 3).join(' | ')}` }];
			}
			if (oracle.parse(rel, rel.endsWith('.svelte') ? blankOutsideScripts(raw) : raw).errors.length) refused++;
			for (const d of diffs) {
				if (!byKind.has(d.kind)) byKind.set(d.kind, []);
				byKind.get(d.kind).push(`${dir === '.' ? '' : `${dir}/`}${d.detail}`);
			}
		}
	}
	console.log(`files: ${files} (old parser refuses ${refused})`);
	for (const [kind, list] of byKind) {
		console.log(`\n${kind}: ${list.length}`);
		for (const d of list.slice(0, show)) console.log(`  ${d}`);
	}
	if (byKind.size === 0) console.log('no differences');
	process.exit([...byKind.keys()].some((k) => !k.startsWith('info')) ? 1 : 0);
}
