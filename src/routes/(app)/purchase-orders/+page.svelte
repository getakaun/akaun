<script lang="ts">
	import { SvelteMap } from 'svelte/reactivity';
	import { goto, invalidate } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { Plus, Search, ShoppingCart } from '@lucide/svelte';
	import { Button } from '$lib/components/ui/button/index.js';
	import { Input } from '$lib/components/ui/input/index.js';
	import EmptyState from '$lib/components/ui/EmptyState.svelte';
	import StatCard from '$lib/components/ui/StatCard.svelte';
	import StatusBadge from '$lib/components/ui/StatusBadge.svelte';
	import { currencyDecimals, formatCurrencyAmount } from '$lib/currency.js';
	import { formatDateShort } from '$lib/format.js';
	import { createResourceStream } from '$lib/sse.js';
	import type { PageData } from './$types.js';

	let { data }: { data: PageData } = $props();
	let search = $state('');
	let filter = $state('all');
	const tabs = [
		['all', 'All'],
		['draft', 'Draft'],
		['issued', 'Issued'],
		['closed', 'Closed'],
		['cancelled', 'Cancelled'],
	];
	const overdue = $derived(data.orders.filter((order) => order.overdue).length);
	const awaitingBill = $derived(
		data.orders.filter((order) => order.awaitingBill).length,
	);
	const needsReview = $derived(
		data.orders.filter((order) => order.needsReview).length,
	);
	const committed = $derived.by(() => {
		const totals = new SvelteMap<string, number>();
		for (const order of data.orders) {
			if (order.committedMinor)
				totals.set(
					order.currency,
					(totals.get(order.currency) ?? 0) + order.committedMinor,
				);
		}
		return [...totals.entries()];
	});
	const filtered = $derived(
		data.orders.filter((order) => {
			if (filter === 'overdue' && !order.overdue) return false;
			if (filter === 'awaiting-bill' && !order.awaitingBill) return false;
			if (filter === 'needs-review' && !order.needsReview) return false;
			if (
				tabs.some(([key]) => key === filter) &&
				filter !== 'all' &&
				order.status !== filter
			)
				return false;
			return [order.number, order.supplier, order.reference, order.searchLines]
				.join(' ')
				.toLowerCase()
				.includes(search.trim().toLowerCase());
		}),
	);
	function amount(minor: number, currency: string) {
		return currency
			? `${currency} ${formatCurrencyAmount(minor / 10 ** currencyDecimals(currency), currency)}`
			: '—';
	}

	createResourceStream(
		'/api/purchase-orders/stream',
		() => void invalidate('akaun:purchase-orders'),
	);
</script>

<svelte:head><title>Purchase Orders - Akaun</title></svelte:head>

<div class="screen">
	<header class="topbar">
		<div class="topbar-left">
			<h1 class="page-title">Purchase Orders</h1>
			<p class="page-sub">{data.orders.length} purchase orders</p>
		</div>
		{#if data.canCreate}
			<div class="topbar-right">
				<Button size="sm" href={resolve('/(app)/purchase-orders/new')}
					><Plus size={15} /> New purchase order</Button
				>
			</div>
		{/if}
	</header>

	<div class="stat-strip">
		<StatCard tone="amber" label="Overdue deliveries" value={String(overdue)} />
		<StatCard label="Awaiting bills" value={String(awaitingBill)} />
		<StatCard
			tone="amber"
			label="Bills needing review"
			value={String(needsReview)}
		/>
	</div>

	<div class="work">
		<div class="work-main layout-standard pt-3">
			{#if committed.length}
				<div class="result-meta mb-3">
					<span>Open commitments</span>
					<span class="num"
						>{committed
							.map(([code, minor]) => amount(minor, code))
							.join(' · ')}</span
					>
				</div>
			{/if}
			<div class="toolbar flex-wrap">
				<div class="status-tabs flex-wrap">
					{#each tabs as [value, label] (value)}
						<button
							class="status-tab"
							class:active={filter === value}
							onclick={() => (filter = value)}>{label}</button
						>
					{/each}
				</div>
				<div class="relative min-w-40 flex-1 sm:max-w-72">
					<Search
						size={15}
						class="text-muted-foreground pointer-events-none absolute left-2.5 top-2.5"
					/>
					<Input
						type="search"
						placeholder="Search PO, supplier or item…"
						aria-label="Search purchase orders"
						bind:value={search}
						class="h-[34px] pl-8 text-[13px]"
					/>
				</div>
			</div>
			<div class="mb-3 flex flex-wrap gap-2">
				{#each [['overdue', 'Overdue'], ['awaiting-bill', 'Awaiting bill'], ['needs-review', 'Needs review']] as [value, label] (value)}
					<Button
						size="sm"
						variant={filter === value ? 'secondary' : 'outline'}
						onclick={() => (filter = filter === value ? 'all' : value)}
						>{label}</Button
					>
				{/each}
			</div>
			{#if filtered.length === 0}
				<EmptyState
					title={data.orders.length
						? 'No matching purchase orders'
						: 'No purchase orders yet'}
					sub={data.orders.length
						? 'Try a different search or filter.'
						: 'Draft your first order to share with a supplier.'}
				>
					{#snippet icon()}<ShoppingCart size={20} />{/snippet}
				</EmptyState>
			{:else}
				<div class="table-card">
					<table class="exp-table">
						<thead>
							<tr
								><th>Supplier and order</th><th>Status</th><th>Issue date</th
								><th>Expected delivery</th><th class="ta-right">Total</th></tr
							>
						</thead>
						<tbody>
							{#each filtered as order (order.id)}
								<tr
									class="exp-row"
									onclick={(event) => {
										if (
											event.target instanceof Element &&
											event.target.closest('a')
										)
											return;
										void goto(
											resolve('/(app)/purchase-orders/[id]', {
												id: String(order.id),
											}),
										);
									}}
								>
									<td class="td-primary">
										<a
											class="cell-item flex flex-col"
											href={resolve('/(app)/purchase-orders/[id]', {
												id: String(order.id),
											})}
										>
											<span class="cell-itemname"
												>{order.supplier || 'Purchase order'}</span
											>
											<span class="cell-itemnum"
												>{order.number ?? `Draft #${order.id}`}</span
											>
										</a>
									</td>
									<td class="td-status" data-label="Status">
										<div class="flex flex-wrap gap-1">
											<StatusBadge
												status={order.status === 'issued'
													? 'purchase-issued'
													: order.status}
											/>
											{#if order.status === 'issued' && order.sent}<StatusBadge
													status="sent"
												/>{/if}
											{#if order.overdue}<StatusBadge status="overdue" />{/if}
											{#if order.needsReview}<StatusBadge
													status="asset-review"
												/>{/if}
										</div>
									</td>
									<td
										class="td-date hidden md:table-cell"
										data-label="Issue date"
										>{order.date ? formatDateShort(order.date) : '—'}</td
									>
									<td class="td-date" data-label="Delivery">
										{#if order.deliveryDue}<span class="md:hidden"
												>Due
											</span>{formatDateShort(order.deliveryDue)}{:else}—{/if}
									</td>
									<td class="td-amount"
										><span class="amount-num"
											>{amount(order.totalMinor, order.currency)}</span
										></td
									>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
			{/if}
		</div>
	</div>
</div>

<style>
	@media (max-width: 767px) {
		.td-date[data-label='Issue date'] {
			display: none;
		}
	}
</style>
