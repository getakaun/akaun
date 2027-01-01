<script lang="ts">
	import { goto, invalidate } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { FilePen, FileText, Printer, Send, Trash2 } from '@lucide/svelte';
	import { Dialog } from 'bits-ui';
	import DetailPage from '$lib/components/ui/DetailPage.svelte';
	import AuditTrail from '$lib/components/ui/AuditTrail.svelte';
	import ConfirmDialog from '$lib/components/ui/ConfirmDialog.svelte';
	import StatusBadge from '$lib/components/ui/StatusBadge.svelte';
	import { Button } from '$lib/components/ui/button/index.js';
	import { Textarea } from '$lib/components/ui/textarea/index.js';
	import PurchaseOrderForm from '$lib/components/purchasing/PurchaseOrderForm.svelte';
	import PurchaseReceiving from '$lib/components/purchasing/PurchaseReceiving.svelte';
	import PurchaseBilling from '$lib/components/purchasing/PurchaseBilling.svelte';
	import PurchaseCosts from '$lib/components/purchasing/PurchaseCosts.svelte';
	import PurchaseEvidence from '$lib/components/purchasing/PurchaseEvidence.svelte';
	import { currencyDecimals, formatCurrencyAmount } from '$lib/currency.js';
	import { formatDate } from '$lib/format.js';
	import { localToday } from '$lib/local-date.js';
	import { quantityScale, type PurchaseDraft } from '$lib/purchase-orders.js';
	import { createResourceStream } from '$lib/sse.js';
	import type { PageData } from './$types.js';

	let { data }: { data: PageData } = $props();
	const order = $derived(data.order);
	const perms = $derived(data.perms);
	const revision = $derived(order.revisions[0]);
	const doc = $derived(order.document ?? order.draft);
	const title = $derived(revision?.number ?? `Draft #${order.id}`);
	const api = $derived(
		resolve('/api/purchase-orders/[id]', { id: String(order.id) }),
	);
	const summary = $derived(
		resolve('/api/purchase-orders/[id]/summary', { id: String(order.id) }),
	);
	let error = $state('');
	let busy = $state(false);
	let editing = $state(false);
	let draft = $state<PurchaseDraft | null>(null);
	let reason = $state('');
	let editVersion = $state(0);
	let initial = $state('');
	let issueDialog = $state(false);
	let deleteDialog = $state(false);
	let discardDialog = $state(false);
	let audit = $state<{ refresh: () => Promise<void> } | null>(null);
	const dirty = $derived(
		editing && JSON.stringify([draft, reason]) !== initial,
	);
	const lockedLines = $derived([
		...new Set(
			order.receipts
				.flatMap((receipt) => receipt.lines.map((line) => line.key))
				.concat(
					order.progress
						.filter((line) => line.billed > 0)
						.map((line) => line.key),
				),
		),
	]);

	type ReasonAction =
		| 'close'
		| 'cancel'
		| 'reverse-receipt'
		| 'unlink-bill'
		| 'clear-bill'
		| 'unlink-charge';
	const reasonLabels: Record<ReasonAction, string> = {
		close: 'Close purchase order',
		cancel: 'Cancel purchase order',
		'reverse-receipt': 'Reverse receipt',
		'unlink-bill': 'Unlink supplier bill',
		'unlink-charge': 'Unlink shipment charge',
		'clear-bill': 'Clear payment exception',
	};
	let reasonAction = $state<ReasonAction>('close');
	let reasonOpen = $state(false);
	let actionReason = $state('');
	let targetId = $state<number | undefined>();

	const quantity = (value: number) =>
		(value / 10 ** quantityScale).toLocaleString('en-MY', {
			maximumFractionDigits: quantityScale,
		});
	const amount = (value: number, currency: string) =>
		`${currency} ${formatCurrencyAmount(value, currency)}`;

	function requestReason(action: ReasonAction, id?: number) {
		reasonAction = action;
		targetId = id;
		actionReason = '';
		reasonOpen = true;
	}

	async function submitReason(event: SubmitEvent) {
		event.preventDefault();
		reasonOpen = false;
		await run({
			action: reasonAction,
			reason: actionReason,
			...(reasonAction === 'reverse-receipt'
				? { receiptId: targetId }
				: { linkId: targetId }),
		});
	}

	function edit() {
		const source = order.draft ?? order.document;
		if (!source) return;
		draft = JSON.parse(JSON.stringify(source));
		if (!draft) return;
		draft.supplierId = order.supplierId;
		if (revision && !order.draft) {
			draft.issueDate = localToday();
			if (draft.deliveryDate && draft.deliveryDate < draft.issueDate)
				draft.deliveryDate = '';
		}
		reason = order.amendmentReason ?? '';
		editVersion = order.version;
		initial = JSON.stringify([draft, reason]);
		editing = true;
		error = '';
	}

	async function request(url: string, options: RequestInit, refresh = true) {
		busy = true;
		error = '';
		try {
			const response = await fetch(url, options);
			if (!response.ok) {
				error =
					(await response.json().catch(() => ({}))).error ??
					'The purchase order could not be updated.';
				return false;
			}
			if (refresh) {
				await invalidate('akaun:purchase-orders');
				void audit?.refresh();
			}
			return true;
		} catch {
			error = 'The request failed. Reload the purchase order and try again.';
			return false;
		} finally {
			busy = false;
		}
	}

	function run(payload: Record<string, unknown>, version = order.version) {
		return request(api, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ ...payload, version }),
		});
	}

	async function save() {
		if (!draft) return;
		if (await run({ action: 'save', draft, reason }, editVersion))
			closeEditor();
	}

	function closeEditor() {
		editing = false;
		draft = null;
	}

	async function remove() {
		if (
			await request(
				`${api}?version=${order.version}`,
				{ method: 'DELETE' },
				false,
			)
		) {
			await goto(resolve('/(app)/purchase-orders'));
		}
	}

	createResourceStream<{ id?: number }>(
		'/api/purchase-orders/stream',
		(message) => {
			if (!message.id || message.id === order.id) {
				void invalidate('akaun:purchase-orders');
				void audit?.refresh();
			}
		},
	);
