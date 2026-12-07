// file start, two trailing spaces  
// and a trailing tab	
export function first(a: number) { return a + 1; }

// above a declaration 	 
export const second = (b: number) => b * 2;

/** JSDoc, then a line comment with trailing spaces. */
// between JSDoc and declaration   
export function third() { return 3; }

/* a block comment */ // after it on one line	
export class Fourth { run() { return 4; } }

/* a block comment */
// on the next line 	
export type Fifth = { n: number };

export interface Sixth {
	// inside a body, trailing tab	
	m(): void;
}

function seventh() { // trailing on an open brace  
	return 7;
}
export { seventh };

// a line comment before a JSDoc 	
/** Tagged: see @example below, and {@link first}. */
export function eighth() { return 8; }

/** Tagged after: @see first. */
// then a line comment  
export function ninth() { return 9; }

export function tenth(a: number, b: number) {
	return ( // a note in the parens 	
		a + b
	);
}
