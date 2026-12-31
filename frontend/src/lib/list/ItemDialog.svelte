<!--
	"Edit Item": name, notes, quantity and date, saved together (or not at all).
	It shows only what is in use: a time needs a date, and the time zone needs a
	time. Enter in the name field saves.
	While the phone keyboard is open for the notes, only the notes, Cancel and
	Save show. A quick pull down on the notes closes the keyboard.
	Pictures are in the notes box; they are added and deleted at once, not on Save.
	Tags are chips that change at once, not on Save: one tag per item in single
	mode, several in multi mode.
	A remark beside the title shows how often and when the item was last added.
	The delete button deletes the item (with undo).
	It starts with the item as it was when the dialog opened. Save keeps that
	version as `base_seq` unless only tags changed; see `itemEditBase`.
-->
<script lang="ts">
	import { PERSONAL_REMINDER_SETTINGS_ENABLED } from '#lib/reminders/personal-reminders.ts';
	import { MAX_ITEM_PICTURES } from '#lib/picture-limits.ts';
	import { MAX_DESCRIPTION_LENGTH, MAX_NAME_LENGTH } from '#lib/ui/field-limits.ts';
	import { untrack } from 'svelte';
	import type { Item, RoomHandle, TagSettings } from '#lib/data/index.ts';
	import FormDialog from '#lib/ui/FormDialog.svelte';
	import PolicyEditor from '#lib/reminders/PolicyEditor.svelte';
	import AddPicture from './AddPicture.svelte';
	import DuePicker from './DuePicker.svelte';
	import ItemPictures, { type LinkPicture, type Picture } from './ItemPictures.svelte';
	import PictureViewer from './PictureViewer.svelte';
	import Icon from '#lib/ui/Icon.svelte';
	import NeedsConnection from '#lib/ui/NeedsConnection.svelte';
	import { addedLabel, stepQuantity } from './items';
	import { tagColor } from './tags';
	import { canonicalTimeZone, DEFAULT_TIME_ZONE } from './time-zone';
	import { deviceZone } from '#lib/reminders/device-zone.svelte.ts';

	let {
		item,
		reminderRoom,
		itemTags,
		tags,
		tagSettings,
		pictures,
		links,
		canEdit,
		online,
		onAddPicture,
		onDeletePicture,
		onSave,
		onTag,
		onDelete,
		onClose
	}: {
		item: Item;
		reminderRoom?: RoomHandle;
		/** The item's tags now (not at opening): the chips save at once, so they follow the store. */
		itemTags: readonly string[];
		/** The list's tags, sorted. */
		tags: readonly string[];
		/** The tag colors, and the mode (one or several tags per item). */
		tagSettings: TagSettings;
		/** The item's pictures now; like tags, they change at once and not on Save. */
		pictures: readonly Picture[];
		/** The links in the saved description, each with the address of its picture. */
		links: readonly LinkPicture[];
		/** Whether shared-data writes are authorized. */
		canEdit: boolean;
		/** Pictures need the server. */
		online: boolean;
		onAddPicture: (picture: Blob) => Promise<{ ok: true } | { ok: false; message: string }>;
		onDeletePicture: (uid: string) => Promise<void>;
		/** Saves the fields. The parent closes the dialog if it worked. */
		onSave: (changes: {
			name: string;
			description: string;
			quantity: number;
			date: string | null;
			due_time: string | null;
			due_timezone: string | null;
		}) => Promise<void>;
		/** Turns a tag on or off for the item at once. */
		onTag: (tag: string) => void;
		onDelete: () => void;
		onClose: () => void;
	} = $props();

	let remindersOpen = $state(false);
	let viewing = $state.raw<Picture | null>(null);

	const nameId = $props.id();
	const descriptionId = `${nameId}-description`;
	const hintId = `${nameId}-offline`;
	const tagsId = `${nameId}-tags`;
	// `untrack`: start with the values at opening; live changes by someone
	// else do not overwrite what is being typed.
	let name = $state(untrack(() => item.name));
	let description = $state(untrack(() => item.description));
	let quantity = $state(untrack(() => item.quantity));
	// '' means no date; the save sends null for it.
	let date = $state(untrack(() => item.date ?? ''));
	let dueTime = $state(untrack(() => item.due_time ?? ''));
	let dueTimezone = $state(untrack(() => item.due_timezone ?? ''));
	const unchangedDue = $derived(
		date === (item.date ?? '') &&
			dueTime === (item.due_time ?? '') &&
			dueTimezone === (item.due_timezone ?? '')
	);
	const canonicalZone = $derived(canonicalTimeZone(dueTimezone));
	const validZone = $derived(!!canonicalZone || (unchangedDue && !!item.due_at));
	// A new time gets this device's zone; without a time there is no zone.
	function setTime(time: string) {
		dueTime = time;
		if (!time) dueTimezone = '';
		else if (!dueTimezone)
			dueTimezone = (reminderRoom && deviceZone(reminderRoom)) || DEFAULT_TIME_ZONE;
	}
	const validDue = $derived(!date || !dueTime || validZone);

	// A quick pull down on the notes closes the phone keyboard, so the other
	// controls come back. Not while the notes can still scroll up, and not for
	// a slow drag or with selected text: those move the cursor or selection.
	const PULL_DISTANCE = 40;
	const PULL_TIME = 400;
	let pull: { y: number; at: number } | null = null;
	function startPull(event: TouchEvent & { currentTarget: HTMLTextAreaElement }) {
		const { scrollTop, selectionStart, selectionEnd } = event.currentTarget;
		const free =
			event.touches.length === 1 &&
			scrollTop <= 0 &&
			selectionStart === selectionEnd &&
			document.documentElement.hasAttribute('data-keyboard');
		pull = free ? { y: event.touches[0].clientY, at: event.timeStamp } : null;
	}
	function movePull(event: TouchEvent & { currentTarget: HTMLTextAreaElement }) {
		if (!pull || event.timeStamp - pull.at > PULL_TIME) return;
		if (event.touches[0].clientY - pull.y < PULL_DISTANCE) return;
		pull = null;
		event.currentTarget.blur();
	}
