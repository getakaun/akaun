<script lang="ts">
  import { tick } from "svelte";
  import { ArrowDown, ArrowUp, Plus, Trash2 } from "@lucide/svelte";
  import { Input } from "$lib/components/ui/input/index.js";
  import * as Select from "$lib/components/ui/select/index.js";
  import type { DepositScheduleDraft } from "./deposit-schedule-draft.js";

  let {
    draft = $bindable(),
    currency,
  }: { draft: DepositScheduleDraft; currency: string } = $props();
  const id = $props.id();
  const dueOptions = [
    { value: "acceptance", label: "On acceptance" },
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
    });
    await tick();
    document.getElementById(`${id}-${nextId}-label`)?.focus();
  }

  function removeMilestone(index: number) {
    draft.milestones.splice(index, 1);
  }

  function moveMilestone(index: number, offset: -1 | 1) {
    const next = index + offset;
    [draft.milestones[index], draft.milestones[next]] = [
      draft.milestones[next],
      draft.milestones[index],
    ];
  }
</script>

<section class="detail-card">
  <div class="detail-card-head">
    <span class="detail-card-title">Advance milestones</span>
    <button type="button" class="detail-card-action" onclick={addMilestone}>
      <Plus size={14} /> Add milestone
    </button>
  </div>
  {#if draft.milestones.length === 0}
    <p class="card-empty">No advance milestones.</p>
  {/if}

  {#each draft.milestones as row, index (row.id)}
    <fieldset class="milestone">
      <legend class="sr-only">Advance milestone {index + 1}</legend>
      <div class="milestone-heading">
        <span class="milestone-number">Advance {index + 1}</span>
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
      </div>
    </fieldset>
  {/each}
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
  @media (max-width: 520px) {
    .field-grid {
      grid-template-columns: 1fr;
    }
  }
</style>
