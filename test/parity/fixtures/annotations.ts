/** Copy of the other one. @mirrors ./functions#over */
export function over(a: any) { return a; }

/**
 * @mirrors ./functions#over
 */
export const viaConst = function (a: any) { return a; };

// @mirrors ./functions#walk
export const one = 1, two = 2;

/* @mirrors ./classes */
export const malformed = 3;

const s = '@mirrors ./not#comment';
/** {@link x} @mirrors ./functions#over */
export function linked(a: any) { return a; }
try {} catch (e) {}
for (const /** @mirrors ./x#y */ item of []) {}
