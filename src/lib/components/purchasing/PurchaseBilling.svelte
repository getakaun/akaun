<script lang="ts">
	import { resolve } from '$app/paths';
	import { Link2, Upload } from '@lucide/svelte';
	import { Button } from '$lib/components/ui/button/index.js';
	import { Input } from '$lib/components/ui/input/index.js';
	import * as Select from '$lib/components/ui/select/index.js';
	import StatusBadge from '$lib/components/ui/StatusBadge.svelte';
	import { formatDate } from '$lib/format.js';
	import type {
		billCandidates,
		PurchaseDetail,
	} from '$lib/server/purchasing/queries.js';

	let {
		order,
		candidates,
		importBill,
		canMatch,
		canClear,
		canImport,
		busy,
		run,
		requestReason,
	}: {
		order: PurchaseDetail;
		candidates: ReturnType<typeof billCandidates>;
		importBill: number;
		canMatch: boolean;
		canClear: boolean;
		canImport: boolean;
		busy: boolean;
		run: (data: Record<string, unknown>) => Promise<boolean>;
		requestReason: (action: 'clear-bill' | 'unlink-bill', id: number) => void;
	} = $props();

	let open = $state(false);
	let selected = $state('');
	let invoiceNumber = $state('');
	let search = $state('');
	let results = $state<ReturnType<typeof billCandidates>>([]);
	let searchError = $state('');
	const options = $derived(search.trim() ? results : candidates);
	let lines = $state<{ key: string; quantity: string; unitPrice: string }[]>(
		[],
	);

	function start(recordId = 0) {
		const candidate = candidates.find((bill) => bill.id === recordId);
		selected = candidate ? String(candidate.id) : '';
		invoiceNumber = candidate?.reference ?? '';
		lines = order.progress.map((line) => ({
			key: line.key,
			quantity: '',
			unitPrice: line.unitPrice,
		}));
		search = '';
		open = true;
	}

	let loadedBill = $state(0);
	$effect(() => {
		if (
			canMatch &&
			importBill &&
			importBill !== loadedBill &&
			candidates.some((bill) => bill.id === importBill)
		) {
			loadedBill = importBill;
			start(importBill);
		}
	});

	$effect(() => {
		const term = search.trim();
		if (!open || !term) return;
		const controller = new AbortController();
		const url = resolve('/api/purchase-orders/[id]/bills', {
			id: String(order.id),
		});
		const timer = setTimeout(async () => {
			searchError = '';
			try {
				const response = await fetch(
					url + `?search=${encodeURIComponent(term)}`,
					{ signal: controller.signal },
				);
				if (!response.ok) throw new Error('Search failed');
				const bills = await response.json();
				if (!controller.signal.aborted) results = bills;
			} catch {
				if (!controller.signal.aborted) {
					results = [];
					searchError = 'Could not load payables.';
				}
			}
		}, 250);
		return () => {
			clearTimeout(timer);
			controller.abort();
		};
	});

	async function save(event: SubmitEvent) {
		event.preventDefault();
		const allocations = lines.filter((line) => Number(line.quantity) !== 0);
		if (
			await run({
				action: 'link-bill',
				recordId: Number(selected),
				invoiceNumber,
				lines: allocations,
			})
		)
			open = false;
	}
</script>

