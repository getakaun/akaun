<script lang="ts">
  import { tick } from "svelte";
  import { ArrowDown, ArrowUp, Plus, Trash2 } from "@lucide/svelte";
  import { formatCurrencyAmount } from "$lib/currency.js";
  import { Input } from "$lib/components/ui/input/index.js";
  import DatePicker from "$lib/components/ui/date-picker/DatePicker.svelte";
  import * as Select from "$lib/components/ui/select/index.js";
  import { scheduleAmounts } from "$lib/sales/deposit-terms.js";
  import {
    draftPaymentSchedule,
    type DepositScheduleDraft,
  } from "./deposit-schedule-draft.js";

  let {
    draft = $bindable(),
    issueDate,
    currency,
    totalMinor,
    enabled,
  }: {
    draft: DepositScheduleDraft;
    issueDate: string;
    currency: string;
    totalMinor: number;
    enabled: boolean;
  } = $props();
  const id = $props.id();
  const parsed = $derived(draftPaymentSchedule(draft));
  const preview = $derived(
    enabled && parsed.ok && parsed.terms
      ? scheduleAmounts(totalMinor, parsed.terms, issueDate)
      : null,
  );
  const dueOptions = [
    { value: "acceptance", label: "On acceptance" },
    { value: "date", label: "On a date" },
    { value: "event", label: "At milestone" },
  ] as const;

  async function addMilestone() {
    const isFirst = draft.milestones.length === 0;
    const nextId = Math.max(0, ...draft.milestones.map((row) => row.id)) + 1;
    draft.milestones.push({
      id: nextId,
      label: isFirst ? "Refundable deposit" : "",
      kind: "percent",
      amount: "",
      due: isFirst ? "acceptance" : "event",
      date: "",
    });
    await tick();
    document.getElementById(`${id}-${nextId}-label`)?.focus();
  }

  function removeMilestone(index: number) {
    draft.milestones.splice(index, 1);
    if (draft.milestones.length === 0) draft.balanceDueDate = "";
  }

  function moveMilestone(index: number, offset: -1 | 1) {
    const next = index + offset;
    [draft.milestones[index], draft.milestones[next]] = [
      draft.milestones[next],
      draft.milestones[index],
    ];
  }

  function displayAmount(minor: number) {
    return `${currency} ${formatCurrencyAmount(minor / 100, currency)}`;
  }
</script>

