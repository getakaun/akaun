<script lang="ts">
	import ContactSelect from '$lib/components/ui/ContactSelect.svelte';
	import DatePicker from '$lib/components/ui/date-picker/DatePicker.svelte';
	import { Input } from '$lib/components/ui/input/index.js';
	import { Textarea } from '$lib/components/ui/textarea/index.js';
	import { Button } from '$lib/components/ui/button/index.js';
	import * as Select from '$lib/components/ui/select/index.js';
	import {
		CURRENCIES,
		currencyDecimals,
		formatCurrencyAmount,
	} from '$lib/currency.js';
	import { Role } from '$lib/enums.js';
	import { Plus, Trash2 } from '@lucide/svelte';
	import {
		previewPurchaseLine,
		type PurchaseDraft,
		type PurchaseLine,
	} from '$lib/purchase-orders.js';

	let {
		draft = $bindable(),
		supplierName = null,
		amending = false,
		reason = $bindable(''),
		lockedLines = [],
	}: {
		draft: PurchaseDraft;
		supplierName?: string | null;
		amending?: boolean;
		reason?: string;
		lockedLines?: string[];
	} = $props();

	const scale = $derived(currencyDecimals(draft.currency));
	const lineTotals = $derived(
		draft.lines.map((line) => previewPurchaseLine(line, scale)),
	);
	const subtotal = $derived(
		lineTotals.every((amount) => amount !== null)
			? lineTotals.reduce<number>((sum, amount) => sum + (amount ?? 0), 0)
			: null,
	);
	const money = (minor: number) =>
		`${draft.currency} ${formatCurrencyAmount(minor / 10 ** scale, draft.currency)}`;

	function addLine() {
		const next: PurchaseLine = {
			key: crypto.randomUUID(),
			sku: '',
			description: '',
			unit: 'spool',
			quantity: '1',
			unitPrice: '',
		};
		draft.lines = [...draft.lines, next];
	}
</script>

<section class="detail-card">
	<div class="detail-card-head">
		<span class="detail-card-title">Purchase order</span>
	</div>
	{#if amending}
		<div class="field">
			<label class="field-label" for="po-reason">Amendment reason *</label>
			<Input id="po-reason" bind:value={reason} />
		</div>
	{/if}
	<div class="field">
		<label class="field-label" for="po-supplier">Supplier *</label>
		<ContactSelect
			id="po-supplier"
			searchUrl="/api/purchase-orders/suppliers"
			role={Role.Supplier}
			initialLabel={supplierName}
			value={draft.supplierId || null}
			allowCreate={false}
			disabled={amending}
			placeholder="Search suppliers…"
			onChange={({ value }) => (draft.supplierId = value ?? 0)}
		/>
	</div>
	<div class="field-grid field">
		<div>
			<span class="field-label" id="po-issue-date">Issue date *</span>
			<DatePicker
				name="issueDate"
				labelledBy="po-issue-date"
				bind:value={draft.issueDate}
			/>
		</div>
		<div>
			<span class="field-label" id="po-delivery-date">Expected delivery</span>
			<div class="flex items-center gap-2">
				<DatePicker
					name="deliveryDate"
					labelledBy="po-delivery-date"
					bind:value={draft.deliveryDate}
					placeholder="Choose date"
				/>
				{#if draft.deliveryDate}
					<Button
						size="sm"
						variant="ghost"
						onclick={() => (draft.deliveryDate = '')}>Clear</Button
					>
				{/if}
			</div>
		</div>
	</div>
	<div class="field-grid field">
		<div>
			<label class="field-label" for="po-currency">Currency</label>
			<Select.Root type="single" bind:value={draft.currency}>
				<Select.Trigger id="po-currency" class="w-full" disabled={amending}
					>{draft.currency}</Select.Trigger
				>
				<Select.Content>
					{#each CURRENCIES as currency (currency.code)}
						<Select.Item
							value={currency.code}
							label={`${currency.code} — ${currency.name}`}
						/>
					{/each}
				</Select.Content>
			</Select.Root>
		</div>
		<div>
			<label class="field-label" for="po-reference">Supplier reference</label>
			<Input
				id="po-reference"
				bind:value={draft.reference}
				placeholder="Quote or pro forma number"
			/>
		</div>
	</div>
</section>

<section class="detail-card">
	<div class="detail-card-head">
		<span class="detail-card-title">Line items *</span>
	</div>
	{#each draft.lines as line, i (line.key)}
		{@const locked = lockedLines.includes(line.key)}
		<div class="border-border border-b py-3 first:pt-0">
			<div class="mb-2 flex items-end gap-2">
				<label class="field-label min-w-0 flex-1">
					Description
					<Input
						bind:value={line.description}
						disabled={locked}
						placeholder="Material, colour, diameter and net weight"
					/>
				</label>
				<Button
					type="button"
					size="icon"
					variant="ghost"
					disabled={draft.lines.length === 1 || locked}
					onclick={() =>
						(draft.lines = draft.lines.filter((item) => item.key !== line.key))}
					aria-label={`Remove line ${i + 1}`}><Trash2 size={14} /></Button
				>
			</div>
			<div class="grid grid-cols-2 gap-2 sm:grid-cols-4">
				<label class="field-label"
					>Supplier SKU<Input bind:value={line.sku} disabled={locked} /></label
				>
				<label class="field-label"
					>Unit<Input bind:value={line.unit} disabled={locked} /></label
				>
				<label class="field-label"
					>Quantity<Input
						inputmode="decimal"
						bind:value={line.quantity}
					/></label
				>
				<label class="field-label"
					>Unit price<Input
						inputmode="decimal"
						bind:value={line.unitPrice}
					/></label
				>
			</div>
			{#if lineTotals[i] !== null}<p
					class="num text-muted-foreground mt-2 text-right text-xs"
				>
					{money(lineTotals[i] ?? 0)}
				</p>{/if}
		</div>
	{/each}
	<div class="flex flex-wrap items-center justify-between gap-2">
		<Button
			type="button"
			variant="ghost"
			size="sm"
			class="text-primary mt-2"
			disabled={draft.lines.length >= 100}
			onclick={addLine}><Plus size={14} /> Add line</Button
		>
		{#if subtotal !== null}<span class="num text-sm"
				>Subtotal <strong>{money(subtotal)}</strong></span
			>{/if}
	</div>
</section>

<section class="detail-card">
	<div class="detail-card-head">
		<span class="detail-card-title">Delivery and terms</span>
	</div>
	<div class="field">
		<label class="field-label" for="po-ship-to">Ship to</label>
		<Textarea id="po-ship-to" bind:value={draft.shipTo} />
	</div>
	<div class="field">
		<label class="field-label" for="po-incoterm">Incoterm</label>
		<Input
			id="po-incoterm"
			bind:value={draft.incoterm}
			placeholder="Rule, named place and version"
		/>
	</div>
	<div class="field">
		<label class="field-label" for="po-terms">Payment terms</label>
		<Textarea id="po-terms" bind:value={draft.terms} />
	</div>
	<div class="field">
		<label class="field-label" for="po-notes">Notes for supplier</label>
		<Textarea id="po-notes" bind:value={draft.notes} />
	</div>
</section>
