#!/usr/bin/env node
export function over(a: string): string;
export function over(a: number): number;
export function over(a: any) { return a; }
declare function ambient<const T>(x: T): asserts x is NonNullable<T>;
export default function (x = 1, { a, b: [c, , d = 2] = [], ...rest } = {} as any) {}

export async function* walk(root, depth = 0) {
	for await (const x of root) yield x;
	for (let i = 0, j = 1; i < j; i++, j--) {}
	for (;;) break;
	for (const k in root) continue;
	outer: while (true) { do { break outer; } while (false) }
	switch (depth) { case 0: case 1: return; default: { throw new Error(`bad ${depth}`); } }
	try { await using h = open(); } catch { } finally { ; }
	try {} catch ({ message }: any) {}
	if (a) b(); else if (c) d(); else { e(); }
	if (x);
	with (obj) {}
	debugger;
}

const seq = () => (a, b
	, c);
const arrays = () => [
	1, 2,
];
const arrays2 = () => [1, 2
];
const arrays3 = () => [ , 1, , ];
const chain = () => foo
	.bar()
	?.baz
	.
	qux;
const nums = () => [1 .toString(), 1..toString(), 1_0 .x, 1e3, .5, 0XABn, 1_000n, 0o17n, -1, - -1, +(+1), + +x, -(-x), !--y];
const ops = (a, b) => a ?? b ?? ((a || b) && !a), z = a ||= b, w = a **= 2, q = typeof a === 'x' && void 0, r = delete a[b], s = a instanceof B, t = 'k' in a;
const misc = async <T,>(x: T): Promise<T> => { const y = await x; return y!; };
const generic = f<string>;
const meta = function () { return new.target; }, meta2 = () => [import.meta.url, import('./x', { with: { type: 'json' } }), tag`a${b}c`, tag<T>`x`, String.raw`\n`];
const regex = () => /a[/]b/gi.test('x') ? /\//.source : `${`${nested}`}`;
const obj = () => ({ a, b: 1, [c]: 2, ...d, get e() { return 1; }, set e(v) {}, async *f() {}, g() {}, 'h': 3, 4: 5, i: function () {}, j: function* named() {}, });
const objEmpty = () => ({});
const assign = () => { [a, b] = [b, a]; ({ a, b: { c } } = o); [ (x), ...y ] = z; (a as any) = 1; (b)++; ++(c); };
const casts = (x) => [x as const, x satisfies T, <T>x, x!, x as unknown as T, (x as unknown) as T];
const cls = () => new (class { x = 1; })();
const newNoArgs = () => new A;
const label = () => { l: for (;;) { continue l; } };
const json = () => JSON.parse('{}', (k, v) => v);
var a, b = 1, c;
let { x: renamed = 3 } = o;
using res = get();
export function spaced(x: number) { return `a${x+1}b${ g(x,2) }c${`${x*2}`}`; }
