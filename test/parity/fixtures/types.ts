type Keys = keyof typeof obj;
export const t1 = () => {
	type Local<T> = { readonly [K in keyof T as `get${Capitalize<K & string>}`]-?: () => T[K] };
	type M2 = { +readonly [K in T]+?: X };
	type C<T> = T extends [infer H extends string, ...infer R] ? H : T extends (...a: any[]) => infer U ? U : never;
	type F = abstract new <T>(x?: number, ...r: string[]) => T;
	type G = (this: Window, x: number) => asserts x;
	type P = (x: unknown) => x is string;
	type Tup = [a: string, b?: number, ...c: boolean[]];
	type Tup2 = [string, number?, ...boolean[]];
	type E0 = [];
	type L = { a: string; b?(): void; readonly c: number; [k: string]: any; new (): L; (): void; get d(): string; set d(v: string) };
	type I = import('./x').A.B<C>;
	type Q = typeof import('./y');
	type U = | 'a' | 'b';
	type X = A & (B | C)[];
	type Y = unique symbol;
	type Z = readonly string[];
	type W = A['b'][number];
	type Lit = -1 | 1n | true | null | undefined | `x${number}y`;
	type O = {};
	interface Local2<T> extends Base<T>, Other { x: T; }
	interface Empty {}
	enum Color { Red = 1, Green = 'g', Blue }
	const enum Flags { A = 1 << 0, B = A | 2 }
	let v: Local<{ a: 1 }>;
	return v;
};
export let t2 = (a: string): a is 'x' => true;
