<script lang="ts">
  import { enhance } from "$app/forms";
  import type { SubmitFunction } from "@sveltejs/kit";
  import { resolve } from "$app/paths";
  import { Plus } from "@lucide/svelte";
  import SettingsNav from "$lib/components/settings/SettingsNav.svelte";
  import { AccountSubType, AccountType } from "$lib/enums.js";
  import {
    PAY_ITEM_LABELS,
    PAY_ITEM_TYPES,
    type PayItemType,
  } from "$lib/payroll.js";
  import type { ActionData, PageData } from "./$types.js";

  let { data, form }: { data: PageData; form: ActionData } = $props();
  type Item = PageData["items"][number];
  type Group = PageData["mappings"][number];
  const expenses = $derived(
    data.accounts.filter((account) => account.type === AccountType.Expense),
  );
  const liabilityTypes = new Set<number>([
    AccountSubType.AccruedLiabilities,
    AccountSubType.OtherCurrentLiability,
    AccountSubType.TaxPayable,
  ]);
  const liabilities = $derived(
    data.accounts.filter(
      (account) =>
        account.type === AccountType.Liability &&
        account.subType !== null &&
        liabilityTypes.has(account.subType),
    ),
  );
  const salary = $derived(
    data.mappings.find((mapping) => mapping.kind === "salary"),
  );
  const groups = $derived(
    data.mappings.filter((mapping) => mapping.kind !== "salary"),
  );
  let newType = $state<PayItemType>("earning");
  let addGroup = $state(false);
  let addItem = $state(false);
  let pending = $state(false);
  function save(onSuccess?: () => void): SubmitFunction {
    return ({ cancel }) => {
      if (pending) {
        cancel();
        return;
      }
      pending = true;
      return async ({ update, result }) => {
        try {
          await update({ reset: false });
          if (result.type === "success") onSuccess?.();
        } finally {
          pending = false;
        }
      };
    };
  }
</script>

<svelte:head><title>Payroll settings - Akaun</title></svelte:head>