</script>

<svelte:head><title>{title} - Akaun</title></svelte:head>

<DetailPage
	backHref="/purchase-orders"
	backLabel="Purchase Orders"
	{editing}
	{dirty}
	saving={busy}
	saveLabel={revision ? 'Save amendment draft' : 'Save draft'}
	dirtyNote={revision ? 'Editing amendment' : 'Editing purchase order'}
	onsave={save}
	onrevert={closeEditor}
>
	{#snippet actions()}
		{#if !editing}
			{#if perms.delete && order.status === 'draft'}
				<button
					class="sheet-btn sheet-btn-delete"
					onclick={() => (deleteDialog = true)}
					disabled={busy}><Trash2 size={14} /> Delete</button
				>
			{/if}
			{#if revision}
				<a
					class="sheet-btn print-btn"
					href={resolve('/api/purchase-orders/[id]/pdf/[revision]', {
						id: String(order.id),
						revision: String(revision.revision),
					})}
					target="_blank"
					rel="noopener"><Printer size={14} /> Print</a
				>
			{/if}
			{#if perms.issue && order.status === 'issued' && !revision?.sentAt}
				<button
					class="sheet-btn"
					onclick={() => void run({ action: 'send' })}
					disabled={busy}><Send size={14} /> Mark as sent</button
				>
			{/if}
			{#if perms.update && (order.status === 'draft' || (order.status === 'issued' && perms.issue))}
				<button class="sheet-btn" onclick={edit} disabled={busy}
					><FilePen size={14} />{order.status === 'draft'
						? 'Edit'
						: order.draft
							? 'Edit amendment'
							: 'Amend'}</button
				>
			{/if}
			{#if perms.issue && order.draft}
				<button
					class="sheet-btn sheet-btn-primary"
					onclick={() => (issueDialog = true)}
					disabled={busy}
					>{revision ? 'Issue amendment' : 'Issue purchase order'}</button
				>
			{/if}
		{/if}
	{/snippet}

	{#snippet hero()}
		<div class="detail-hero-eyebrow">
			<span>{title}</span>{#if doc}<span>·</span><span
					>{formatDate(doc.issueDate)}</span
				>{/if}
		</div>
		<h1 class="detail-hero-title">{order.supplierName || 'Purchase order'}</h1>
		<div class="detail-hero-figure">
			{#if order.document}
				<span class="detail-hero-amount"
					>{amount(
						order.document.totalMinor /
							10 ** currencyDecimals(order.document.currency),
						order.document.currency,
					)}</span
				>
			{/if}
			<StatusBadge
				status={order.status === 'issued' ? 'purchase-issued' : order.status}
			/>
			{#if order.status === 'issued' && revision?.sentAt}<StatusBadge
					status="sent"
				/>{/if}
			{#if revision && order.draft}<span class="detail-hero-note"
					>Amendment draft</span
				>{/if}
		</div>
		{#if error}<p class="mt-2 text-sm text-destructive" role="alert">
				{error}
			</p>{/if}
	{/snippet}

	{#snippet main()}
		{#if editing && draft}
			<PurchaseOrderForm
				bind:draft
				bind:reason
				supplierName={order.supplierName}
				amending={!!revision}
				{lockedLines}
			/>
		{:else}
			{#if doc}
				<section class="detail-card">
					<div class="detail-card-head">
						<span class="detail-card-title">Line items</span>
					</div>
					<div class="overflow-x-auto">
						<table class="purchase-lines">
							<thead
								><tr
									><th>Item</th><th>Ordered</th><th>Unit price</th
									>{#if revision}<th>Accepted</th><th>Billed</th><th
											>Remaining</th
										>{/if}</tr
								></thead
							>
							<tbody>
								{#each doc.lines as line (line.key)}
									{@const progress = order.progress.find(
										(item) => item.key === line.key,
									)}
									<tr>
										<td
											><div class="font-medium">{line.description}</div>
											<span class="text-muted-foreground text-xs"
												>{[line.sku, line.unit]
													.filter(Boolean)
													.join(' · ')}</span
											></td
										>
										<td class="num">{line.quantity}</td>
										<td class="num whitespace-nowrap"
											>{doc.currency} {line.unitPrice}</td
										>
										{#if revision}<td class="num"
												>{quantity(progress?.accepted ?? 0)}</td
											><td class="num">{quantity(progress?.billed ?? 0)}</td>
											<td class="num"
												>{order.status === 'issued'
													? quantity(progress?.remaining ?? 0)
													: '—'}</td
											>{/if}
									</tr>
								{/each}
							</tbody>
						</table>
					</div>
				</section>
				{#if revision}
					<PurchaseReceiving
						{order}
						canReceive={perms.receive}
						{busy}
						{run}
						{requestReason}
					/>
					<PurchaseBilling
						{order}
						candidates={data.candidates}
						importBill={data.importBill}
						canMatch={perms.match}
						canClear={perms.clear}
						canImport={perms.import}
						{busy}
						{run}
						{requestReason}
					/>
					<PurchaseCosts
						{order}
						canMatch={perms.match}
						{busy}
						{run}
						{requestReason}
					/>
				{/if}
			{/if}
			<PurchaseEvidence
				{order}
				canUpdate={perms.update}
				{busy}
				send={request}
			/>
		{/if}
	{/snippet}

	{#snippet rail()}
		{#if doc}
			<section class="detail-card">
				<div class="detail-card-head">
					<span class="detail-card-title">Order details</span>
				</div>
				<dl class="space-y-3 text-sm">
					{#each [['Supplier reference', doc.reference], ['Expected delivery', doc.deliveryDate ? formatDate(doc.deliveryDate) : ''], ['Ship to', doc.shipTo], ['Incoterm', doc.incoterm], ['Payment terms', doc.terms], ['Notes', doc.notes], ['Close reason', order.closeReason]] as [label, value] (label)}
						{#if value}<div>
								<dt class="field-label">{label}</dt>
								<dd class="whitespace-pre-wrap break-words">{value}</dd>
							</div>{/if}
					{/each}
					{#if !doc.reference && !doc.deliveryDate && !doc.shipTo && !doc.incoterm && !doc.terms && !doc.notes && !order.closeReason}
						<div class="text-muted-foreground">
							No delivery details or terms specified.
						</div>
					{/if}
				</dl>
			</section>
		{/if}
		{#if revision}
			<section class="detail-card">
				<div class="detail-card-head">
					<span class="detail-card-title">Issued revisions</span>
				</div>
				{#each order.revisions as rev (rev.revision)}
					{@const pdf = resolve('/api/purchase-orders/[id]/pdf/[revision]', {
						id: String(order.id),
						revision: String(rev.revision),
					})}
					<div class="border-border flex items-start gap-2 border-b py-2">
						<FileText size={15} class="mt-0.5" />
						<div class="min-w-0 flex-1">
							<a
								class="text-primary text-sm font-medium"
								href={pdf}
								target="_blank"
								rel="noopener">{rev.number}</a
							>
							<p class="text-muted-foreground text-xs">
								{formatDate(rev.issueDate)} · {rev.sentAt ? 'Sent' : 'Issued'}
							</p>
							{#if rev.reason}<p class="text-muted-foreground text-xs">
									{rev.reason}
								</p>{/if}
						</div>
						<a
							class="text-muted-foreground text-xs underline"
							href={pdf}
							download>PDF</a
						>
					</div>
				{/each}
				<div class="mt-3 flex flex-wrap gap-2">
					<Button size="sm" variant="outline" href={summary}
						>Download summary</Button
					>
					{#if perms.issue && order.status === 'issued' && !editing}
						{#if order.draft}
							<Button
								size="sm"
								variant="ghost"
								disabled={busy}
								onclick={() => (discardDialog = true)}>Discard amendment</Button
							>
						{:else}
							<Button
								size="sm"
								variant="ghost"
								disabled={busy}
								onclick={() => requestReason('close')}>Close order</Button
							>
							{#if !order.receipts.some((receipt) => !receipt.reversedAt) && !order.billing.length && !order.costs?.charges.length}
								<Button
									size="sm"
									variant="ghost"
									disabled={busy}
									onclick={() => requestReason('cancel')}>Cancel order</Button
								>
							{/if}
						{/if}
					{/if}
				</div>
			</section>
		{/if}
		<section class="detail-card">
			<div class="detail-card-head">
				<span class="detail-card-title">Activity</span>
			</div>
			<AuditTrail
				recordType="purchase_order"
				recordId={order.id}
				bind:this={audit}
			/>
		</section>
	{/snippet}
</DetailPage>

<ConfirmDialog
	bind:open={issueDialog}
	title={revision ? 'Issue amendment?' : 'Issue purchase order?'}
	description="The issued PDF is saved with this revision and can be downloaded or shared with the supplier."
	confirmLabel="Issue"
	onConfirm={() => void run({ action: 'issue' })}
/>
<ConfirmDialog
	bind:open={deleteDialog}
	title="Delete draft purchase order?"
	description="The draft and its attachments will be removed."
	confirmLabel="Delete draft"
	danger
	onConfirm={() => void remove()}
/>
<ConfirmDialog
	bind:open={discardDialog}
	title="Discard this amendment?"
	description="The currently issued revision stays active."
	confirmLabel="Discard amendment"
	danger
	onConfirm={() => void run({ action: 'discard-amendment' })}
/>

<Dialog.Root bind:open={reasonOpen}>
	<Dialog.Portal>
		<Dialog.Overlay class="fixed inset-0 z-[60] bg-black/35" />
		<Dialog.Content
			class="bg-popover text-popover-foreground border-border fixed top-1/2 left-1/2 z-[60] w-[min(90vw,400px)] -translate-x-1/2 -translate-y-1/2 rounded-lg border p-5 shadow-lg"
		>
			<Dialog.Title class="text-[15px] font-semibold"
				>{reasonLabels[reasonAction]}</Dialog.Title
			>
			<form class="mt-3 space-y-3" onsubmit={submitReason}>
				<label class="field-label"
					>Reason *<Textarea
						bind:value={actionReason}
						required
						maxlength={1000}
					/></label
				>
				<div class="flex justify-end gap-2">
					<Button
						type="button"
						variant="outline"
						size="sm"
						onclick={() => (reasonOpen = false)}>Back</Button
					>
					<Button
						type="submit"
						size="sm"
						disabled={busy || !actionReason.trim()}>Confirm</Button
					>
				</div>
			</form>
		</Dialog.Content>
	</Dialog.Portal>
</Dialog.Root>

<style>
	.purchase-lines {
		width: 100%;
		border-collapse: collapse;
		font-size: 13px;
		text-align: left;
	}
	.purchase-lines th,
	.purchase-lines td {
		padding: 8px;
		border-bottom: 1px solid var(--border);
	}
	.purchase-lines th {
		color: var(--muted-foreground);
		font-size: 11px;
		font-weight: 600;
		text-transform: uppercase;
		white-space: nowrap;
	}
	.purchase-lines td:first-child {
		min-width: 130px;
	}
	.purchase-lines th:not(:first-child),
	.purchase-lines td:not(:first-child) {
		text-align: right;
	}
</style>
