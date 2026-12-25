<!--
	A simple drawing of a phone browser with ListR open, and a ring around the
	browser's own menu button. Its job is to show that the button is in the
	browser, not in ListR. Decoration: the steps beside it say the same.
-->
<script lang="ts">
	import type { PhoneKind } from './phone-kind.ts';

	let { phone }: { phone: PhoneKind } = $props();

	// Chrome has its bar at the top, Safari on iPhone at the bottom.
	const barY = $derived(phone === 'android' ? 0 : 74);
	const pageY = $derived(phone === 'android' ? 46 : 0);
</script>

{#snippet dots(x: number, y: number, across: boolean)}
	{#each [-6, 0, 6] as step (step)}
		<circle cx={across ? x + step : x} cy={across ? y : y + step} r="2" />
	{/each}
{/snippet}

<svg viewBox="0 0 280 120" aria-hidden="true">
	<g class="page" transform="translate(0 {pageY})">
		<text x="16" y="29" class="title">ListR</text>
		<g class="faded">{@render dots(254, 24, false)}</g>
		<rect x="16" y="46" width="248" height="10" rx="5" class="line" />
	</g>
	<g transform="translate(0 {barY})">
		<rect width="280" height="46" class="bar" />
		<rect x="16" y="9" width="208" height="28" rx="14" class="address" />
		<text x="30" y="28" class="label">
			{phone === 'android' ? 'Chrome' : 'Safari'}: web address
		</text>
		<circle cx="254" cy="23" r="17" class="ring" />
		<g class="target">{@render dots(254, 23, phone === 'iphone')}</g>
	</g>
	<rect x="0.5" y="0.5" width="279" height="119" rx="10" class="frame" />
</svg>

<style>
	svg {
		display: block;
		width: 100%;
		max-width: 20rem;
		border-radius: 10px;
	}

	.page {
		fill: var(--text);
	}

	.title {
		font-size: 16px;
		font-weight: 600;
	}

	.faded {
		fill: var(--text-muted);
		opacity: 0.5;
	}

	.line,
	.bar {
		fill: var(--border);
	}

	.address {
		fill: var(--surface);
	}

	.label {
		fill: var(--text-muted);
		font-size: 13px;
	}

	.ring {
		fill: var(--surface);
		stroke: var(--primary);
		stroke-width: 3;
	}

	.target {
		fill: var(--primary);
	}

	.frame {
		fill: none;
		stroke: var(--control-border);
	}
</style>
