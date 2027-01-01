<script lang="ts">
	import { resolve } from '$app/paths';
	import { Button } from '$lib/components/ui/button/index.js';
	import { Input } from '$lib/components/ui/input/index.js';
	import * as Select from '$lib/components/ui/select/index.js';
	import StatusBadge from '$lib/components/ui/StatusBadge.svelte';
	import {
		mainCurrency,
		mainCurrencySymbol,
	} from '$lib/currency-state.svelte.js';
	import { formatCurrencyAmount } from '$lib/currency.js';
	import { shipmentChargeKinds } from '$lib/purchase-orders.js';
	import type {
		chargeCandidates,
		PurchaseDetail,
	} from '$lib/server/purchasing/queries.js';

	let {
		order,
		canMatch,
		busy,
		run,
		requestReason,
	}: {
		order: PurchaseDetail;
		canMatch: boolean;
		busy: boolean;
		run: (payload: Record<string, unknown>) => Promise<boolean>;
		requestReason: (action: 'unlink-charge', id: number) => void;
	} = $props();

	let open = $state(false);
	let search = $state('');
	let shipment = $state('');
	let kind = $state<string>(shipmentChargeKinds[0]);
	let recordId = $state('');
	let results = $state<ReturnType<typeof chargeCandidates>>([]);
	let searchError = $state('');
	const base = $derived(
		resolve('/api/purchase-orders/[id]/charges', { id: String(order.id) }),
	);
	const money = (minor: number) =>
		`${mainCurrencySymbol()}${formatCurrencyAmount(minor / 100, mainCurrency())}`;
	const groups = $derived([
		...new Set(order.costs?.charges.map((charge) => charge.shipment) ?? []),
	]);

	$effect(() => {
		if (!open) return;
		const controller = new AbortController();
		const url = base + `?search=${encodeURIComponent(search)}`;
		const timer = setTimeout(async () => {
			searchError = '';
			try {
				const response = await fetch(url, { signal: controller.signal });
				if (!response.ok) throw new Error('Search failed');
				const candidates = await response.json();
				if (!controller.signal.aborted) results = candidates;
			} catch {
				if (!controller.signal.aborted) {
					results = [];
					searchError = 'Could not load expense records.';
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
		if (
			await run({
				action: 'link-charge',
				recordId: Number(recordId),
				kind,
				shipment,
			})
		) {
			open = false;
			recordId = '';
			search = '';
			shipment = '';
		}
	}
</script>

{#if order.costs}
	<section class="detail-card">
		<div class="detail-card-head">
			<span class="detail-card-title">Import costs</span>
			{#if canMatch && order.status !== 'cancelled' && !open}
				<Button
					size="sm"
					variant="outline"
					onclick={() => (open = true)}
					disabled={busy}>Link charge</Button
				>
			{/if}
		</div>
		<dl class="grid grid-cols-2 gap-2 text-sm">
			<dt>Linked supplier bills</dt>
			<dd class="num text-right">{money(order.costs.supplierBillMinor)}</dd>
			<dt>Separate shipment charges</dt>
			<dd class="num text-right">{money(order.costs.chargeMinor)}</dd>
			<dt class="font-medium">Recorded import cost</dt>
			<dd class="num text-right font-medium">
				{money(order.costs.totalMinor)}
			</dd>
		</dl>
		<p class="text-muted-foreground my-3 text-xs">
			Link charges billed separately from the goods. Figures use the values
			booked in Records.
		</p>
		{#if open}
			<form class="space-y-3" onsubmit={save}>
				<div class="field-grid field">
					<div>
						<label class="field-label" for="po-charge-type">Charge type</label>
						<Select.Root type="single" bind:value={kind}>
							<Select.Trigger id="po-charge-type" class="w-full"
								>{kind}</Select.Trigger
							>
							<Select.Content
								>{#each shipmentChargeKinds as choice (choice)}<Select.Item
										value={choice}
									/>{/each}</Select.Content
							>
						</Select.Root>
					</div>
					<div>
						<label class="field-label" for="po-charge-shipment"
							>Shipment reference *</label
						>
						<Input
							id="po-charge-shipment"
							bind:value={shipment}
							list="po-cost-shipments"
							required
						/>
						<datalist id="po-cost-shipments">
							{#each new Set(order.receipts
									.map((receipt) => receipt.shipment)
									.filter(Boolean)) as known (known)}<option value={known}
								></option>{/each}
						</datalist>
					</div>
				</div>
				<div>
					<label class="field-label" for="po-charge-search"
						>Search expense records</label
					>
					<Input
						id="po-charge-search"
						type="search"
						bind:value={search}
						oninput={() => (recordId = '')}
					/>
				</div>
				{#if searchError}<p class="text-destructive text-sm" role="alert">
						{searchError}
					</p>{/if}
				<div>
					<label class="field-label" for="po-charge-record"
						>Expense record *</label
					>
					<Select.Root type="single" bind:value={recordId}>
						<Select.Trigger id="po-charge-record" class="w-full"
							>{results.find((record) => String(record.id) === recordId)
								?.number ?? 'Select an expense'}</Select.Trigger
						>
						<Select.Content>
							{#each results as record (record.id)}
								<Select.Item
									value={String(record.id)}
									label={`${record.number ?? record.id} · ${record.currency} ${record.amount} · ${record.description}`}
								/>
							{/each}
						</Select.Content>
					</Select.Root>
				</div>
				<div class="flex justify-end gap-2">
					<Button
						size="sm"
						type="button"
						variant="outline"
						onclick={() => (open = false)}>Cancel</Button
					>
					<Button
						size="sm"
						type="submit"
						disabled={busy || !recordId || !shipment.trim()}>Link charge</Button
					>
				</div>
			</form>
		{/if}
		{#each groups as group (group)}
			<div class="border-border mt-3 border-t pt-2">
				<p class="field-label">{group}</p>
				{#each order.costs.charges.filter((charge) => charge.shipment === group) as charge (charge.id)}
					<div class="flex flex-wrap items-center justify-between gap-2 py-1">
						<div class="text-sm">
							{#if charge.recordId}
								<a
									class="text-primary"
									href={resolve('/(app)/records/[id]', {
										id: String(charge.recordId),
									})}>{charge.kind} · {charge.recordNumber ?? 'Record'}</a
								>
							{:else}{charge.kind} · Record removed{/if}
							{#if charge.excluded}<StatusBadge status="voided" />{:else}<span
									class="num">{money(charge.amountMinor)}</span
								>{/if}
						</div>
						{#if canMatch}<Button
								size="sm"
								variant="ghost"
								onclick={() => requestReason('unlink-charge', charge.id)}
								disabled={busy}>Unlink</Button
							>{/if}
					</div>
				{/each}
			</div>
		{/each}
	</section>
{/if}
