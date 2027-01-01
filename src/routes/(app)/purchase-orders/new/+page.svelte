<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import DetailPage from '$lib/components/ui/DetailPage.svelte';
	import PurchaseOrderForm from '$lib/components/purchasing/PurchaseOrderForm.svelte';
	import { mainCurrency } from '$lib/currency-state.svelte.js';
	import { localToday } from '$lib/local-date.js';
	import type { PurchaseDraft } from '$lib/purchase-orders.js';

	function blankDraft(): PurchaseDraft {
		return {
			supplierId: 0,
			issueDate: localToday(),
			deliveryDate: '',
			currency: mainCurrency(),
			reference: '',
			shipTo: '',
			incoterm: '',
			terms: '',
			notes: '',
			lines: [
				{
					key: '68ba1373-957d-43fd-b218-4192a231e739',
					description: '',
					sku: '',
					unit: 'spool',
					quantity: '1',
					unitPrice: '',
				},
			],
		};
	}

	let draft = $state(blankDraft());
	const initial = JSON.stringify(blankDraft());
	let dirty = $derived(JSON.stringify(draft) !== initial);
	let saving = $state(false);
	let error = $state('');
	let seed = $state(0);

	function revert() {
		draft = blankDraft();
		error = '';
		seed += 1;
	}

	async function save() {
		if (!draft.supplierId) {
			error = 'Select an existing supplier.';
			return;
		}
		saving = true;
		error = '';
		try {
			const response = await fetch(resolve('/api/purchase-orders'), {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(draft),
			});
			const result = await response.json().catch(() => ({}));
			if (!response.ok) {
				error = result.error ?? 'The purchase order could not be created.';
				return;
			}
			revert();
			await goto(
				resolve('/(app)/purchase-orders/[id]', { id: String(result.id) }),
			);
		} catch {
			error = 'The purchase order could not be saved. Try again.';
		} finally {
			saving = false;
		}
	}
</script>

<svelte:head><title>New purchase order - Akaun</title></svelte:head>

<DetailPage
	backHref="/purchase-orders"
	backLabel="Purchase Orders"
	{dirty}
	{saving}
	saveLabel="Create purchase order"
	dirtyNote="New purchase order"
	onsave={save}
	onrevert={revert}
>
	{#snippet hero()}
		<div class="detail-hero-eyebrow">New</div>
		<h1 class="detail-hero-title">New purchase order</h1>
		{#if error}<p class="mt-2 text-sm text-destructive" role="alert">
				{error}
			</p>{/if}
	{/snippet}
	{#snippet main()}
		{#key seed}<PurchaseOrderForm bind:draft />{/key}
	{/snippet}
</DetailPage>
