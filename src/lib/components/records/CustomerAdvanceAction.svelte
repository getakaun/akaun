<script lang="ts">
  import { invalidateAll } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { Input } from "$lib/components/ui/input/index.js";
  import { AccountSubType } from "$lib/enums.js";
  import { localToday } from "$lib/local-date.js";
  import { parseMinor } from "$lib/money-input.js";

  let {
    kind,
    recordId,
    invoiceId = null,
    maxMinor = 0,
    accounts = [],
    quotes = [],
    quoteId = null,
  }: {
    kind: "application" | "refund" | "reverse" | "link";
    recordId: number;
    invoiceId?: number | null;
    maxMinor?: number;
    quotes?: { id: number; number: string }[];
    quoteId?: number | null;
    accounts?: { id: number; name: string; subType: number | null }[];
  } = $props();
  const label = $derived(
    kind === "application"
      ? "Apply advance"
      : kind === "refund"
        ? "Refund advance"
        : kind === "link"
          ? "Change linked quotation"
          : "Reverse transaction",
  );
  let open = $state(false);
  let amount = $state("");
  let date = $state(localToday());
  let bankAccountId = $state<number | null>(null);
  let reason = $state("");
  let selectedQuote = $state<number | null>(null);
  let busy = $state(false);
  let error = $state("");
  let requestId = "";

  function show() {
    amount = (maxMinor / 100).toFixed(2);
    date = localToday();
    reason = "";
    selectedQuote = quoteId;
    error = "";
    requestId = crypto.randomUUID();
    open = true;
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    const parsed = parseMinor(amount);
    if (
      kind !== "reverse" &&
      kind !== "link" &&
      (!parsed.ok || parsed.minor <= 0 || parsed.minor > maxMinor)
    ) {
      error = "Enter a positive amount up to the available balance.";
      return;
    }
    const payload =
      kind === "reverse"
        ? { kind, recordId, reason }
        : kind === "link"
          ? { kind, recordId, reason, quoteId: selectedQuote }
          : {
              kind,
              requestId,
              advanceRecordId: recordId,
              date,
              amountMinor: parsed.ok ? parsed.minor : 0,
              ...(kind === "application" ? { invoiceId } : { bankAccountId }),
            };
    busy = true;
    error = "";
    try {
      const response = await fetch(resolve("/api/customer-advances"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        error =
          body?.reason ?? body?.error ?? "The transaction could not be saved.";
        return;
      }
      open = false;
      await invalidateAll();
    } catch {
      error =
        "The result could not be confirmed. Refresh to check the transaction.";
    } finally {
      busy = false;
    }
  }
</script>

{#if !open}
  <button type="button" class="sheet-btn" onclick={show}>{label}</button>
{:else}
  <form class="action-fields" onsubmit={submit}>
    {#if kind === "reverse" || kind === "link"}
      {#if kind === "link"}
        <label class="field"
          ><span class="field-label">Quotation</span>
          <select
            bind:value={selectedQuote}
            class="h-9 rounded-md border bg-card px-2"
          >
            <option value={null}>No linked quotation</option>
            {#if quoteId && !quotes.some((quote) => quote.id === quoteId)}
              <option value={quoteId}>Current quotation</option>
            {/if}
            {#each quotes as quote (quote.id)}<option value={quote.id}
                >{quote.number}</option
              >{/each}
          </select>
        </label>
      {/if}
      <label class="field"
        ><span class="field-label"
          >{kind === "reverse"
            ? "Reason for reversal"
            : "Reason for changing quotation"}</span
        >
        <Input bind:value={reason} minlength={10} maxlength={2000} required />
      </label>
    {:else}
      <label class="field"
        ><span class="field-label">Amount</span><Input
          bind:value={amount}
          inputmode="decimal"
          required
        /></label
      >
      <label class="field"
        ><span class="field-label">Posting date</span><Input
          type="date"
          bind:value={date}
          required
        /></label
      >
      {#if kind === "refund"}
        <label class="field"
          ><span class="field-label">Refund account</span>
          <select
            bind:value={bankAccountId}
            required
            class="h-9 rounded-md border bg-card px-2"
          >
            <option value={null} disabled>Select account</option>
            {#each accounts.filter( (account) => [AccountSubType.Bank, AccountSubType.Cash, AccountSubType.Wallet].some((subType) => subType === account.subType), ) as account (account.id)}
              <option value={account.id}>{account.name}</option>
            {/each}
          </select>
        </label>
      {/if}
    {/if}
    {#if error}<p class="form-error" role="alert">{error}</p>{/if}
    <div class="flex flex-wrap gap-2">
      <button class="sheet-btn sheet-btn-primary" disabled={busy}
        >{label}</button
      >
      <button
        class="sheet-btn"
        type="button"
        disabled={busy}
        onclick={() => (open = false)}>Cancel</button
      >
    </div>
  </form>
{/if}

<style>
  .action-fields {
    display: grid;
    gap: 8px;
    margin-top: 8px;
  }
</style>
