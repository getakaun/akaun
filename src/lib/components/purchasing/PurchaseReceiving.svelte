<script lang="ts">
	import { Plus } from '@lucide/svelte';
	import { Button } from '$lib/components/ui/button/index.js';
	import { Input } from '$lib/components/ui/input/index.js';
	import { Textarea } from '$lib/components/ui/textarea/index.js';
	import DatePicker from '$lib/components/ui/date-picker/DatePicker.svelte';
	import StatusBadge from '$lib/components/ui/StatusBadge.svelte';
	import { formatDate } from '$lib/format.js';
	import { localToday } from '$lib/local-date.js';
	import { quantityScale } from '$lib/purchase-orders.js';
	import type { PurchaseDetail } from '$lib/server/purchasing/queries.js';

	let {
		order,
		canReceive,
		busy,
		run,
		requestReason,
	}: {
		order: PurchaseDetail;
		canReceive: boolean;
		busy: boolean;
		run: (data: Record<string, unknown>) => Promise<boolean>;
		requestReason: (action: 'reverse-receipt', id: number) => void;
	} = $props();

	let open = $state(false);
	let date = $state(localToday());
	let shipment = $state('');
	let notes = $state('');
	let lines = $state<
		{ key: string; accepted: string; rejected: string; lot: string }[]
	>([]);

	function start() {
		date = localToday();
		shipment = '';
		notes = '';
		lines = order.progress.map((item) => ({
			key: item.key,
			accepted: '',
			rejected: '',
			lot: '',
		}));
		open = true;
	}

	async function save(event: SubmitEvent) {
		event.preventDefault();
		const selected = lines
			.filter(
				(line) => Number(line.accepted) !== 0 || Number(line.rejected) !== 0,
			)
			.map((line) => ({
				...line,
				accepted: line.accepted.trim() || '0',
				rejected: line.rejected.trim() || '0',
			}));
		if (
			await run({ action: 'receive', date, shipment, notes, lines: selected })
		)
			open = false;
	}

	const quantity = (value: number) =>
		(value / 10 ** quantityScale).toLocaleString('en-MY', {
			maximumFractionDigits: quantityScale,
		});
</script>

<section class="detail-card">
	<div class="detail-card-head">
		<span class="detail-card-title">Goods receipts</span>
		{#if canReceive && order.status === 'issued' && !open}
			<Button size="sm" variant="outline" onclick={start} disabled={busy}
				><Plus size={14} /> Record receipt</Button
			>
		{/if}
	</div>

	{#if open}
		<form class="space-y-3" onsubmit={save}>
			<div class="field-grid field">
				<div>
					<span class="field-label" id="po-receipt-date">Receipt date *</span>
					<DatePicker
						name="receiptDate"
						labelledBy="po-receipt-date"
						bind:value={date}
					/>
				</div>
				<div>
					<label class="field-label" for="po-shipment">Shipment reference</label
					>
					<Input
						id="po-shipment"
						bind:value={shipment}
						placeholder="Packing list or tracking number"
					/>
				</div>
			</div>
			{#each lines as line (line.key)}
				{@const item = order.progress.find(
					(candidate) => candidate.key === line.key,
				)}
				{#if item}
					<div class="border-border space-y-2 border-b pb-3">
						<div class="text-sm">
							{item.description}
							<span class="text-muted-foreground"
								>· {quantity(item.remaining)} {item.unit} outstanding</span
							>
						</div>
						<div class="grid grid-cols-2 gap-2 sm:grid-cols-3">
							<label class="field-label"
								>Accepted<Input
									inputmode="decimal"
									bind:value={line.accepted}
									placeholder="0"
								/></label
							>
							<label class="field-label"
								>Rejected<Input
									inputmode="decimal"
									bind:value={line.rejected}
									placeholder="0"
								/></label
							>
							<label class="field-label"
								>Supplier lot<Input bind:value={line.lot} /></label
							>
						</div>
					</div>
				{/if}
			{/each}
			<div>
				<label class="field-label" for="po-receipt-notes"
					>Condition or notes</label
				>
				<Textarea id="po-receipt-notes" bind:value={notes} />
			</div>
			<div class="flex justify-end gap-2">
				<Button
					variant="outline"
					size="sm"
					type="button"
					onclick={() => (open = false)}>Cancel</Button
				>
				<Button
					type="submit"
					size="sm"
					disabled={busy ||
						!lines.some(
							(line) => Number(line.accepted) || Number(line.rejected),
						)}>Save receipt</Button
				>
			</div>
		</form>
	{/if}

	{#if !open && order.receipts.length === 0}
		<p class="text-muted-foreground text-sm">No goods receipts yet.</p>
	{/if}
	<div class="divide-border divide-y">
		{#each order.receipts as receipt (receipt.id)}
			<div class="space-y-1 py-3">
				<div class="flex flex-wrap items-center justify-between gap-2">
					<strong class="text-sm font-medium"
						>{formatDate(receipt.date)}{receipt.shipment
							? ` · ${receipt.shipment}`
							: ''}</strong
					>
					{#if receipt.reversedAt}<StatusBadge
							status="voided"
						/>{:else if canReceive}
						<Button
							size="sm"
							variant="ghost"
							onclick={() => requestReason('reverse-receipt', receipt.id)}
							disabled={busy}>Reverse</Button
						>
					{/if}
				</div>
				{#each receipt.lines as line (line.key)}
					{@const item = order.progress.find(
						(candidate) => candidate.key === line.key,
					)}
					<p class="text-muted-foreground text-xs">
						{item?.description ?? 'Order line'} · {quantity(line.accepted)} accepted{line.rejected
							? ` · ${quantity(line.rejected)} rejected`
							: ''}{line.lot ? ` · Lot ${line.lot}` : ''}
					</p>
				{/each}
				{#if receipt.notes}<p class="text-muted-foreground text-xs">
						{receipt.notes}
					</p>{/if}
				{#if receipt.reversalReason}<p class="text-muted-foreground text-xs">
						{receipt.reversalReason}
					</p>{/if}
			</div>
		{/each}
	</div>
</section>
