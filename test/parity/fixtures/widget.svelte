<script lang="ts">
	/** @mirrors ./functions#over */
	export function over(a: any) { return a; }
	let count = $state(0);
	const inc = () => count++;
</script>

<!-- @mirrors ./types#t1 is markup, not script -->
<button onclick={inc}>{count}</button>

<script module>
	export const shared = { a: 1 };
</script>