<section class="detail-card">
	<div class="detail-card-head">
		<span class="detail-card-title">Supplier bills</span>
		{#if canMatch && order.status !== 'cancelled' && !open}
			<div class="flex flex-wrap gap-2">
				{#if canImport}
					<Button
						variant="outline"
						size="sm"
						href={resolve('/(app)/import') + `?purchaseOrder=${order.id}`}
						><Upload size={14} /> Import bill</Button
					>
				{/if}
				<Button
					size="sm"
					variant="outline"
					onclick={() => start()}
					disabled={busy}><Link2 size={14} /> Link bill</Button
				>
			</div>
		{/if}
	</div>

	{#if open}
		{#if candidates.length === 0}
			<p class="text-muted-foreground text-sm">
				No unlinked payables for this supplier. Confirm the supplier bill in
				Auto Import, then return here.
			</p>
			<Button variant="ghost" size="sm" onclick={() => (open = false)}
				>Close</Button
			>
		{:else}
			<form class="space-y-3" onsubmit={save}>
				<div class="field">
					<label class="field-label" for="po-bill-search">Find a payable</label>
					<Input
						id="po-bill-search"
						type="search"
						placeholder="Record number, description or reference"
						bind:value={search}
						oninput={() => {
							selected = '';
							invoiceNumber = '';
							results = [];
						}}
					/>
					{#if searchError}<p class="text-destructive text-sm" role="alert">
							{searchError}
						</p>{/if}
				</div>
				<div class="field">
					<label class="field-label" for="po-bill-record"
						>Payable record *</label
					>
					<Select.Root
						type="single"
						value={selected}
						onValueChange={(value) => {
							selected = value;
							invoiceNumber =
								options.find((bill) => String(bill.id) === value)?.reference ??
								'';
						}}
					>
						<Select.Trigger id="po-bill-record" class="w-full"
							>{options.find((bill) => String(bill.id) === selected)?.number ??
								'Select a payable'}</Select.Trigger
						>
						<Select.Content>
							{#each options as bill (bill.id)}
								<Select.Item
									value={String(bill.id)}
									label={`${bill.number ?? bill.id} · ${formatDate(bill.date)} · ${bill.currency} ${bill.amount} · ${bill.description}`}
								/>
							{/each}
						</Select.Content>
					</Select.Root>
				</div>
				<div class="field">
					<label class="field-label" for="po-invoice-number"
						>Supplier invoice number *</label
					>
					<Input id="po-invoice-number" bind:value={invoiceNumber} required />
				</div>
				{#each lines as line (line.key)}
					{@const item = order.progress.find(
						(candidate) => candidate.key === line.key,
					)}
					<div class="border-border space-y-2 border-b pb-3">
						<div class="text-sm">
							{item?.description}
							<span class="text-muted-foreground">· {item?.unit}</span>
						</div>
						<div class="grid grid-cols-2 gap-2">
							<label class="field-label"
								>Billed quantity<Input
									inputmode="decimal"
									bind:value={line.quantity}
									placeholder="0"
								/></label
							>
							<label class="field-label"
								>Billed unit price<Input
									inputmode="decimal"
									bind:value={line.unitPrice}
								/></label
							>
						</div>
					</div>
				{/each}
				<div class="flex justify-end gap-2">
					<Button
						variant="outline"
						size="sm"
						type="button"
						onclick={() => (open = false)}>Cancel</Button
					>
					<Button
						size="sm"
						type="submit"
						disabled={busy ||
							!selected ||
							!invoiceNumber.trim() ||
							!lines.some((line) => Number(line.quantity))}>Link bill</Button
					>
				</div>
			</form>
		{/if}
	{/if}

	{#if !open && order.billing.length === 0}
		<p class="text-muted-foreground text-sm">No supplier bills linked.</p>
	{/if}
	<div class="divide-border divide-y">
		{#each order.billing as bill (bill.id)}
			<div class="space-y-2 py-3">
				<div class="flex flex-wrap items-center justify-between gap-2">
					{#if bill.recordId}
						<a
							class="text-primary text-sm font-medium"
							href={resolve('/(app)/records/[id]', {
								id: String(bill.recordId),
							})}
						>
							{bill.invoiceNumber}
							<span class="text-muted-foreground"
								>· {bill.recordNumber ?? 'Record'}</span
							>
						</a>
					{:else}<span class="text-sm font-medium"
							>{bill.invoiceNumber ?? 'Supplier bill linked'}</span
						>{/if}
					<div class="flex flex-wrap gap-1">
						{#if bill.flagged}<StatusBadge
								status="asset-review"
							/>{:else if bill.clearance}
							<StatusBadge status="purchase-cleared" />
						{:else}<StatusBadge status="matched" />{/if}
						{#if bill.voided}<StatusBadge
								status="voided"
							/>{:else if bill.paid}<StatusBadge status="paid" />{/if}
					</div>
				</div>
				{#each bill.issues as issue, i (i)}<p
						class="text-muted-foreground text-xs"
					>
						{issue}
					</p>{/each}
				{#if bill.clearance}<p class="text-muted-foreground text-xs">
						{bill.clearance}
					</p>{/if}
				{#each bill.settlements as settlement (settlement.id)}
					<p class="text-muted-foreground text-xs">
						Payment <a
							class="text-primary"
							href={resolve('/(app)/records/[id]', {
								id: String(settlement.recordId),
							})}
						>
							{settlement.recordNumber ?? 'Record'}
						</a>
						· {formatDate(settlement.date)}
					</p>
				{/each}
				{#if canMatch || canClear}
					<div class="flex gap-2">
						{#if canClear && bill.flagged && bill.recordId && !bill.voided}
							<Button
								size="sm"
								variant="outline"
								onclick={() => requestReason('clear-bill', bill.id)}
								disabled={busy}>Clear payment exception</Button
							>
						{/if}
						{#if canClear}
							<Button
								size="sm"
								variant="ghost"
								onclick={() => requestReason('unlink-bill', bill.id)}
								disabled={busy}>Unlink</Button
							>
						{/if}
					</div>
				{/if}
			</div>
		{/each}
	</div>
</section>
