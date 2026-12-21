<script lang="ts">
  import { invalidateAll } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { toast } from "svelte-sonner";
  import { Input } from "$lib/components/ui/input/index.js";
  import * as Select from "$lib/components/ui/select/index.js";
  import DatePicker from "$lib/components/ui/date-picker/DatePicker.svelte";
  import AccountSelect from "$lib/components/ledger/AccountSelect.svelte";
  import { Textarea } from "$lib/components/ui/textarea/index.js";
  import PaymentActionDialog from "./PaymentActionDialog.svelte";
  import QuoteAdvanceWarning, {
    type QuoteAdvanceControls,
  } from "./QuoteAdvanceWarning.svelte";
  import { isAdvanceFundingAccount } from "./advance-funding-account.js";
  import { formatMinor } from "$lib/format.js";
  import type { AccountView } from "$lib/server/ledger/types.js";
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
    accounts?: AccountView[];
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
  const id = $props.id();
  const fundingAccounts = $derived(accounts.filter(isAdvanceFundingAccount));
  const description = $derived(
    {
      application: `Up to ${formatMinor(maxMinor)} can be applied to this invoice.`,
      refund: `Up to ${formatMinor(maxMinor)} is available to refund. Enter the amount sent back to the customer.`,
      reverse:
        "This backs out the posting and keeps it in the transaction history.",
      link: "Choose a quotation for this customer's advance.",
    }[kind],
  );
  let open = $state(false);
  let amount = $state("");
  let date = $state(localToday());
  let bankAccountId = $state<number | null>(null);
  let reason = $state("");
  let selectedQuote = $state<number | null>(null);
  let busy = $state(false);
  let error = $state("");
  let quoteAdvance = $state<QuoteAdvanceControls | null>(null);
  let requestId = "";

  function show() {
    amount = (maxMinor / 100).toFixed(2);
    date = localToday();
    reason = "";
    bankAccountId = fundingAccounts.length === 1 ? fundingAccounts[0].id : null;
    selectedQuote = quoteId;
    error = "";
    requestId = crypto.randomUUID();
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
          ? {
              kind,
              recordId,
              reason,
              quoteId: selectedQuote,
              confirmQuoteOverage: quoteAdvance?.hasConfirmation() || undefined,
            }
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
        if (
          response.status === 409 &&
          body?.issues?.some(
            (issue: { path: string[] }) =>
              issue.path[0] === "confirmQuoteOverage",
          )
        )
          quoteAdvance?.showConfirmation();
        error =
          body?.reason ?? body?.error ?? "The transaction could not be saved.";
        return;
      }
      if (kind === "link") {
        const body = await response.json();
        if (body.advanceWarning && !quoteAdvance?.showsScheduleWarning())
          toast.warning(body.advanceWarning);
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

<PaymentActionDialog
  bind:open
  {label}
  {description}
  {busy}
  {error}
  danger={kind === "reverse"}
  disabled={(kind === "refund" && !bankAccountId) ||
    Boolean(quoteAdvance?.needsConfirmation())}
  onStart={show}
  onSubmit={submit}
>
  {#if kind === "reverse" || kind === "link"}
    {#if kind === "link"}
      <div class="field">
        <label class="field-label" for="{id}-quote">Quotation</label>
        <Select.Root
          type="single"
          value={selectedQuote === null ? "none" : String(selectedQuote)}
          onValueChange={(value) =>
            (selectedQuote = value && value !== "none" ? Number(value) : null)}
          disabled={busy}
        >
          <Select.Trigger id="{id}-quote" class="w-full">
            {selectedQuote
              ? (quotes.find((quote) => quote.id === selectedQuote)?.number ??
                "Current quotation")
              : "No linked quotation"}
          </Select.Trigger>
          <Select.Content class="z-[80]">
            <Select.Item value="none" label="No linked quotation" />
            {#if quoteId && !quotes.some((quote) => quote.id === quoteId)}
              <Select.Item value={String(quoteId)} label="Current quotation" />
            {/if}
            {#each quotes as quote (quote.id)}<Select.Item
                value={String(quote.id)}
                label={quote.number}
              />{/each}
          </Select.Content>
        </Select.Root>
      </div>
      <QuoteAdvanceWarning
        bind:this={quoteAdvance}
        quoteId={open && selectedQuote !== quoteId ? selectedQuote : null}
        amountMinor={maxMinor}
        disabled={busy}
      />
    {/if}
    <div class="field">
      <label class="field-label" for="{id}-reason">Reason</label>
      <Textarea
        id="{id}-reason"
        bind:value={reason}
        rows={2}
        minlength={10}
        maxlength={2000}
        required
        disabled={busy}
      />
    </div>
  {:else}
    <div class="field">
      <label class="field-label" for="{id}-amount">Amount</label>
      <Input
        id="{id}-amount"
        bind:value={amount}
        inputmode="decimal"
        required
        disabled={busy}
      />
    </div>
    <div class="field">
      <span id="{id}-date" class="field-label">Posting date</span>
      <DatePicker
        name="advancePostingDate"
        bind:value={date}
        labelledBy="{id}-date"
        popoverClass="z-[80]"
        disabled={busy}
      />
    </div>
    {#if kind === "refund"}
      {#if fundingAccounts.length === 1}
        <div class="field">
          <span class="field-label">Refund account</span><span
            class="field-static">{fundingAccounts[0].name}</span
          >
        </div>
      {:else}
        <AccountSelect
          accounts={fundingAccounts}
          bind:value={bankAccountId}
          name="{id}-refund-account"
          label="Refund account"
          disabled={busy}
          popoverClass="z-[80]"
        />
      {/if}
    {/if}
  {/if}
</PaymentActionDialog>
