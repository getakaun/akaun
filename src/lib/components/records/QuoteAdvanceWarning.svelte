<script lang="ts" module>
  export type QuoteAdvanceControls = {
    needsConfirmation: () => boolean;
    hasConfirmation: () => boolean;
    showConfirmation: () => void;
    clearConfirmation: () => void;
    showsScheduleWarning: () => boolean;
  };
</script>

<script lang="ts">
  import { resolve } from "$app/paths";
  import { formatCurrencyAmount } from "$lib/currency.js";
  import {
    advanceScheduleWarning,
    projectQuotationAdvance,
    type QuotationAdvanceTotals,
  } from "$lib/sales/advance-limits.js";
  import { Checkbox } from "$lib/components/ui/checkbox/index.js";

  let {
    quoteId,
    amountMinor,
    disabled = false,
  }: {
    quoteId: number | null;
    amountMinor: number;
    disabled?: boolean;
  } = $props();

  let totals = $state<QuotationAdvanceTotals | null>(null);
  let confirmed = $state(false);
  let serverRequiresConfirmation = $state(false);
  const projection = $derived(
    totals && amountMinor > 0
      ? projectQuotationAdvance(totals, amountMinor)
      : null,
  );
  const overQuotation = $derived(
    serverRequiresConfirmation || Boolean(projection?.overQuotation),
  );

  $effect(() => {
    const id = quoteId;
    totals = null;
    if (id === null) return;
    const controller = new AbortController();
    fetch(`${resolve("/api/customer-advances")}?quoteId=${id}`, {
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) return;
        const data: QuotationAdvanceTotals = await response.json();
        if (!controller.signal.aborted) totals = data;
      })
      .catch(() => {});
    return () => controller.abort();
  });

  $effect(() => {
    // A different amount or quotation needs its own confirmation.
    void quoteId;
    void amountMinor;
    clearConfirmation();
  });

  export function clearConfirmation() {
    confirmed = false;
    serverRequiresConfirmation = false;
  }

  export function showConfirmation() {
    confirmed = false;
    serverRequiresConfirmation = true;
  }

  export function needsConfirmation() {
    return overQuotation && !confirmed;
  }

  export function hasConfirmation() {
    return overQuotation && confirmed;
  }

  export function showsScheduleWarning() {
    return Boolean(projection?.overSchedule);
  }

  function money(minor: number, currency: string) {
    return `${currency} ${formatCurrencyAmount(minor / 100, currency)}`;
  }
</script>

{#if quoteId !== null && (projection?.overSchedule || overQuotation)}
  <div class="field warning">
    {#if totals && projection && projection.overSchedule && totals.scheduledMinor !== null}
      <p role="status">
        {advanceScheduleWarning} The new total is
        <strong>{money(projection.projectedMinor, totals.currency)}</strong>
        against <strong>{money(totals.scheduledMinor, totals.currency)}</strong> scheduled
        in advances.
      </p>
    {/if}
    {#if overQuotation}
      <label class="confirmation">
        <Checkbox bind:checked={confirmed} {disabled} />
        <span>
          I confirm that total advances will exceed the quotation total{totals
            ? ` of ${money(totals.totalMinor, totals.currency)}`
            : ""}.
        </span>
      </label>
    {/if}
  </div>
{/if}

<style>
  .warning {
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--muted);
    padding: 12px;
    font-size: 13px;
  }
  .confirmation {
    display: flex;
    align-items: start;
    gap: 8px;
  }
  p + .confirmation {
    margin-top: 10px;
  }
</style>
