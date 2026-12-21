<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import DetailPage from '$lib/components/ui/DetailPage.svelte';
	import CustomerAdvanceForm from './CustomerAdvanceForm.svelte';
	import PaymentForm from '$lib/components/ledger/PaymentForm.svelte';
	import type { loadPaymentNew } from '$lib/server/loaders/records.js';
	import type { RecordView } from '$lib/server/ledger/types.js';

	/** Recording a payment or a receipt, on its own page — see `PaymentForm`. */
	let { data }: { data: Awaited<ReturnType<typeof loadPaymentNew>> } = $props();

	let formRef = $state<{
		submit: () => Promise<RecordView | null>;
		revert: () => void;
		blockedBy: () => string | null;
	} | null>(null);
	let advanceForm = $state<{
		submit: () => Promise<void>;
		revert: () => void;
		blockedBy: () => string | null;
	} | null>(null);
	let dirty = $state(false);
	let saving = $state(false);
	let error = $state('');

	const title = $derived(
		data.advanceMode
			? 'Record a customer advance'
			: {
					reimburse: 'Record a reimbursement',
					'we-pay': 'Record a payment',
					'we-receive': 'Record a receipt',
					'refund-received': 'Record a refund received',
					'refund-paid': 'Record a refund paid'
				}[data.direction]
	);

	function openSavedAdvance(record: RecordView) {
		if (data.readRecords) {
			return goto(resolve('/(app)/records/[id]', { id: String(record.id) }), { replaceState: true });
		}
		if (data.sourceQuote) {
			return goto(resolve('/(app)/quotations/[id]', { id: String(data.sourceQuote.id) }), { replaceState: true });
		}
		return goto(resolve('/(app)/records'), { replaceState: true });
	}

	async function save() {
		if (data.advanceMode) return advanceForm?.submit();
		const saved = await formRef?.submit();
		if (!saved) return;
		// Opened from an invoice: back to it, where the payment now shows. The
		// form is replaced in history rather than kept behind the invoice, so
		// Back cannot land on it and record the same payment twice.
		if (data.returnTo) {
			// eslint-disable-next-line svelte/no-navigation-without-resolve -- built by the loader from the invoice's id, never from the address bar.
			void goto(data.returnTo.href, { replaceState: true });
			return;
		}
		void goto(resolve('/(app)/records/[id]', { id: String(saved.id) }));
	}
</script>

<svelte:head><title>{title} - Akaun</title></svelte:head>

<DetailPage
	backHref={data.returnTo?.href ?? '/records'}
	backLabel={data.returnTo?.label ?? 'Records'}
	{dirty}
	{saving}
	saveLabel={data.advanceMode ? 'Record advance' : 'Save'}
	saveDisabled={data.advanceMode && !!advanceForm?.blockedBy()}
	onsave={save}
	onrevert={() => data.advanceMode ? advanceForm?.revert() : formRef?.revert()}
	dirtyNote={(data.advanceMode ? advanceForm?.blockedBy() : formRef?.blockedBy()) ?? 'Unsaved changes'}
>
	{#snippet hero()}
		<div class="detail-hero-eyebrow"><span>New</span></div>
		<h1 class="detail-hero-title">{title}</h1>
		{#if error}<p class="hero-error">{error}</p>{/if}
	{/snippet}

	{#snippet actions()}
		{#if !data.advanceMode && data.direction === 'we-receive' && !data.returnTo}
			<a class="sheet-btn" href={resolve('/(app)/records/new/payment?advance=1')}>Record a refundable advance</a>
		{/if}
	{/snippet}

	{#snippet main()}
		{#if data.advanceMode}
			<section class="detail-card">
				<div class="detail-card-head"><span class="detail-card-title">Payment details</span></div>
				<CustomerAdvanceForm
					bind:this={advanceForm}
					bind:dirty
					bind:saving
					bind:failure={error}
					currency={data.mainCurrency}
					accounts={data.accounts}
					defaultAccountId={data.defaultAccountId}
					viewQuotes={data.viewQuotes}
					initialQuote={data.sourceQuote}
					initialContact={data.contacts.find((contact) => contact.id === data.contactId) ?? null}
					onSaved={openSavedAdvance}
				/>
			</section>
		{:else}
			<PaymentForm
				bind:this={formRef}
				bind:dirty
				bind:saving
				bind:error
				direction={data.direction}
				accounts={data.accounts}
				contacts={data.contacts}
				defaultAccountId={data.defaultAccountId}
				settlementAccountId={data.settlementAccountId}
				contactId={data.contactId}
				preselectMovementId={data.preselectMovementId}
			/>
		{/if}
	{/snippet}
</DetailPage>

<style>
	.hero-error {
		background: var(--red-soft);
		color: var(--red);
		border-radius: 8px;
		padding: 8px 12px;
		font-size: 13px;
		margin: 8px 0 0;
	}
</style>
