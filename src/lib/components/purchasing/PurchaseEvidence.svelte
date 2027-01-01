<script lang="ts">
	import { resolve } from '$app/paths';
	import { Paperclip, Trash2 } from '@lucide/svelte';
	import { Button } from '$lib/components/ui/button/index.js';
	import { Input } from '$lib/components/ui/input/index.js';
	import * as Select from '$lib/components/ui/select/index.js';
	import { purchaseEvidenceKinds } from '$lib/purchase-orders.js';
	import type { PurchaseDetail } from '$lib/server/purchasing/queries.js';

	let {
		order,
		canUpdate,
		busy,
		send,
	}: {
		order: PurchaseDetail;
		canUpdate: boolean;
		busy: boolean;
		send: (url: string, init: RequestInit) => Promise<boolean>;
	} = $props();
	let open = $state(false);
	let kind = $state<string>(purchaseEvidenceKinds[0]);
	let shipment = $state('');
	const groups = $derived([
		...new Set(order.attachments.map((file) => file.shipment)),
	]);

	async function upload(event: SubmitEvent) {
		event.preventDefault();
		if (!(event.currentTarget instanceof HTMLFormElement)) return;
		const form = new FormData(event.currentTarget);
		form.set('kind', kind);
		if (
			await send(
				resolve('/api/purchase-orders/[id]/attachments', {
					id: String(order.id),
				}),
				{ method: 'POST', body: form },
			)
		) {
			open = false;
			shipment = '';
		}
	}
</script>

<section class="detail-card">
	<div class="detail-card-head">
		<span class="detail-card-title">Supporting documents</span>
		{#if canUpdate && !open}
			<Button
				variant="outline"
				size="sm"
				onclick={() => (open = true)}
				disabled={busy}><Paperclip size={14} /> Add file</Button
			>
		{/if}
	</div>
	{#if open}
		<form class="space-y-3" onsubmit={upload}>
			<div>
				<label class="field-label" for="po-doc-type">Document type</label>
				<Select.Root type="single" bind:value={kind}>
					<Select.Trigger id="po-doc-type" class="w-full">{kind}</Select.Trigger
					>
					<Select.Content
						>{#each purchaseEvidenceKinds as choice (choice)}<Select.Item
								value={choice}
							/>{/each}</Select.Content
					>
				</Select.Root>
			</div>
			<div>
				<label class="field-label" for="po-doc-shipment"
					>Shipment reference</label
				>
				<Input
					id="po-doc-shipment"
					name="shipment"
					list="po-shipments"
					bind:value={shipment}
				/>
				<datalist id="po-shipments">
					{#each new Set(order.receipts
							.map((receipt) => receipt.shipment)
							.filter(Boolean)) as known (known)}<option value={known}
						></option>{/each}
				</datalist>
			</div>
			<div>
				<label class="field-label" for="po-evidence">PDF, JPEG or PNG</label>
				<Input
					id="po-evidence"
					type="file"
					name="file"
					accept=".pdf,.jpeg,.jpg,.png"
					required
				/>
			</div>
			<div class="flex justify-end gap-2">
				<Button
					type="button"
					size="sm"
					variant="outline"
					onclick={() => (open = false)}>Cancel</Button
				>
				<Button type="submit" size="sm" disabled={busy}>Upload</Button>
			</div>
		</form>
	{:else if order.attachments.length === 0}
		<p class="text-muted-foreground text-sm">
			No supporting documents attached.
		</p>
	{/if}
	{#each groups as group (group)}
		<div class="mt-3 space-y-1">
			<p class="field-label">{group || 'Order documents'}</p>
			{#each order.attachments.filter((file) => file.shipment === group) as file (file.id)}
				{@const url = resolve(
					'/api/purchase-orders/[id]/attachments/[attachmentId]',
					{ id: String(order.id), attachmentId: String(file.id) },
				)}
				<div class="flex items-center gap-2 py-1">
					<Paperclip size={14} />
					<a
						class="text-primary min-w-0 flex-1 break-all text-sm"
						href={url}
						target="_blank"
						rel="noopener"
						>{file.filename}<span class="text-muted-foreground block text-xs"
							>{file.kind}</span
						></a
					>
					{#if order.status === 'draft' && canUpdate}
						<Button
							size="icon"
							variant="ghost"
							aria-label={`Remove ${file.filename}`}
							disabled={busy}
							onclick={() => void send(url, { method: 'DELETE' })}
							><Trash2 size={14} /></Button
						>
					{/if}
				</div>
			{/each}
		</div>
	{/each}
</section>
