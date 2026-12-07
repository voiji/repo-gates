/** {@link over} @mirrors ./functions#over */
export function linkBefore(a: any) { return a; }

/** See @mirrors ./functions#over and {@link over}. */
export function linkAfter(a: any) { return a; }

/**
 * Write {@link over}, then `@mirrors ./functions#over`.
 * @returns the argument
 */
export function linkWithTag(a: any) { return a; }

/** {@link @mirrors ./functions#over} */
export function unnamedLink(a: any) { return a; }

/** {@link over @mirrors ./functions#over} */
export function namedLink(a: any) { return a; }

/** {@linkcode Over.method} and {@linkplain over|text} then {@mirrors ./functions#over} */
export function otherLinks(a: any) { return a; }

/**
 * @returns {@link over} and {@mirrors ./functions#over}
 */
export function returnsLink(a: any) { return a; }

/**
 * @param a see {@link over} and `@mirrors ./functions#over`
 */
export function paramLink(a: any) { return a; }

/**
 * @see {@link over} `@mirrors ./functions#over`
 * @author Someone <some@localhost> `@mirrors ./functions#over`
 */
export function seeAndAuthor(a: any) { return a; }

/**
 * @author Someone <some@localhost> @mirrors ./functions#over
 */
export function authorThenTag(a: any) { return a; }

/**
 * {@link over}
 * @mirrors ./functions#over
 */
export function linkThenClaim(a: any) { return a; }
