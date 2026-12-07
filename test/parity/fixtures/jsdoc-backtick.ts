/**
 * Mark a copy with `@mirrors ./functions#over` on its JSDoc.
 */
export function documented(a: any) { return a; }

/**
 * Mark a copy with `@mirrors ./functions#over` on its JSDoc.
 * @returns the argument
 */
export function documentedWithTag(a: any) { return a; }

/**
 * @param a the value; the form is `@mirrors ./functions#over`
 */
export function inTagComment(a: any) { return a; }

/**
 * Not a code span here: ` @mirrors ./functions#over` starts a tag.
 */
export function spaceInBackticks(a: any) { return a; }

/**
 * Example:
 * ```ts
 * `@mirrors ./functions#over`
 * ```
 * @mirrors ./functions#over
 */
export function exampleAndClaim(a: any) { return a; }

export function inBody(a: any) {
	/** `@mirrors ./functions#over` */
	return a;
}

class Holder {
	/** `@mirrors ./functions#over` */
	method(a: any) { return a; }

	/** `@mirrors ./functions#over` */ sameLine(a: any) { return a; }
}

f(
	/** `@mirrors ./functions#over` */
	1,
);

/** @type {`@mirrors ./functions#over`} */
export const typed = 1;

declare function f(a: any): void;
export { Holder };
