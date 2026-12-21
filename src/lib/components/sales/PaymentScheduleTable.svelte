<script lang="ts">
  import { formatCurrencyAmount } from "$lib/currency.js";
  import { formatDate } from "$lib/format.js";
  import {
    milestoneDueLabel,
    paymentSchedule,
    type DepositTerms,
    type scheduleAmounts,
  } from "$lib/sales/deposit-terms.js";

  let {
    terms,
    currency,
    amounts,
  }: {
    terms: DepositTerms;
    currency: string;
    amounts: ReturnType<typeof scheduleAmounts> | null;
  } = $props();
  const schedule = $derived(paymentSchedule(terms));

  function displayAmount(minor: number) {
    return `${currency} ${formatCurrencyAmount(minor / 100, currency)}`;
  }
</script>

<table aria-label="Quotation payment schedule">
  <thead>
    <tr
      ><th scope="col">Payment</th><th scope="col">Due</th><th scope="col"
        >Amount</th
      ></tr
    >
  </thead>
  <tbody>
    {#each schedule.milestones as milestone, index (index)}
      <tr>
        <th scope="row">{milestone.label}</th>
        <td>{milestoneDueLabel(milestone.due, formatDate)}</td>
        <td class="num"
          >{amounts?.ok
            ? displayAmount(amounts.milestones[index].amountMinor)
            : milestone.kind === "fixed"
              ? displayAmount(milestone.value)
              : `${milestone.value / 100}%`}</td
        >
      </tr>
    {/each}
    <tr>
      <th scope="row">Final balance</th>
      <td
        >{schedule.balanceDueDate
          ? formatDate(schedule.balanceDueDate)
          : "On delivery"}</td
      >
      <td class="num"
        >{amounts?.ok ? displayAmount(amounts.balanceMinor) : "—"}</td
      >
    </tr>
  </tbody>
</table>

<style>
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 13px;
  }
  th,
  td {
    text-align: left;
    padding: 9px 8px;
    border-bottom: 1px solid var(--border);
  }
  thead {
    font-size: 11.5px;
    color: var(--muted-foreground);
  }
  tbody th {
    font-weight: 500;
    overflow-wrap: anywhere;
  }
  tr > :last-child {
    text-align: right;
    white-space: nowrap;
  }
  tbody tr:last-child > * {
    border-bottom: 0;
  }
</style>
