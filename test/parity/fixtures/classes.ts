// Classes, members, modifiers and decorators, in the order and spacing a
// careless author might write them.
import { Inject } from './di';
import type { Plan } from './plan';

/** @mirrors ./other#Base */
@sealed
export abstract class Base<T extends object = {}> extends Parent<T> implements A, B.C<T> {
	@observable static readonly count?: number = 1_000;
	declare field: string;
	accessor auto = 0x1_0;
	#secret = 0b1010n;
	private static override async *gen(this: Base<T>, ...rest: T[]): AsyncGenerator<T> { yield* rest; };
	;
	[key: string]: unknown;
	static { Base.count = 2; }
	constructor(@Inject() private readonly dep: Dep, public x = 1, protected y?: string) { super(); }
	get value(): number { return this.#secret > 0n ? 1 : 0; }
	set value(v) { this.x = v; }
	abstract run(): void;
	overload(a: string): void;
	overload(a: number): void;
	overload(a: unknown) { return a as unknown as Plan; }
	#priv() { return #secret in this; }
	'quoted'() {}
	[Symbol.iterator]() {}
	42 = 'n';
}

export default class extends Base<{}> { run() {} }

class Empty {}
class Semi { m() {}; }
const expr = class Named<in out T> { static x = new Named; };