<section class="detail-card">
  <div class="detail-card-head">
    <span class="detail-card-title">Payment schedule</span>
    <button
      type="button"
      class="detail-card-action"
      onclick={addMilestone}
      disabled={!enabled}
    >
      <Plus size={14} /> Add milestone
    </button>
  </div>

  {#if !enabled}
    <p class="card-empty">
      Payment milestones are available for quotations in the book currency.
    </p>
  {:else if draft.milestones.length === 0}
    <p class="card-empty">No advance milestones.</p>
  {/if}

  {#each draft.milestones as row, index (row.id)}
    <fieldset class="milestone">
      <legend class="sr-only">Advance milestone {index + 1}</legend>
      <div class="milestone-heading">
        <span class="milestone-number">Advance {index + 1}</span>
        {#if preview?.ok}<strong class="num"
            >{displayAmount(preview.milestones[index].amountMinor)}</strong
          >{/if}
        <div class="milestone-actions">
          {#if draft.milestones.length > 1}
            <button
              type="button"
              class="sheet-btn icon-action"
              aria-label="Move advance {index + 1} earlier"
              title="Move earlier"
              disabled={index === 0}
              onclick={() => moveMilestone(index, -1)}
            >
              <ArrowUp size={14} />
            </button>
            <button
              type="button"
              class="sheet-btn icon-action"
              aria-label="Move advance {index + 1} later"
              title="Move later"
              disabled={index === draft.milestones.length - 1}
              onclick={() => moveMilestone(index, 1)}
            >
              <ArrowDown size={14} />
            </button>
          {/if}
          <button
            type="button"
            class="sheet-btn icon-action"
            aria-label="Remove advance {index + 1}"
            title="Remove advance"
            onclick={() => removeMilestone(index)}
          >
            <Trash2 size={14} />
          </button>
        </div>
      </div>

      <div class="field">
        <label class="field-label" for="{id}-{row.id}-label"
          >Milestone name</label
        >
        <Input
          id="{id}-{row.id}-label"
          bind:value={row.label}
          placeholder="e.g. Proof approval"
          maxlength={120}
        />
      </div>
      <div class="field-grid field">
        <div>
          <label class="field-label" for="{id}-{row.id}-kind">Amount type</label
          >
          <Select.Root type="single" bind:value={row.kind}>
            <Select.Trigger id="{id}-{row.id}-kind" class="w-full"
              >{row.kind === "percent"
                ? "Percentage"
                : "Fixed amount"}</Select.Trigger
            >
            <Select.Content>
              <Select.Item value="percent" label="Percentage" />
              <Select.Item value="fixed" label="Fixed amount" />
            </Select.Content>
          </Select.Root>
        </div>
        <div>
          <label class="field-label" for="{id}-{row.id}-value">
            {row.kind === "percent"
              ? "Percentage of quote (%)"
              : `Amount (${currency})`}
          </label>
          <Input
            id="{id}-{row.id}-value"
            bind:value={row.amount}
            inputmode="decimal"
            placeholder="0.00"
          />
        </div>
      </div>
      <div class="field-grid field">
        <div>
          <label class="field-label" for="{id}-{row.id}-due">Due</label>
          <Select.Root type="single" bind:value={row.due}>
            <Select.Trigger id="{id}-{row.id}-due" class="w-full">
              {dueOptions.find((option) => option.value === row.due)?.label}
            </Select.Trigger>
            <Select.Content>
              {#each dueOptions as option (option.value)}<Select.Item
                  value={option.value}
                  label={option.label}
                />{/each}
            </Select.Content>
          </Select.Root>
        </div>
        {#if row.due === "date"}
          <div>
            <span class="field-label" id="{id}-{row.id}-date-label"
              >Due date</span
            >
            <DatePicker
              name="{id}-{row.id}-date"
              bind:value={row.date}
              min={issueDate}
              labelledBy="{id}-{row.id}-date-label"
            />
          </div>
        {/if}
      </div>
    </fieldset>
  {/each}

  {#if draft.milestones.length}
    <div class="balance-row field-grid">
      <div>
        <span class="field-label" id="{id}-balance-due">Final balance due</span>
        <DatePicker
          name="depositBalanceDue"
          bind:value={draft.balanceDueDate}
          min={issueDate}
          labelledBy="{id}-balance-due"
          placeholder="On delivery"
          clearable
          clearLabel="Set final balance due on delivery"
        />
      </div>
      <div>
        <span class="field-label">Final balance</span>
        <span class="field-static num" aria-live="polite">
          {preview?.ok
            ? displayAmount(preview.balanceMinor)
            : "Calculated from the quotation total"}
        </span>
      </div>
    </div>
    {#if preview && !preview.ok}
      <p class="field-hint">{preview.reason}</p>
    {/if}
  {/if}
</section>

<style>
  .milestone {
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 12px;
    margin: 0 0 12px;
    min-width: 0;
  }
  .milestone-heading {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
    margin-bottom: 12px;
    font-size: 13px;
  }
  .milestone-number {
    font-weight: 600;
  }
  .milestone-actions {
    display: flex;
    gap: 4px;
    margin-left: auto;
  }
  .icon-action {
    padding: 0;
    width: 28px;
    height: 28px;
    justify-content: center;
  }
  .milestone > .field:last-child {
    margin-bottom: 0;
  }
  .balance-row {
    align-items: start;
    margin-top: 16px;
  }
  @media (max-width: 520px) {
    .field-grid {
      grid-template-columns: 1fr;
    }
  }
</style>
