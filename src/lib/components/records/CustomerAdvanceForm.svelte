<script lang="ts">
  import { resolve } from "$app/paths";
  import ContactSelect from "$lib/components/ui/ContactSelect.svelte";
  import { Input } from "$lib/components/ui/input/index.js";
  import { AccountSubType, QuotationStatus } from "$lib/enums.js";
  import { localToday } from "$lib/local-date.js";
  import { parseMinor } from "$lib/money-input.js";
  import { formatCurrencyAmount } from "$lib/currency.js";
  import type { RecordView } from "$lib/server/ledger/types.js";

  type Quote = {
    id: number;
    quotationNumber: string;
    contactId: number;
    status: number;
    currency: string;
    exchangeRate: number;
  };
  let {
    currency,
    accounts = [],
    initialContact = null,
    initialQuote = null,
    bankLine = null,
    viewQuotes,
    onSaved,
  }: {
    currency: string;
    accounts?: { id: number; name: string; subType: number | null }[];
    initialContact?: { id: number; legalName: string } | null;
    initialQuote?: { id: number; quotationNumber: string } | null;
    bankLine?: {
      id: number;
      amount: number;
      date: string;
      description: string;
    } | null;
    viewQuotes: boolean;
    onSaved: (record: RecordView) => void | Promise<void>;
  } = $props();

  const id = $props.id();
  let contactId = $state<number | null>(null);
  let bankId = $state<number | null>(null);
  let quoteId = $state<number | null>(null);
  let date = $state(localToday());
  let amount = $state("");
  let reference = $state("");
  let method = $state("");
  let quotes = $state<Quote[]>([]);
  let saving = $state(false);
  let failure = $state("");
  let retryAsSeparate = $state(false);
  let confirmNew = $state(false);
  let requestId = "";

  $effect(() => {
    contactId = initialContact?.id ?? null;
    quoteId = initialQuote?.id ?? null;
  });

  $effect(() => {
    if (bankLine) reference = bankLine.description.slice(0, 200);
  });

  $effect(() => {
    if (!viewQuotes || !contactId || initialQuote) return;
    const controller = new AbortController();
    fetch(`${resolve("/api/quotations")}?contactId=${contactId}`, {
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) return;
        const rows: Quote[] = await response.json();
        quotes = rows.filter(
          (quote) =>
            (quote.status === QuotationStatus.Accepted ||
              quote.status === QuotationStatus.Converted) &&
            quote.currency === currency &&
            quote.exchangeRate === 1,
        );
      })
      .catch(() => {});
    return () => controller.abort();
  });

  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (saving || !contactId) return;
    const parsed = parseMinor(amount);
    if (!bankLine && (!bankId || !date || !parsed.ok || parsed.minor <= 0)) {
      failure = "Choose an account and date, and enter a positive amount.";
      return;
    }
    const target = bankLine
      ? resolve("/api/reconciliation/lines/[lineId]/advance", {
          lineId: String(bankLine.id),
        })
      : resolve("/api/customer-advances");
    requestId ||= crypto.randomUUID();
    const common = {
      contactId,
      quoteId: quoteId ?? undefined,
      requestId,
      reference,
    };
    const payload = bankLine
      ? { ...common, confirmNew }
      : {
          ...common,
          kind: "receipt",
          bankAccountId: bankId,
          date,
          amountMinor: parsed.ok ? parsed.minor : 0,
          method,
          confirmNew,
        };
    saving = true;
    failure = "";
    try {
      const response = await fetch(target, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const result = await response.json();
      if (!response.ok) {
        failure =
          result.reason ?? result.error ?? "The advance could not be saved.";
        retryAsSeparate = response.status === 409 && result.code === "CONFLICT";
        return;
      }
      await onSaved(result);
    } catch {
      failure =
        "The result could not be confirmed. Retry to check whether it was saved.";
    } finally {
      saving = false;
    }
  }
</script>

<form class="advance-fields" onsubmit={save}>
  <div class="field">
    <label class="field-label" for="{id}-customer">Customer</label>
    <ContactSelect
      id="{id}-customer"
      bind:value={contactId}
      initialLabel={initialContact?.legalName ?? null}
      allowCreate={false}
      disabled={!!initialQuote}
      onChange={() => {
        quoteId = null;
        quotes = [];
      }}
    />
  </div>
  {#if initialQuote}
    <p>Quotation {initialQuote.quotationNumber}</p>
  {:else if quotes.length}
    <label class="field"
      ><span class="field-label">Quotation</span>
      <select bind:value={quoteId}>
        <option value={null}>No linked quotation</option>
        {#each quotes as quote (quote.id)}
          <option value={quote.id}>{quote.quotationNumber}</option>
        {/each}
      </select>
    </label>
  {/if}
  {#if bankLine}
    <p>
      {currency}
      {formatCurrencyAmount(bankLine.amount, currency)} · {bankLine.date}
    </p>
  {:else}
    <label class="field"
      ><span class="field-label">Receipt account</span>
      <select bind:value={bankId} required>
        <option value={null} disabled>Select account</option>
        {#each accounts.filter( (account) => [AccountSubType.Bank, AccountSubType.Cash, AccountSubType.Wallet].some((subType) => subType === account.subType), ) as account (account.id)}
          <option value={account.id}>{account.name}</option>
        {/each}
      </select>
    </label>
    <label class="field"
      ><span class="field-label">Amount ({currency})</span>
      <Input type="text" inputmode="decimal" bind:value={amount} required />
    </label>
    <label class="field"
      ><span class="field-label">Payment date</span>
      <Input type="date" bind:value={date} required />
    </label>
    <label class="field"
      ><span class="field-label">Payment method</span>
      <Input bind:value={method} maxlength={80} />
    </label>
  {/if}
  <label class="field"
    ><span class="field-label">Payment reference</span>
    <Input bind:value={reference} maxlength={200} />
  </label>
  {#if failure}<p class="form-error" role="alert">{failure}</p>{/if}
  {#if retryAsSeparate}
    <label
      ><input type="checkbox" bind:checked={confirmNew} /> This is a separate payment</label
    >
  {/if}
  <div>
    <button
      class="sheet-btn sheet-btn-primary"
      disabled={saving || !contactId || (retryAsSeparate && !confirmNew)}
    >
      {bankLine ? "Record and match advance" : "Record advance"}
    </button>
  </div>
</form>

<style>
  .advance-fields {
    display: grid;
    gap: 12px;
  }
  select {
    min-height: 36px;
    padding: 0 8px;
    border: 1px solid var(--border);
    border-radius: 6px;
  }
</style>
