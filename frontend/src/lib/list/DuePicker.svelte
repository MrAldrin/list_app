<!--
	The date of an item and, once there is a date, its optional time. Each is a
	button that opens the phone's own picker: the real (native) field lies
	invisibly on top of the button's text, so a tap lands on the field. The text
	is always 2027-01-02 and 14:00; the picker follows the phone's settings.
	The × removes the time first, and then the date.
-->
<script lang="ts">
	import Icon from '#lib/ui/Icon.svelte';

	let {
		date = $bindable(),
		time = $bindable(),
		disabled
	}: {
		/** YYYY-MM-DD, or '' for no date. */
		date: string;
		/** HH:MM, or '' for no time. */
		time: string;
		disabled: boolean;
	} = $props();

	const id = $props.id();

	// A computer opens its picker only from a small icon in the field, which is
	// invisible here. Phones open it themselves.
	function openPicker(event: MouseEvent & { currentTarget: HTMLInputElement }) {
		if (!window.matchMedia('(pointer: fine)').matches) return;
		try {
			event.currentTarget.showPicker();
		} catch {
			// No picker in this browser: the field shows while it has focus.
		}
	}

	function clear() {
		if (time) time = '';
		else date = '';
	}
</script>

<div class="due" class:set={date}>
	<div class="pick">
		<span aria-hidden="true">
			{#if date}{date}{:else}<Icon name="event" />Date{/if}
		</span>
		<input
			{id}
			type="date"
			aria-label="Date"
			bind:value={date}
			{disabled}
			onclick={openPicker}
			onchange={() => {
				if (!date) time = '';
			}}
		/>
	</div>
	{#if date}
		<div class="pick time" class:empty={!time}>
			<span aria-hidden="true">{time || '+ Time'}</span>
			<input
				type="time"
				aria-label="Due time (optional)"
				bind:value={time}
				{disabled}
				onclick={openPicker}
			/>
		</div>
		<button
			type="button"
			aria-label={time ? 'Clear time' : 'Clear date'}
			{disabled}
			onclick={clear}
		>
			<Icon name="close" />
		</button>
	{/if}
</div>

<style>
	.due {
		flex: 1 0 auto;
		display: flex;
		min-height: var(--touch);
		border: 1px solid var(--border);
		border-radius: var(--radius);
		color: var(--primary);
	}

	.set {
		border-color: var(--primary);
		font-size: 0.875rem;
		font-weight: 600;
		font-variant-numeric: tabular-nums;
	}

	.pick {
		position: relative;
		flex: 1 0 auto;
		min-width: var(--touch);
		display: grid;
		place-items: center;
		padding: 0 0.25rem;
		border-radius: var(--radius);
	}

	.time {
		border-left: 1px solid var(--border);
		border-radius: 0;
	}

	.empty {
		font-weight: 400;
	}

	span {
		display: flex;
		align-items: center;
		gap: 0.4rem;
		white-space: nowrap;
	}

	input {
		position: absolute;
		inset: 0;
		width: 100%;
		min-width: 0;
		height: 100%;
		min-height: 0;
		margin: 0;
		padding: 0 0.25rem;
		border: none;
		opacity: 0;
		cursor: pointer;
	}

	.pick:focus-within {
		outline: 2px solid var(--focus);
		outline-offset: -2px;
	}

	/* With a keyboard and mouse, the date can also be typed: show the field.
	   It may be wider than its button, but never covers the ×. */
	@media (pointer: fine) {
		input:focus {
			z-index: 1;
			width: max(100%, 6.5rem);
			opacity: 1;
			font-size: 0.75rem;
			outline: 2px solid var(--focus);
			outline-offset: -2px;
		}

		.time input:focus {
			left: auto;
			width: max(100%, 7rem);
		}

		.pick:focus-within {
			outline: none;
		}
	}

	/* A small phone still gets the whole row. */
	@media (max-width: 385px) {
		.set {
			font-size: 0.8125rem;
		}

		.pick {
			padding: 0 0.125rem;
		}
	}

	button {
		flex: none;
		width: var(--touch);
		min-width: var(--touch);
		min-height: 0;
		padding: 0;
		display: grid;
		place-items: center;
		color: var(--text-muted);
	}
</style>
