import * as React from 'react';
export const App = <T,>({ items }: { items: T[] }) => (
	<div className="x" data-a={1} {...rest} aria-hidden>
		text &amp; more
		{items.map((i) => <Item key={String(i)} item={i} />)}
		{/* a comment */}
		{}
		<svg:rect xlink:href="#a" />
		<a.b.c>{' '}</a.b.c>
		<>
			<Frag />
		</>
		{...children}
	</div>
);
export function Generic<P>(props: P) { return <Comp<P> {...props}></Comp>; }