</script>

<FormDialog
	title="Edit Item"
	aside={addedLabel(item.add_count, item.added_at)}
	submitLabel="Save"
	submitDisabled={!canEdit || !validDue}
	focusBox
	roomy
	onSubmit={() =>
		onSave({
			name: name.replace(/[\r\n]+/g, ' '),
			description,
			quantity,
			date: date || null,
			due_time: date && dueTime ? dueTime : null,
			due_timezone:
				date && dueTime ? (unchangedDue && item.due_at ? dueTimezone : canonicalZone) : null
		})}
	{onClose}
>
	<label for={nameId}>Item Name</label>
	<textarea
		class="name"
		id={nameId}
		bind:value={name}
		maxlength={MAX_NAME_LENGTH}
		autocomplete="off"
		enterkeyhint="done"
		rows="2"
		onkeydown={(event) => {
			if (event.key !== 'Enter' || event.isComposing) return;
			event.preventDefault();
			event.currentTarget.form?.requestSubmit();
		}}></textarea>
	<label class="notes-label" for={descriptionId}>Description / Notes</label>
	<div class="notes">
		<textarea
			class="description"
			id={descriptionId}
			bind:value={description}
			maxlength={MAX_DESCRIPTION_LENGTH}
			rows="4"
			ontouchstart={startPull}
			ontouchmove={movePull}></textarea>
		<ItemPictures {pictures} {links} onView={(it) => (viewing = it)} />
	</div>
	<div class="options">
		<div class="stepper" role="group" aria-label="Quantity">
			<button
				type="button"
				aria-label="Less"
				disabled={!canEdit || quantity <= 1}
				onclick={() => (quantity = stepQuantity(quantity, -1))}
			>
				<Icon name="remove" />
			</button>
			<output aria-live="polite">{quantity}</output>
			<button
				type="button"
				aria-label="More"
				disabled={!canEdit}
				onclick={() => (quantity = stepQuantity(quantity, 1))}
			>
				<Icon name="add" />
			</button>
		</div>
		<DuePicker bind:date bind:time={() => dueTime, setTime} disabled={!canEdit} />
		<AddPicture count={pictures.length} {online} compact={!!date} {hintId} onAdd={onAddPicture} />
	</div>
	<NeedsConnection id={hintId} show={!online && pictures.length < MAX_ITEM_PICTURES} />
	{#if date && dueTime}
		<details>
			<summary>Time zone: {dueTimezone}</summary>
			<label for="{nameId}-due-zone">Time zone (for example Europe/Oslo)</label>
			<input
				id="{nameId}-due-zone"
				bind:value={dueTimezone}
				autocomplete="off"
				aria-invalid={!validZone}
				aria-describedby={!validZone ? `${nameId}-zone-error` : undefined}
			/>
			{#if canonicalZone && !(unchangedDue && item.due_at) && canonicalZone !== dueTimezone.trim()}
				<p class="added">Time zone saved as: {canonicalZone}</p>
			{/if}
			{#if unchangedDue && item.due_at}
				<p class="added">Saved time (UTC): {item.due_at}</p>
			{:else}
				<p class="added">The time will be confirmed when saved.</p>
			{/if}
		</details>
		{#if !validZone}
			<p id="{nameId}-zone-error" class="added" role="alert">
				Enter a valid time zone, up to 64 characters, such as Europe/Oslo.
			</p>
		{/if}
	{/if}
	{#if PERSONAL_REMINDER_SETTINGS_ENABLED && reminderRoom && item.date}
		<button type="button" onclick={() => (remindersOpen = true)}
			>Personal reminders for this item</button
		>
		<p class="added">Preview uses the saved item date, not unsaved changes in this dialog.</p>
	{/if}
	{#if tags.length > 0}
		<span id={tagsId} class="label">Tags</span>
		<ul class="chips" aria-labelledby={tagsId}>
			{#each tags as tag (tag)}
				{@const on = itemTags.includes(tag)}
				<li>
					<button
						class="chip"
						class:on
						style:--tag={tagColor(tagSettings, tag)}
						type="button"
						aria-pressed={on}
						disabled={!canEdit}
						onclick={() => onTag(tag)}
					>
						{tag}
					</button>
				</li>
			{/each}
		</ul>
		{#if tagSettings.mode === 'single'}
			<p class="added">One tag per item: a tap on another tag replaces this one.</p>
		{/if}
	{/if}
	{#snippet leading()}
		<button
			class="delete"
			type="button"
			aria-label="Delete Item"
			disabled={!canEdit}
			onclick={onDelete}
		>
			<Icon name="delete" />
		</button>
		<span class="spacer"></span>
	{/snippet}
</FormDialog>
{#if viewing}
	{@const shown = viewing}
	<PictureViewer
		src={shown.src}
		canDelete={online}
		onDelete={() => onDeletePicture(shown.uid)}
		onClose={() => (viewing = null)}
	/>
{/if}
{#if remindersOpen && reminderRoom}
	<PolicyEditor
		room={reminderRoom}
		scope="item"
		uid={item.uid}
		onClose={() => (remindersOpen = false)}
	/>
{/if}

<style>
	/* The fields grow with their text. `rows` gives the height in browsers
	   that do not know `field-sizing`. */
	textarea {
		resize: none;
		field-sizing: content;
		max-height: clamp(7rem, calc(var(--keyboard-view-height, 100dvh) * 0.28), 15rem);
	}

	/* One box around the notes text and the pictures. */
	.notes {
		border: 1px solid var(--control-border);
		border-radius: var(--radius);
	}

	.description {
		display: block;
		width: 100%;
		min-height: 4.5rem;
		/* At least 12 lines; more on a tall screen. */
		max-height: max(18rem, 45dvh);
		border: none;
		background: none;
	}

	/* Without `field-sizing` the field cannot grow, so it starts larger. */
	@supports not (field-sizing: content) {
		.description {
			min-height: 12rem;
		}
	}

	/* Writing notes with the phone keyboard open: the notes fill the screen
	   above the keyboard, and only Cancel and Save stay. The dialog, its
	   title and the form belong to other components, so these are global. */
	:global(:root[data-keyboard] dialog.roomy:has(.notes > .description:focus)) {
		display: flex;
		flex-direction: column;
		height: 100%;
	}

	:global(:root[data-keyboard] dialog.roomy:has(.notes > .description:focus) > form) {
		flex: 1;
		grid-template-rows: auto minmax(4.5rem, 1fr) auto;
	}

	:global(:root[data-keyboard] dialog.roomy:has(.notes > .description:focus) > header),
	:global(
		:root[data-keyboard]
			dialog.roomy:has(.notes > .description:focus)
			> form
			> :not(.notes-label, .notes, .actions)
	),
	:global(:root[data-keyboard] .notes:has(> .description:focus) > :not(.description)),
	:global(:root[data-keyboard] form:has(.notes > .description:focus) > .actions > .delete) {
		display: none;
	}

	:global(:root[data-keyboard]) .notes:has(.description:focus) {
		display: grid;
	}

	/* The height comes from the box, not from the text. */
	:global(:root[data-keyboard]) .description:focus {
		field-sizing: fixed;
		height: 0;
		min-height: 100%;
		max-height: none;
	}

	.description:focus {
		outline: none;
	}

	.notes:has(.description:focus) {
		outline: 3px solid var(--focus);
		outline-offset: 2px;
	}

	/* Quantity, date and picture side by side; they wrap with very large text. */
	.options {
		display: flex;
		flex-wrap: wrap;
		gap: 0.375rem;
	}

	.stepper {
		display: flex;
		align-items: center;
		border: 1px solid var(--border);
		border-radius: var(--radius);
	}

	.stepper button {
		padding: 0;
		display: grid;
		place-items: center;
		color: var(--primary);
	}

	output {
		min-width: 1.125rem;
		text-align: center;
		font-weight: 700;
	}

	summary {
		min-height: var(--touch);
		align-content: center;
		color: var(--text-muted);
		font-size: 0.875rem;
	}

	.label {
		font-weight: 600;
	}

	/* Wrapping chips, each a 44px tap area; the border shows the tag's color. */
	.chips {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
		list-style: none;
		margin: 0;
		padding: 0;
	}

	.chip {
		min-height: var(--touch);
		padding: 0 0.75rem;
		border: 1.5px solid var(--tag);
		border-radius: 999px;
		color: var(--tag);
		font-weight: 600;
		overflow-wrap: anywhere;
	}

	.chip.on {
		background: var(--tag);
		color: var(--tag-text);
	}

	.added {
		margin: 0;
		color: var(--text-muted);
		font-size: 0.875rem;
	}

	.spacer {
		flex: 1;
	}

	.delete {
		padding: 0;
		display: grid;
		place-items: center;
		color: var(--danger);
	}
</style>