{#snippet mappingFields(group: Group | undefined, wages = false)}
  <form
    method="POST"
    action="?/mapping"
    use:enhance={save(!wages && !group ? () => (addGroup = false) : undefined)}
    class="configuration-form"
  >
    <input
      type="hidden"
      name="kind"
      value={wages ? "salary" : (group?.kind ?? "")}
    />
    {#if wages}
      <label class="field"
        ><span class="field-label">Wage expense</span><select
          class="form-input"
          name="expenseAccountId"
          value={group?.expenseAccountId ?? ""}
          required
          ><option value="">Choose an account</option
          >{#each expenses as account (account.id)}<option value={account.id}
              >{account.name}</option
            >{/each}</select
        ></label
      >
    {:else}
      <label class="field"
        ><span class="field-label">Group name</span><input
          class="form-input"
          name="label"
          value={group?.label ?? ""}
          maxlength="100"
          placeholder="e.g. Pension fund"
          required
        /></label
      >
    {/if}
    <label class="field"
      ><span class="field-label">Liability account</span><select
        class="form-input"
        name="liabilityAccountId"
        value={group?.liabilityAccountId ?? ""}
        required
        ><option value="">Choose an account</option
        >{#each liabilities as account (account.id)}<option value={account.id}
            >{account.name}</option
          >{/each}</select
      ></label
    >
    {#if !wages}
      <label class="field"
        ><span class="field-label">Recipient</span><select
          class="form-input"
          name="payeeContactId"
          value={group?.payeeContactId ?? ""}
          required
          ><option value="">Choose a contact</option
          >{#each data.payees as contact (contact.id)}<option value={contact.id}
              >{contact.name}</option
            >{/each}</select
        ></label
      >
    {/if}
    <button class="btn-primary btn-sm" disabled={pending}
      >{wages ? "Save wage accounts" : "Save remittance group"}</button
    >
  </form>
{/snippet}

{#snippet itemFields(item: Item | undefined)}
  {@const type = item?.type ?? newType}
  <form
    method="POST"
    action="?/item"
    use:enhance={save(!item ? () => (addItem = false) : undefined)}
    class="configuration-form"
  >
    <input type="hidden" name="id" value={item?.id ?? ""} />
    <label class="field"
      ><span class="field-label">Name</span><input
        class="form-input"
        name="name"
        value={item?.name ?? ""}
        maxlength="100"
        required
      /></label
    >
    {#if item}<input type="hidden" name="type" value={item.type} />{:else}
      <label class="field"
        ><span class="field-label">Type</span><select
          class="form-input"
          name="type"
          bind:value={newType}
          >{#each PAY_ITEM_TYPES as option (option)}<option value={option}
              >{PAY_ITEM_LABELS[option]}</option
            >{/each}</select
        ></label
      >
    {/if}
    {#if type !== "deduction"}
      <label class="field"
        ><span class="field-label">Expense account</span><select
          class="form-input"
          name="expenseAccountId"
          value={item?.expenseAccountId ?? ""}
          ><option value="">Choose before use</option
          >{#each expenses as account (account.id)}<option value={account.id}
              >{account.name}</option
            >{/each}</select
        ></label
      >
    {/if}
    {#if type !== "earning"}
      <label class="field"
        ><span class="field-label">Remittance group</span><select
          class="form-input"
          name="remittanceKey"
          value={item?.remittanceKey ?? ""}
          ><option value="">Choose before use</option
          >{#each groups as group (group.kind)}<option value={group.kind}
              >{group.label || group.kind}</option
            >{/each}</select
        ></label
      >
    {/if}
    <div class="item-options">
      <label
        ><input
          type="checkbox"
          name="requiredReview"
          checked={item?.requiredReview ?? false}
        /> Review on every draft</label
      ><label
        ><input type="checkbox" name="active" checked={item?.active ?? true} /> Available
        on drafts</label
      >
    </div>
    <button class="btn-primary btn-sm" disabled={pending}>Save pay item</button>
  </form>
{/snippet}

<div class="screen">
  <header class="topbar">
    <div class="topbar-left">
      <h1 class="page-title">Settings</h1>
      <p class="page-sub">Configure your workspace</p>
    </div>
    <a class="btn-outline btn-sm" href={resolve("/payroll")}>Open payroll</a>
  </header>
  <div class="set-layout">
    <SettingsNav
      active="payroll"
      canSeeSettings={data.canSeeSettings}
      canSeeBooks={data.canSeeBooks}
      canReadTax={data.canReadTax}
      canManageSettings={data.canManageSettings}
      canManageUsers={data.canManageUsers}
    />
    <div class="set-content">
      {#if form?.error}<p role="alert" class="form-error">{form.error}</p>{/if}
      {#if form?.message}<p role="status" class="field-hint">
          {form.message}
        </p>{/if}
      <section class="set-section">
        <div class="set-section-head">
          <h2 class="set-section-title">Wage accounts</h2>
          <p class="set-section-sub">
            Post base pay to an expense account and net wages to a dedicated
            liability account.
          </p>
        </div>
        {@render mappingFields(salary, true)}
      </section>
      <section class="set-section">
        <div class="set-section-head">
          <h2 class="set-section-title">Remittance groups</h2>
          <p class="set-section-sub">
            Use one group for items owed to the same recipient. Choose a
            dedicated liability account with no previous entries when creating a
            group.
          </p>
        </div>
        {#each groups as group (group.kind)}
          <details class="setting-row">
            <summary>{group.label || group.kind}</summary
            >{@render mappingFields(group)}
          </details>
        {/each}
        {#if addGroup}<div class="setting-row">
            {@render mappingFields(undefined)}
          </div>{/if}
        <button
          class="btn-outline btn-sm"
          onclick={() => (addGroup = !addGroup)}
          >{#if !addGroup}<Plus size={14} />{/if}{addGroup
            ? "Close new group"
            : "Add remittance group"}</button
        >
      </section>
      <section class="set-section">
        <div class="set-section-head">
          <h2 class="set-section-title">Pay items</h2>
          <p class="set-section-sub">
            Define earnings, employee deductions and employer contributions.
            Enter their amounts on each draft.
          </p>
        </div>
        {#each data.items as item (item.id)}
          <details class="setting-row">
            <summary
              >{item.name}
              <span class="field-hint"
                >{PAY_ITEM_LABELS[item.type]}{item.active
                  ? ""
                  : " · Archived"}</span
              ></summary
            >{@render itemFields(item)}
          </details>
        {/each}
        {#if addItem}<div class="setting-row">
            {@render itemFields(undefined)}
          </div>{/if}
        <button class="btn-outline btn-sm" onclick={() => (addItem = !addItem)}
          >{#if !addItem}<Plus size={14} />{/if}{addItem
            ? "Close new item"
            : "Add pay item"}</button
        >
      </section>
      <section class="set-section">
        <div class="set-section-head">
          <h2 class="set-section-title">Malaysia template</h2>
          <p class="set-section-sub">
            Add EPF, SOCSO, EIS and PCB items for manual entry. Choose their
            accounts and recipients before use.
          </p>
        </div>
        <form method="POST" action="?/malaysia" use:enhance={save()}>
          <button class="btn-outline btn-sm" disabled={pending}
            >Add Malaysia template</button
          >
        </form>
      </section>
    </div>
  </div>
</div>

<style>
  .configuration-form {
    display: grid;
    gap: 12px;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 190px), 1fr));
    align-items: end;
    margin-top: 12px;
  }
  .configuration-form button {
    justify-self: start;
  }
  .configuration-form .field {
    margin: 0;
  }
  .setting-row {
    border-bottom: 1px solid var(--border);
    padding: 12px 0;
  }
  .setting-row + button {
    margin-top: 12px;
  }
  summary {
    cursor: pointer;
    font-weight: 500;
  }
  summary span {
    margin-left: 6px;
    font-weight: 400;
  }
  .item-options {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .item-options input {
    accent-color: var(--primary);
  }
  .form-error {
    color: var(--red);
  }
</style>
