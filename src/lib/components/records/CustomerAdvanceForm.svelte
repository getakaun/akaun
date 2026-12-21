<script lang="ts">
  import { untrack } from "svelte";
  import { resolve } from "$app/paths";
  import { toast } from "svelte-sonner";
  import ContactSelect from "$lib/components/ui/ContactSelect.svelte";
  import DatePicker from "$lib/components/ui/date-picker/DatePicker.svelte";
  import AccountSelect from "$lib/components/ledger/AccountSelect.svelte";
  import * as Select from "$lib/components/ui/select/index.js";
  import { Input } from "$lib/components/ui/input/index.js";
  import { Checkbox } from "$lib/components/ui/checkbox/index.js";
  import QuoteAdvanceWarning, {
    type QuoteAdvanceControls,
  } from "./QuoteAdvanceWarning.svelte";
  import { isAdvanceFundingAccount } from "./advance-funding-account.js";
  import { QuotationStatus } from "$lib/enums.js";
  import { formatDate } from "$lib/format.js";
  import { localToday } from "$lib/local-date.js";
  import { parseMinor, toMinor } from "$lib/money-input.js";
  import { formatCurrencyAmount } from "$lib/currency.js";
  import type { AccountView, RecordView } from "$lib/server/ledger/types.js";

  type Quote = {
    id: number;
    quotationNumber: string;
    status: number;
    currency: string;
    exchangeRate: number;
  };
  let {
    currency,
    accounts = [],
    defaultAccountId = null,
    initialContact = null,
    initialQuote = null,
    bankLine = null,
    viewQuotes,
    formId,
    // eslint-disable-next-line no-useless-assignment -- the parent reads this through bind:dirty.
    dirty = $bindable(false),
    saving = $bindable(false),
    failure = $bindable(""),
    onSaved,
  }: {
    currency: string;
    accounts?: AccountView[];
    defaultAccountId?: number | null;
    initialContact?: { id: number; legalName: string } | null;
    initialQuote?: { id: number; quotationNumber: string } | null;
    bankLine?: {
      id: number;
      amount: number;
      date: string;
      description: string;
    } | null;
    viewQuotes: boolean;
    formId?: string;
    dirty?: boolean;
    saving?: boolean;
    failure?: string;
    onSaved: (record: RecordView) => void | Promise<void>;
  } = $props();

  const id = $props.id();
  const fundingAccounts = $derived(accounts.filter(isAdvanceFundingAccount));
  const preferredAccount = $derived(
    fundingAccounts.find((account) => account.id === defaultAccountId)?.id ??
      [...fundingAccounts].sort(
        (a, b) => (a.code ?? a.id) - (b.code ?? b.id),
      )[0]?.id ??
      null,
  );
  let contactId = $state<number | null>(null);
  let bankId = $state<number | null>(null);
  let quoteId = $state<number | null>(null);
  let date = $state(localToday());
  let amount = $state("");
  let reference = $state("");
  let method = $state("");
  let quotes = $state<Quote[]>([]);
  let retryAsSeparate = $state(false);
  let confirmNew = $state(false);
  let requestId = "";
  let baseline = $state("");
  let quoteAdvance = $state<QuoteAdvanceControls | null>(null);
  const amountMinor = $derived.by(() => {
    if (bankLine) return toMinor(bankLine.amount, 1);
    const parsed = parseMinor(amount);
    return parsed.ok ? parsed.minor : 0;
  });

  function fingerprint() {
    return JSON.stringify([
      contactId,
      bankId,
      quoteId,
      date,
      amount,
      reference,
      method,
    ]);
  }

  function initialValues() {
    return {
      contact: initialContact?.id ?? null,
      quote: initialQuote?.id ?? null,
      account: preferredAccount,
      reference: bankLine?.description.slice(0, 200) ?? "",
    };
  }

  function reset(initial: ReturnType<typeof initialValues>) {
    contactId = initial.contact;
    quoteId = initial.quote;
    bankId = initial.account;
    date = localToday();
    amount = "";
    reference = initial.reference;
    method = "";
    retryAsSeparate = false;
    confirmNew = false;
    quoteAdvance?.clearConfirmation();
    failure = "";
    requestId = "";
    baseline = fingerprint();
    dirty = false;
  }

  export function revert() {
    reset(initialValues());
  }

  $effect(() => {
    const initial = initialValues();
    untrack(() => reset(initial));
  });

  $effect(() => {
    dirty = baseline !== "" && fingerprint() !== baseline;
  });

  $effect(() => {
    if (!viewQuotes || !contactId || initialQuote) return;
    const controller = new AbortController();
    fetch(resolve(`/api/quotations?contactId=${contactId}`), {
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok || controller.signal.aborted) return;
        const rows: Quote[] = await response.json();
        if (controller.signal.aborted) return;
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

  export function blockedBy(): string | null {
    if (!contactId) return "Choose a customer.";
    if (retryAsSeparate && !confirmNew)
      return "Confirm this is a separate payment.";
    if (quoteAdvance?.needsConfirmation())
      return "Confirm the advance above the quotation total.";
    if (bankLine) return null;
    const parsed = parseMinor(amount);
    if (!bankId) return "Choose a receipt account.";
    if (!parsed.ok || parsed.minor <= 0) return "Enter the amount received.";
    if (!date) return "Choose the payment date.";
    return null;
  }

  export async function submit(event?: SubmitEvent) {
    event?.preventDefault();
    if (saving) return;
    const blocked = blockedBy();
    if (blocked) {
      failure = blocked;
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
      confirmNew,
      confirmQuoteOverage: quoteAdvance?.hasConfirmation() || undefined,
    };
    const payload = bankLine
      ? common
      : {
          ...common,
          kind: "receipt",
          bankAccountId: bankId,
          date,
          amountMinor,
          method,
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
        const overQuotation =
          response.status === 409 &&
          result.issues?.some(
            (issue: { path: string[] }) =>
              issue.path[0] === "confirmQuoteOverage",
          );
        if (overQuotation) quoteAdvance?.showConfirmation();
        else
          retryAsSeparate =
            response.status === 409 && result.code === "CONFLICT";
        return;
      }
      if (result.advanceWarning && !quoteAdvance?.showsScheduleWarning())
        toast.warning(result.advanceWarning);
      baseline = fingerprint();
      dirty = false;
      await onSaved(result);
    } catch {
      failure =
        "The result could not be confirmed. Try again to check whether it was saved.";
    } finally {
      saving = false;
    }
  }
</script>

<form id={formId} onsubmit={submit}>
  {#if bankLine}
    <div class="bank-summary field">
      <strong class="num"
        >{currency} {formatCurrencyAmount(bankLine.amount, currency)}</strong
      >
      <span>{formatDate(bankLine.date)}</span>
      {#if bankLine.description}<p>{bankLine.description}</p>{/if}
    </div>
  {/if}
  {#if initialQuote && initialContact}
    <div class="field-grid field">
      <div>
        <span class="field-label">Customer</span><span class="field-static"
          >{initialContact.legalName}</span
        >
      </div>
      <div>
        <span class="field-label">Quotation</span><span class="field-static"
          >{initialQuote.quotationNumber}</span
        >
      </div>
    </div>
  {:else}
    <div class="field">
      <label class="field-label" for="{id}-customer">Customer</label>
      <ContactSelect
        id="{id}-customer"
        bind:value={contactId}
        initialLabel={initialContact?.legalName ?? null}
        allowCreate={false}
        disabled={saving}
        placeholder="Search customers…"
        onChange={() => {
          quoteId = null;
          quotes = [];
        }}
      />
    </div>
    {#if quotes.length}
      <div class="field">
        <label class="field-label" for="{id}-quote">Quotation</label>
        <Select.Root
          type="single"
          value={quoteId === null ? "none" : String(quoteId)}
          onValueChange={(value) =>
            (quoteId = value && value !== "none" ? Number(value) : null)}
          disabled={saving}
        >
          <Select.Trigger id="{id}-quote" class="w-full"
            >{quotes.find((quote) => quote.id === quoteId)?.quotationNumber ??
              "No linked quotation"}</Select.Trigger
          >
          <Select.Content class={bankLine ? "z-[70]" : undefined}>
            <Select.Item value="none" label="No linked quotation" />
            {#each quotes as quote (quote.id)}<Select.Item
                value={String(quote.id)}
                label={quote.quotationNumber}
              />{/each}
          </Select.Content>
        </Select.Root>
      </div>
    {/if}
  {/if}
  {#if !bankLine}
    <div class="field-grid field">
      <div>
        <label class="field-label" for="{id}-amount"
          >Amount received ({currency})</label
        >
        <Input
          id="{id}-amount"
          inputmode="decimal"
          placeholder="0.00"
          bind:value={amount}
          disabled={saving}
        />
      </div>
      <div>
        <span id="{id}-date" class="field-label">Payment date</span>
        <DatePicker
          name="advanceDate"
          bind:value={date}
          labelledBy="{id}-date"
          disabled={saving}
        />
      </div>
    </div>
    {#if fundingAccounts.length === 1}
      <div class="field">
        <span class="field-label">Receipt account</span>
        <span class="field-static">{fundingAccounts[0].name}</span>
      </div>
    {:else}
      <AccountSelect
        accounts={fundingAccounts}
        bind:value={bankId}
        name="{id}-receipt-account"
        label="Receipt account"
        {defaultAccountId}
        disabled={saving}
      />
    {/if}
    <div class="field">
      <label class="field-label" for="{id}-method">Payment method</label>
      <Input
        id="{id}-method"
        bind:value={method}
        maxlength={80}
        placeholder="Optional"
        disabled={saving}
      />
    </div>
  {/if}
  <div class="field">
    <label class="field-label" for="{id}-reference">Payment reference</label>
    <Input
      id="{id}-reference"
      bind:value={reference}
      maxlength={200}
      placeholder="Optional"
      disabled={saving}
    />
  </div>
  <QuoteAdvanceWarning
    bind:this={quoteAdvance}
    {quoteId}
    {amountMinor}
    disabled={saving}
  />
  {#if bankLine && failure}<p class="form-error" role="alert">{failure}</p>{/if}
  {#if retryAsSeparate}
    <label class="duplicate-confirm">
      <Checkbox bind:checked={confirmNew} disabled={saving} />
      <span>This is a separate payment</span>
    </label>
  {/if}
</form>

<style>
  .bank-summary {
    display: grid;
    grid-template-columns: 1fr auto;
    align-items: baseline;
    gap: 3px 12px;
    background: var(--muted);
    border-radius: var(--radius);
    padding: 12px;
    font-size: 12.5px;
    color: var(--muted-foreground);
  }
  .bank-summary strong {
    font-size: 16px;
    color: var(--foreground);
  }
  .bank-summary p {
    grid-column: 1 / -1;
    margin: 0;
    overflow-wrap: anywhere;
  }
  .duplicate-confirm {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
  }
  @media (max-width: 520px) {
    .field-grid {
      grid-template-columns: 1fr;
    }
  }
</style>
