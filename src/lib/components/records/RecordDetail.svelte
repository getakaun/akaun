<script lang="ts">
	import CustomerAdvanceAction from "./CustomerAdvanceAction.svelte";
	import PaymentReceipt from "./PaymentReceipt.svelte";
  import RecordAssets from '$lib/components/assets/RecordAssets.svelte';
	import { goto, invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { Ban, ChevronRight, FileText, Receipt, Scale, Undo2, Users } from '@lucide/svelte';
	import { toast } from 'svelte-sonner';
	import DetailPage from '$lib/components/ui/DetailPage.svelte';
	import ConfirmDialog from '$lib/components/ui/ConfirmDialog.svelte';
	import StatusBadge from '$lib/components/ui/StatusBadge.svelte';
	import AttachmentManager, { type Attachment } from '$lib/components/ui/AttachmentManager.svelte';
	import AuditTrail from '$lib/components/ui/AuditTrail.svelte';
	import RecordForm from '$lib/components/ledger/RecordForm.svelte';
	import RecordLock from '$lib/components/ledger/RecordLock.svelte';
	import {
		getClosingBoundary,
		periodClosedThroughFor,
		MONTH_CLOSED_REASON
	} from '$lib/closing-context.js';
	import ReimbursementDetails from './ReimbursementDetails.svelte';
	import ReimbursementReversalDialog from './ReimbursementReversalDialog.svelte';
	import ContactCorrectionDialog from './ContactCorrectionDialog.svelte';
	import RecordActions from './RecordActions.svelte';
	import AllocationCorrectionDialog from './AllocationCorrectionDialog.svelte';
	import DateCorrectionDialog from './DateCorrectionDialog.svelte';
	import ReimbursementAmountCorrectionDialog from './ReimbursementAmountCorrectionDialog.svelte';
	import VoidRecordDialog from './VoidRecordDialog.svelte';
	import SettlementList, {
		type SettlementLink
	} from '$lib/components/ledger/SettlementList.svelte';
	import { reimbursementEntryLabel } from '$lib/reimbursement-labels.js';
	import { statusLabelFor } from '$lib/components/ledger/record-status.js';
	import { createResourceStream } from '$lib/sse.js';
	import { formatDate, formatMinor } from '$lib/format.js';
	import { LedgerRecordKind, AccountSubType } from '$lib/enums.js';
	import type { loadRecordDetail } from '$lib/server/loaders/records.js';
	import type { RecordView } from '$lib/server/ledger/types.js';

	/**
	 * One record, on its own page.
	 *
	 * The drawer this replaces was fifteen sections in a 456px column: the amount
	 * and the status — the two things somebody opens a record to see — scrolled
	 * out of view before the first field. Here the record is on the left and
	 * everything it touches is on the right, and neither is below the other.
	 */
	let { data }: { data: Awaited<ReturnType<typeof loadRecordDetail>> } = $props();

	// Writable-derived: a fresh server load replaces it, and a stream event can
	// still patch it in place.
	let record = $derived<RecordView>(data.record);
	const closingBoundary = getClosingBoundary();
	const periodClosedThrough = $derived(
		periodClosedThroughFor(record.date, record.periodClosedThrough, closingBoundary)
	);
	const periodClosed = $derived(periodClosedThrough !== null);
	let attachments = $derived<Attachment[]>(data.attachments as Attachment[]);
	let settlementLinks = $derived<SettlementLink[]>(data.displayLinks);
	let reimbursement = $derived(data.reimbursement);
	let historicalLinks = $derived(data.historicalLinks);
	let historyDeleteReason = $derived(data.allocationHistoryDeleteReason);
	let refreshVersion = 0;
	let relationsError = $state('');

	// Structural types, the house convention for `bind:this` on a component.
	let formRef = $state<{
		submit: () => Promise<RecordView | null>;
		revert: () => void;
		blockedBy: () => string | null;
	} | null>(null);
	let dirty = $state(false);
	let saving = $state(false);
	let error = $state('');
	let deleteDialogOpen = $state(false);
	let dateCorrectionOpen = $state(false);
	let amountCorrectionOpen = $state(false);
	let recipientCorrectionOpen = $state(false);
	let voidDialogOpen = $state(false);
	let reversalGroupId = $state<number | null>(null);
	let correctionSettlementId = $state<number | null>(null);
	let auditTrailRef = $state<{ refresh: () => Promise<void> } | null>(null);
	$effect(() => {
		if (!periodClosed) return;
		dateCorrectionOpen = false;
		amountCorrectionOpen = false;
		recipientCorrectionOpen = false;
		deleteDialogOpen = false;
		voidDialogOpen = false;
		reversalGroupId = null;
	});

	const KIND_TITLES: Record<number, string> = {
		[LedgerRecordKind.Expense]: 'Expense',
		[LedgerRecordKind.Income]: 'Income',
		[LedgerRecordKind.Transfer]: 'Transfer',
		[LedgerRecordKind.Payment]: 'Payment',
		[LedgerRecordKind.OpeningBalance]: 'Opening balance',
		[LedgerRecordKind.InvoiceIssue]: 'Invoice',
		[LedgerRecordKind.Journal]: 'Journal entry',
		[LedgerRecordKind.Reversal]: 'Void reversal'
	};

	const kindLabel = $derived(
		reimbursement.generatedRole
			? reimbursementEntryLabel(reimbursement.generatedRole)
			: (KIND_TITLES[record.kind] ?? 'Record')
	);
	const recordDescription = $derived(
		reimbursement.generated
			? (reimbursement.groups
					.flatMap((group) => group.entries)
					.find((entry) => entry.recordId === record.id)?.description ?? record.description)
			: record.description
	);
	/**
	 * An invoice's issue posting belongs to the invoice: it is changed there and
	 * removed by cancelling it. The server refuses both here too.
	 */
	const fromInvoice = $derived(record.kind === LedgerRecordKind.InvoiceIssue);
	/**
	 * A voided record and the reversal that voids it are both final: nothing on
	 * either is edited, corrected, deleted or voided again. The server refuses
	 * every one of those; the page stops offering them.
	 */
	const voided = $derived(record.voidedByRecordId !== null);
	const isReversal = $derived(record.reversesRecordId !== null);
	const inVoidPair = $derived(voided || isReversal);
	const voidRelation = $derived(data.voidRelation);
	const voidRelationTitle = $derived(
		voidRelation
			? [voidRelation.recordNumber, voidRelation.description].filter(Boolean).join(' · ') ||
					`Record #${voidRelation.id}`
			: ''
	);
	// Loaded with the page, then re-read by every `refreshSettlements()` — after a
	// Correct allocation here, or a settlement change from another tab — because
	// reversing the allocation is exactly what unblocks a void.
	let liveVoidBlockedReason = $derived(data.voidBlockedReason ?? null);
	const voidBlockedReason = $derived(
		periodClosed ? MONTH_CLOSED_REASON : liveVoidBlockedReason
	);
	const canCorrectDate = $derived(
		data.perms.change &&
			!reimbursement.generated &&
			data.perms.correctDate &&
			!inVoidPair &&
			record.locked &&
			!record.reconciled &&
			(record.kind === LedgerRecordKind.Expense || record.kind === LedgerRecordKind.Income)
	);
	const deleteBlockedReason = $derived(
		periodClosed
			? MONTH_CLOSED_REASON
			: fromInvoice
				? 'Cancel the invoice instead'
				: (data.fixedAssetDeletionReason ?? historyDeleteReason ?? (record.locked ? (record.lockedReason ?? '') : null))
	);
	const isPayment = $derived(record.kind === LedgerRecordKind.Payment);
	const paymentControl = $derived(
		isPayment
			? record.movements.find(
					(m) =>
						m.accountSubType === AccountSubType.AccountsPayable ||
						m.accountSubType === AccountSubType.Receivable
				)
			: null
	);
	const canCorrectPayee = $derived(
		isPayment &&
			!!paymentControl &&
			paymentControl.amountMinor > 0 &&
			paymentControl.accountSubType === AccountSubType.AccountsPayable &&
			data.perms.change &&
			data.perms.correctPaymentRecipient &&
			data.perms.add
	);
	const canCorrectContact = $derived(
		!inVoidPair &&
			(canCorrectPayee ||
				(record.kind === LedgerRecordKind.Expense &&
					!reimbursement.generated &&
					data.perms.change &&
					data.perms.correctContact))
	);
	const creditPayment = $derived(
		!!paymentControl &&
			record.contactId !== null &&
			(paymentControl.accountSubType === AccountSubType.AccountsPayable
				? paymentControl.amountMinor > 0
				: paymentControl.amountMinor < 0)
	);
	const creditAvailable = $derived(
		!inVoidPair && creditPayment && record.outstandingMinor > 0
	);
	const refundHref = $derived(
		`${resolve('/(app)/records/new/payment')}?contactId=${record.contactId}&settlementAccountId=${paymentControl?.accountId}&direction=${paymentControl?.accountSubType === AccountSubType.AccountsPayable ? 'refund-received' : 'refund-paid'}`
	);
	const settlementsLabel = $derived(isPayment ? 'Allocated to' : 'Payments applied');
	const contact = $derived(data.contacts.find((c) => c.id === record.contactId) ?? null);
	// A batch payment names no single contact of its own — each settlement it
	// creates carries its own instead (CLAUDE.md's ledger notes, FR-008). Only
	// meaningful for a payment; every other kind with no contact just has none.
	const batchContactCount = $derived(
		record.kind === LedgerRecordKind.Payment && record.contactId === null
			? new Set(
					settlementLinks.map((l) => l.otherContactId).filter((id): id is number => id !== null)
				).size
			: 0
	);

	async function save() {
		if (periodClosed) return;
		const saved = await formRef?.submit();
		if (saved) {
			record = saved;
			auditTrailRef?.refresh();
		}
	}

	async function remove() {
		if (periodClosed) return;
		error = '';
		const res = await fetch(`/api/records/${record.id}`, { method: 'DELETE' });
		if (!res.ok) {
			const body = await res.json().catch(() => null);
			error = body?.reason ?? body?.error ?? 'That could not be deleted.';
			return;
		}
		void goto(resolve('/(app)/records'), { replaceState: true });
	}

	/**
	 * Takes one payment back off this record (FR-017). The record's own paid
	 * figure comes back over the stream, so only the list is corrected here —
	 * read again rather than filtered, because taking back one part of a batch
	 * payment (no contact) takes back all of it.
	 */
	function undoPayment(link: SettlementLink) {
		correctionSettlementId = link.settlementId;
	}

	/**
	 * After a void: the loader carries the relation, the reason and the blocked
	 * reasons, so it is read again rather than patched here.
	 */
	async function afterVoid() {
		toast.success('The record was voided.');
		await invalidateAll();
		void auditTrailRef?.refresh();
	}

	async function refreshSettlements() {
		const requestedId = record.id;
		const version = ++refreshVersion;
		try {
			const res = await fetch(`/api/records/${requestedId}/settlements`);
			if (!res.ok)
				throw new Error(
					'Could not refresh reimbursement details. Reload this page to see the latest amounts.'
				);
			const body = await res.json();
			if (version !== refreshVersion || record.id !== requestedId) return;
			record = body.record;
			settlementLinks = body.displayLinks;
			reimbursement = body.reimbursement;
			historicalLinks = body.historicalLinks;
			historyDeleteReason = body.allocationHistoryDeleteReason;
			liveVoidBlockedReason = body.voidBlockedReason ?? null;
			relationsError = '';
		} catch (cause) {
			if (version === refreshVersion && record.id === requestedId)
				relationsError =
					cause instanceof Error ? cause.message : 'Could not refresh reimbursement details.';
		}
	}

	// The shared registry, so list → record → back reuses one connection instead
	// of reconnecting (CLAUDE.md § SSE-only). It subscribes in `onMount` itself,
	// so this is called at init and never from an `$effect`.
	createResourceStream<{
		type: string;
		record?: RecordView;
		id?: number;
		recordIds?: number[];
	}>('/api/records/stream', (m) => {
		if (m.type === 'record-update' && m.record?.id === record.id) {
			// Voided from another tab or an MCP client: the relation card and the
			// banner's reason come from the loader, so read it again.
			const newlyVoided = m.record.voidedByRecordId !== record.voidedByRecordId;
			record = m.record;
			if (newlyVoided) void invalidateAll();
			void refreshSettlements();
		} else if (m.type === 'record-deleted' && m.id === record.id) {
			// Staying on the page of a record that is gone is worse than a drawer
			// closing. `replaceState` so the back button cannot land here either.
			toast.success('That record was deleted.');
			void goto(resolve('/(app)/records'), { replaceState: true });
		} else if (
			(m.type === 'settlement-changed' &&
				m.recordIds?.some(
					(id) => id === record.id || reimbursement.relatedRecordIds.includes(id)
				)) ||
			(m.type === 'record-update' &&
				m.record &&
				reimbursement.relatedRecordIds.includes(m.record.id))
		) {
			void refreshSettlements();
		}
	});
</script>

{#if correctionSettlementId !== null}
	<AllocationCorrectionDialog
		settlementId={correctionSettlementId}
		canReplace={data.perms.add}
		onclose={() => {
			correctionSettlementId = null;
		}}
		oncorrected={() => {
			void refreshSettlements();
			void auditTrailRef?.refresh();
		}}
	/>
{/if}

{#if reversalGroupId !== null}<ReimbursementReversalDialog
		groupId={reversalGroupId}
		onclose={() => (reversalGroupId = null)}
		onreversed={() => {
			void refreshSettlements();
			void auditTrailRef?.refresh();
		}}
	/>{/if}
{#if recipientCorrectionOpen}
	<ContactCorrectionDialog
		recordId={record.id}
		expense={record.kind === LedgerRecordKind.Expense}
		contacts={data.contacts}
		onclose={() => (recipientCorrectionOpen = false)}
		oncorrected={() => {
			window.location.reload();
		}}
	/>
{/if}

<svelte:head><title>{recordDescription || kindLabel} - Akaun</title></svelte:head>

{#snippet recordFields()}
	<RecordForm
		bind:this={formRef}
		bind:dirty
		bind:saving
		record={reimbursement.generated ? { ...record, description: recordDescription } : record}
		accounts={data.accounts}
		categories={data.categories}
		allAccounts={data.allAccounts}
		contacts={data.contacts}
		defaultAccountId={data.defaultAccountId}
		lastForeignCurrencyExpense={data.lastForeignCurrencyExpense}
		lastForeignCurrencyIncome={data.lastForeignCurrencyIncome}
		canChange={data.perms.change && !data.advance && !data.receipt && !fromInvoice && !reimbursement.generated && !inVoidPair}
		canAdjust={data.perms.adjustments}
	/>
{/snippet}

<DetailPage
	backHref="/records"
	backLabel="Records"
	{dirty}
	{saving}
	saveDisabled={periodClosed}
	onsave={save}
	onrevert={() => formRef?.revert()}
	dirtyNote={formRef?.blockedBy() ?? 'Unsaved changes'}
>
	{#snippet actions()}
		<RecordActions
			canCorrectAmount={data.reimbursementAmountCorrection !== null && !inVoidPair}
			amountBlockedReason={data.reimbursementAmountCorrection?.blockedReason ?? null}
			blockedReason={periodClosed ? MONTH_CLOSED_REASON : null}
			{canCorrectContact}
			{canCorrectDate}
			canDelete={data.perms.delete && !data.advance && !data.receipt && !reimbursement.generated && !inVoidPair}
			{deleteBlockedReason}
			canVoid={data.perms.void && !data.advance && !inVoidPair}
			{voidBlockedReason}
			{dirty}
			{saving}
			dialogOpen={recipientCorrectionOpen ||
				dateCorrectionOpen ||
				amountCorrectionOpen ||
				voidDialogOpen ||
				deleteDialogOpen}
			onaction={(action) => {
				if (periodClosed) return;
				if (action === 'contact') recipientCorrectionOpen = true;
				else if (action === 'date') dateCorrectionOpen = true;
				else if (action === 'amount') amountCorrectionOpen = true;
				else if (action === 'void') voidDialogOpen = true;
				else deleteDialogOpen = true;
			}}
		/>
	{/snippet}

	{#snippet hero()}
		<div class="detail-hero-eyebrow">
			<span
				>{kindLabel}<RecordLock
					{periodClosedThrough}
					locked={record.locked}
					lockedReason={record.lockedReason}
				/></span
			>
			<span>·</span>
			<span>{formatDate(record.date)}</span>
			{#if record.recordNumber}
				<span>·</span><span>{record.recordNumber}</span>
			{/if}
		</div>
		<h1 class="detail-hero-title">{recordDescription || kindLabel}</h1>
		<div class="detail-hero-figure">
			<span class="detail-hero-amount">{formatMinor(record.amountMinor)}</span>
			<!-- Moving money between two accounts you hold owes nobody anything, so
			     "paid" is not a state it can be in (FR-007). -->
			{#if data.advance?.kind === 'receipt' && !inVoidPair}
				<StatusBadge status="received" />
			{:else if (!data.advance && record.kind !== LedgerRecordKind.Transfer) || inVoidPair}
				<StatusBadge status={statusLabelFor(record)} />
				{#if record.outstandingMinor > 0 && !inVoidPair}
					<span class="detail-hero-note">
						{formatMinor(record.outstandingMinor)}
						{creditAvailable ? 'available credit' : 'outstanding'}
					</span>
				{/if}
			{/if}
		</div>
		{#if isPayment && paymentControl}
			<p class="text-muted-foreground mt-2 text-sm">
				Applied {formatMinor(
					Math.max(0, Math.abs(paymentControl.amountMinor) - record.outstandingMinor)
				)}
				{#if creditPayment}
					· Available credit {formatMinor(record.outstandingMinor)}{/if}
			</p>
		{/if}
		{#if reimbursement.groups.some((group) => group.reversedAt)}
			<p class="mt-2 text-sm font-semibold">Reimbursement reversed · see details below</p>
		{/if}
		{#if inVoidPair}
			<div class="void-banner" role="status">
				<Ban size={16} aria-hidden="true" />
				<div>
					<p class="void-banner-title">
						{#if voided}
							Voided. A reversal on the same date cancels this record, so reports read as if it
							never happened.
						{:else}
							This reversal voids another record. Together they net to zero in every report.
						{/if}
					</p>
					{#if voidRelation?.reason}
						<p class="void-banner-reason">Reason: {voidRelation.reason}</p>
					{/if}
					{#if voidRelation}
						<a
							class="void-banner-link"
							href={resolve('/(app)/records/[id]', { id: String(voidRelation.id) })}
							>{voided ? 'View the reversal' : 'View the voided record'}</a
						>
					{/if}
					<p class="void-banner-reason">Both records are read-only. A void cannot be undone.</p>
				</div>
			</div>
		{/if}
		{#if error}<p class="hero-error">{error}</p>{/if}
	{/snippet}

	{#snippet main()}
		{#if canCorrectDate && !periodClosed}
			<p class="text-muted-foreground mb-3 text-sm">
				To correct only this settled date, use Correct date. A reason and review are required.
			</p>
		{/if}
		{#if reimbursement.generated}
			<p class="text-muted-foreground mb-3 text-sm">
				This entry links the expenses to the person being reimbursed. It does not represent another
				bank payment. The accounting entry is read-only.
			</p>
			{#each reimbursement.groups as group (group.id)}
				{#if group.paymentRecordId}
					<a
						class="sheet-btn mb-3"
						href={resolve('/(app)/records/[id]', {
							id: String(group.paymentRecordId)
						})}>View original payment #{group.paymentRecordId}</a
					>
				{/if}
			{/each}
		{/if}

		{#if reimbursement.generated}<details class="detail-card">
				<summary>Accounting entry fields</summary>
				{@render recordFields()}
			</details>{:else}{@render recordFields()}{/if}
	{/snippet}

	{#snippet rail()}
		{#if data.assetData}<RecordAssets data={data.assetData} disabled={dirty || saving} />{/if}
		{#if contact}
			<section class="detail-card">
				<div class="detail-card-head">
					<span class="detail-card-title"
						>{record.expensePaymentSource === 'personal' ? 'Paid personally by' : 'Contact'}</span
					>
				</div>
				<button
					class="related-link ob-card"
					onclick={() => goto(resolve('/(app)/contacts/[id]', { id: String(contact.id) }))}
				>
					<span class="ob-icon"><Users size={15} /></span>
					<span class="ob-main">
						<span class="ob-title">{contact.legalName}</span>
						<span class="ob-sub">Contact ledger: receivables and payables</span>
					</span>
					<ChevronRight size={14} color="var(--muted-foreground)" />
				</button>
			</section>
		{:else if batchContactCount > 0}
			<section class="detail-card">
				<div class="detail-card-head">
					<span class="detail-card-title">Contact</span>
				</div>
				<div class="ob-card ob-card-static">
					<span class="ob-icon"><Users size={15} /></span>
					<span class="ob-main">
						<span class="ob-title">{batchContactCount} contacts</span>
						<span class="ob-sub">Batch payment allocated to several contacts. See below.</span>
					</span>
				</div>
			</section>
		{/if}

		{#if record.supplierContactId && record.supplierContactName}
			<section class="detail-card">
				<div class="detail-card-head"><span class="detail-card-title">Supplier</span></div>
				<a
					class="related-link ob-card"
					href={resolve('/(app)/contacts/[id]', { id: String(record.supplierContactId) })}
				>
					<span class="ob-main"
						><span class="ob-title">{record.supplierContactName}</span><span class="ob-sub"
							>Where this purchase was made</span
						></span
					>
					<ChevronRight size={14} />
				</a>
			</section>
		{/if}

		<PaymentReceipt recordId={record.id} receipt={data.receipt} canIssue={data.canIssueReceipt} voided={inVoidPair} />
		{#if data.advance}
			{@const advance = data.advance}
			{@const canRefund = data.perms.add && (advance.balance?.unappliedMinor ?? 0) > 0}
			{@const canLink = advance.linkableQuotes && advance.balance && advance.balance.appliedMinor === 0 &&
				advance.balance.unappliedMinor > 0 && (advance.quoteId || advance.linkableQuotes.length)}
			{@const canReverse = !inVoidPair && !periodClosed && data.perms.add &&
				(advance.kind === 'application' ? data.perms.correctAllocations || data.perms.delete : data.perms.void)}
			{#if advance.balance || advance.quoteId || advance.advanceRecordId || advance.invoiceId || canReverse}
				<section class="detail-card">
					<div class="detail-card-head"><span class="detail-card-title">Customer advance</span></div>
					{#if advance.balance}
						<div class="detail-list">
							<div class="detail-row"><span class="detail-key">Applied</span><span class="detail-val num text-right">{formatMinor(advance.balance.appliedMinor)}</span></div>
							<div class="detail-row"><span class="detail-key">Refunded</span><span class="detail-val num text-right">{formatMinor(advance.balance.refundedMinor)}</span></div>
							<div class="detail-row"><span class="detail-key">Available</span><span class="detail-val num strong text-right">{formatMinor(advance.balance.unappliedMinor)}</span></div>
						</div>
					{/if}
					{#if advance.quoteId || advance.advanceRecordId || advance.invoiceId}
						<div class="mt-3 grid gap-2">
							{#if advance.quoteId}
								<button type="button" class="related-link ob-card"
									onclick={() => goto(resolve('/(app)/quotations/[id]', { id: String(advance.quoteId) }))}>
									<span class="ob-icon"><FileText size={15} /></span><span class="ob-main"><span class="ob-title">Linked quotation</span></span>
									<ChevronRight size={14} color="var(--muted-foreground)" />
								</button>
							{/if}
							{#if advance.advanceRecordId}
								<button type="button" class="related-link ob-card"
									onclick={() => goto(resolve('/(app)/records/[id]', { id: String(advance.advanceRecordId) }))}>
									<span class="ob-icon"><Receipt size={15} /></span><span class="ob-main"><span class="ob-title">Original advance</span></span>
									<ChevronRight size={14} color="var(--muted-foreground)" />
								</button>
							{/if}
							{#if advance.invoiceId}
								<button type="button" class="related-link ob-card"
									onclick={() => goto(resolve('/(app)/invoices/[id]', { id: String(advance.invoiceId) }))}>
									<span class="ob-icon"><FileText size={15} /></span><span class="ob-main"><span class="ob-title">Applied invoice</span></span>
									<ChevronRight size={14} color="var(--muted-foreground)" />
								</button>
							{/if}
						</div>
					{/if}
					{#if canRefund || canLink || canReverse}
						<div class="mt-3 flex flex-wrap gap-2">
							{#if canRefund && advance.balance}
								<CustomerAdvanceAction kind="refund" recordId={record.id}
									maxMinor={advance.balance.unappliedMinor} accounts={data.accounts} />
							{/if}
							{#if canLink && advance.linkableQuotes}
								<CustomerAdvanceAction kind="link" recordId={record.id} quoteId={advance.quoteId} quotes={advance.linkableQuotes} maxMinor={advance.balance?.unappliedMinor ?? 0} />
							{/if}
							{#if canReverse}<CustomerAdvanceAction kind="reverse" recordId={record.id} />{/if}
						</div>
					{/if}
				</section>
			{/if}
		{/if}


		<!--
			Shown wherever settling applies, empty or not: a payment can always be
			allocated, and a record that is still owed can always be paid. A record paid
			straight from an account reads paid with nothing to settle, so it has no card.
		-->
		{#if relationsError}<p role="alert" class="text-destructive text-sm">
				{relationsError}
			</p>{/if}
		{#if settlementLinks.length > 0 || isPayment || !record.paid}
			<section class="detail-card">
				<div class="detail-card-head">
					<span class="detail-card-title">{settlementsLabel}</span>
				</div>
				{#if creditAvailable}
					<p class="text-muted-foreground mb-3 text-sm">
						{formatMinor(record.outstandingMinor)} unallocated. Available for a future claim or refund.
					</p>
					{#if data.perms.add}
						<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- built above with resolve and fixed query parameters. -->
						<a class="sheet-btn mb-3" href={refundHref}>Record refund</a>
					{/if}
				{/if}
				<SettlementList
					links={settlementLinks}
					onundo={data.perms.correctAllocations && !data.advance && !inVoidPair ? undoPayment : undefined}
					emptyLabel={isPayment
						? 'This payment is not allocated to a record yet.'
						: 'No payments are applied yet.'}
				/>
			</section>
		{/if}

		{#if historicalLinks.length}
			<section class="detail-card">
				<details>
					<summary class="cursor-pointer text-sm font-medium"
						>Reversed allocations · {historicalLinks.length}</summary
					>
					<div class="mt-3"><SettlementList links={historicalLinks} /></div>
				</details>
			</section>
		{/if}

		<ReimbursementDetails
			{reimbursement}
			recordId={record.id}
			canReverse={data.perms.add && data.perms.delete && !inVoidPair}
			disabled={dirty || saving || periodClosed}
			onreverse={(groupId) => (reversalGroupId = groupId)}
		/>

		<section class="detail-card">
			<AttachmentManager
				apiBase="/api/records/{record.id}"
				bind:attachments
				canDelete={data.perms.delete && !reimbursement.generated && !inVoidPair}
				readOnly={periodClosed || inVoidPair}
				readOnlyReason={periodClosed
					? MONTH_CLOSED_REASON
					: 'A voided record and its reversal are read-only.'}
			/>
		</section>

		<!--
			Whether a bank line has been matched to this record. Stated, not linked:
			reconciling is reached from the account it belongs to, and a record
			touches two of them — there is no single account this could send the
			reader to (FR-048, D-06).
		-->
		<section class="detail-card">
			<div class="detail-card-head">
				<span class="detail-card-title">Bank</span>
			</div>
			<div class="ob-card ob-card-static">
				<span class="ob-icon" class:cleared={record.reconciled}><Scale size={15} /></span>
				<span class="ob-main">
					<span class="ob-title">
						{record.reconciled ? 'Reconciled' : 'Unreconciled'}
					</span>
					<span class="ob-sub">
						{record.reconciled
							? 'Matched to a bank statement line.'
							: 'Not matched to a bank statement line.'}
					</span>
				</span>
			</div>
		</section>

		{#if voidRelation}
			{@const otherId = voidRelation.id}
			<section class="detail-card">
				<div class="detail-card-head">
					<span class="detail-card-title">{voided ? 'Voided by' : 'Reverses'}</span>
				</div>
				<button
					type="button"
					class="related-link ob-card"
					onclick={() => goto(resolve('/(app)/records/[id]', { id: String(otherId) }))}
				>
					<span class="ob-icon"><Undo2 size={15} /></span>
					<span class="ob-main">
						<span class="ob-title">{voidRelationTitle}</span>
						<span class="ob-sub"
							>{voided ? 'The reversal' : 'The voided record'} · {formatDate(
								voidRelation.date
							)}</span
						>
					</span>
					<ChevronRight size={14} color="var(--muted-foreground)" />
				</button>
			</section>
		{/if}

		{#if data.purchaseOrder}
			{@const purchase = data.purchaseOrder}
			<section class="detail-card">
				<div class="detail-card-head"><span class="detail-card-title">Purchase order</span></div>
				<button type="button" class="related-link ob-card"
					onclick={() => goto(resolve('/(app)/purchase-orders/[id]', { id: String(purchase.id) }))}>
					<span class="ob-icon"><FileText size={15} /></span>
					<span class="ob-main">
						<span class="ob-title">{purchase.number}</span>
						<span class="ob-sub">{purchase.flagged ? 'Payment exception needs review' : purchase.charge ? 'Shipment charge' : 'Supplier bill'}</span>
					</span>
					<ChevronRight size={14} color="var(--muted-foreground)" />
				</button>
			</section>
		{/if}

		{#if fromInvoice && data.invoiceId !== null}
			{@const invoiceId = data.invoiceId}
			<section class="detail-card">
				<div class="detail-card-head">
					<span class="detail-card-title">Invoice</span>
				</div>
				<button
					type="button"
					class="related-link ob-card"
					onclick={() => goto(resolve('/(app)/invoices/[id]', { id: String(invoiceId) }))}
				>
					<span class="ob-icon"><FileText size={15} /></span>
					<span class="ob-main">
						<span class="ob-title">The invoice this came from</span>
						<span class="ob-sub">Issued invoices are changed on the invoice itself.</span>
					</span>
					<ChevronRight size={14} color="var(--muted-foreground)" />
				</button>
			</section>
		{/if}

		<section class="detail-card">
			<div class="detail-card-head">
				<span class="detail-card-title">History</span>
			</div>
			<AuditTrail bind:this={auditTrailRef} recordType="record" recordId={record.id} />
		</section>
	{/snippet}
</DetailPage>

{#if dateCorrectionOpen}
	<DateCorrectionDialog
		recordId={record.id}
		onclose={() => (dateCorrectionOpen = false)}
		oncorrected={() => {
			auditTrailRef?.refresh();
			toast.success('The record date was corrected.');
		}}
	/>
{/if}

{#if amountCorrectionOpen}
	<ReimbursementAmountCorrectionDialog
		recordId={record.id}
		onclose={() => (amountCorrectionOpen = false)}
		oncorrected={() => {
			auditTrailRef?.refresh();
			toast.success('The reimbursement amount was corrected.');
		}}
	/>
{/if}

{#if voidDialogOpen}
	<VoidRecordDialog
		recordId={record.id}
		onclose={() => (voidDialogOpen = false)}
		ondone={() => void afterVoid()}
	/>
{/if}

<ConfirmDialog
	bind:open={deleteDialogOpen}
	title="Delete this record?"
	description="This removes the record and its journal lines. It cannot be undone."
	confirmLabel="Delete"
	danger
	onConfirm={remove}
/>

<style>
	.hero-error {
		background: var(--red-soft);
		color: var(--red);
		border-radius: 8px;
		padding: 8px 12px;
		font-size: 13px;
		margin: 8px 0 0;
	}
	.void-banner {
		display: flex;
		gap: 10px;
		align-items: flex-start;
		margin: 12px 0 0;
		padding: 10px 12px;
		border-radius: 8px;
		background: var(--muted);
		border: 1px solid var(--border);
		font-size: 13px;
	}
	.void-banner-title {
		font-weight: 600;
		margin: 0;
	}
	.void-banner-reason {
		color: var(--muted-foreground);
		margin: 4px 0 0;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}
	.void-banner-link {
		display: inline-block;
		margin-top: 4px;
		color: var(--primary);
		text-decoration: underline;
	}
	.ob-card-static {
		cursor: default;
	}
	.ob-icon.cleared {
		background: var(--green-soft);
		color: var(--green);
	}
</style>
