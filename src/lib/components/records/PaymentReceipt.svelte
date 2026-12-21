<script lang="ts">
  import { invalidateAll } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { Download, Printer, ReceiptText } from "@lucide/svelte";
  import PaymentActionDialog from "./PaymentActionDialog.svelte";
  import StatusBadge from "$lib/components/ui/StatusBadge.svelte";
  import { formatDate } from "$lib/format.js";
  import { Input } from "$lib/components/ui/input/index.js";

  let {
    recordId,
    receipt,
    canIssue,
    voided,
  }: {
    recordId: number;
    receipt: { number: string; issueDate: string } | null;
    canIssue: boolean;
    voided: boolean;
  } = $props();
  const url = $derived(
    resolve("/api/records/[id]/receipt", { id: String(recordId) }),
  );
  let method = $state("");
  let working = $state(false);
  let failure = $state("");
  let editing = $state(false);
  const id = $props.id();

  async function issue(event: SubmitEvent) {
    event.preventDefault();
    if (working) return;
    working = true;
    failure = "";
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ method }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        failure =
          body?.reason ?? body?.error ?? "The receipt could not be issued.";
        return;
      }
      editing = false;
      await invalidateAll();
    } catch {
      failure =
        "The result could not be confirmed. Retry to check whether the receipt was issued.";
    } finally {
      working = false;
    }
  }
</script>

{#if receipt || (canIssue && !voided)}
  <section class="detail-card">
    <div class="detail-card-head">
      <span class="detail-card-title">Official receipt</span>
      {#if receipt && voided}<StatusBadge status="voided" />{/if}
    </div>
    {#if receipt}
      <div class="receipt-details">
        <span class="ob-icon"><ReceiptText size={16} /></span>
        <span class="ob-main">
          <span class="ob-title">{receipt.number}</span>
          <span class="ob-sub">Issued {formatDate(receipt.issueDate)}</span>
        </span>
      </div>
      <div class="mt-3 flex flex-wrap gap-2">
        <a class="sheet-btn" href={url} target="_blank" rel="noopener"
          ><Printer size={14} /> Preview &amp; print</a
        >
        <a
          class="sheet-btn"
          href={resolve("/api/records/[id]/receipt?download=1", {
            id: String(recordId),
          })}
        >
          <Download size={14} /> Download
        </a>
      </div>
    {:else}
      <PaymentActionDialog
        bind:open={editing}
        label="Issue receipt"
        description="Issue a numbered receipt for this payment."
        busy={working}
        error={failure}
        onStart={() => {
          method = "";
          failure = "";
        }}
        onSubmit={issue}
      >
        <div class="field">
          <label class="field-label" for="{id}-method">Payment method</label>
          <Input
            id="{id}-method"
            bind:value={method}
            maxlength={80}
            placeholder="Optional"
            disabled={working}
          />
        </div>
      </PaymentActionDialog>
    {/if}
  </section>
{/if}

<style>
  .receipt-details {
    display: flex;
    align-items: center;
    gap: 10px;
  }
</style>
