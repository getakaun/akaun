<script lang="ts">
  import { enhance } from "$app/forms";
  import { resolve } from "$app/paths";
  import { Plus } from "@lucide/svelte";
  import type { SubmitFunction } from "@sveltejs/kit";
  import { Button } from "$lib/components/ui/button/index.js";
  import { Input } from "$lib/components/ui/input/index.js";
  import SettingsNav from "$lib/components/settings/SettingsNav.svelte";
  import PayrollSelect from "$lib/components/payroll/PayrollSelect.svelte";
  import { AccountSubType, AccountType } from "$lib/enums.js";
  import {
    PAY_ITEM_LABELS,
    PAY_ITEM_TYPES,
    type PayItemType,
  } from "$lib/payroll.js";
  import {
    MALAYSIA_PAY_ITEMS,
    isMalaysiaPayItem,
  } from "$lib/payroll/malaysia.js";
  import type { ActionData, PageData } from "./$types.js";

  let { data, form }: { data: PageData; form: ActionData } = $props();
  type Item = PageData["items"][number];
  type Group = PageData["mappings"][number];
  const option = (id: number | string, label: string) => ({
    value: String(id),
    label,
  });
  const none = option("none", "Choose later");
  const expenses = $derived(
    data.accounts
      .filter((account) => account.type === AccountType.Expense)
      .map((account) => option(account.id, account.name)),
  );
  const liabilityTypes = new Set<number>([
    AccountSubType.AccruedLiabilities,
    AccountSubType.OtherCurrentLiability,
    AccountSubType.TaxPayable,
  ]);
  const liabilities = $derived(
    data.accounts
      .filter(
        (account) =>
          account.type === AccountType.Liability &&
          account.subType !== null &&
          liabilityTypes.has(account.subType),
      )
      .map((account) => option(account.id, account.name)),
  );
  const contacts = $derived(
    data.payees.map((contact) => option(contact.id, contact.name)),
  );
  const salary = $derived(
    data.mappings.find((mapping) => mapping.kind === "salary"),
  );
  const groups = $derived(
    data.mappings.filter((mapping) => mapping.kind !== "salary"),
  );
  const groupOptions = $derived([
    none,
    ...groups.map((group) => option(group.kind, group.label || group.kind)),
  ]);
  const allTemplateItems = $derived(
    MALAYSIA_PAY_ITEMS.every(({ id }) =>
      data.items.some((item) => item.id === id),
    ),
  );
  let editingGroup = $state<Group | null>();
  let editingItem = $state<Item | null>();
  let newType = $state<PayItemType>("earning");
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

  function itemSummary(item: Item) {
    const group = groups.find((group) => group.kind === item.remittanceKey);
    const needsAccount = item.type !== "deduction" && !item.expenseAccountId;
    const needsGroup = item.type !== "earning" && !group;
    const status = !item.active
      ? "Archived"
      : needsAccount || needsGroup
        ? "Needs setup"
        : group?.label;
    return [
      PAY_ITEM_LABELS[item.type],
      status,
      isMalaysiaPayItem(item.id) ? "Malaysia" : null,
    ]
      .filter(Boolean)
      .join(" · ");
  }
</script>

<svelte:head><title>Payroll settings - Akaun</title></svelte:head>

<div class="screen">
  <header class="topbar">
    <div class="topbar-left">
      <h1 class="page-title">Settings</h1>
      <p class="page-sub">Configure your workspace</p>
    </div>
    <Button variant="outline" size="sm" href={resolve("/payroll")}
      >Open payroll</Button
    >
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
      {#if form?.message}<p role="status" class="set-section-sub">
          {form.message}
        </p>{/if}

      <section class="set-section">
        <div class="set-section-head">
          <h2 class="set-section-title">Wage accounts</h2>
          <p class="set-section-sub">
            Choose where Akaun posts base pay and outstanding net wages.
          </p>
        </div>
        <form method="POST" action="?/mapping" use:enhance={save()}>
          <input type="hidden" name="kind" value="salary" />
          <div class="set-rows">
            <div class="set-row">
              <label class="set-row-label" for="wage-expense"
                >Wage expense</label
              ><PayrollSelect
                id="wage-expense"
                label="Wage expense"
                name="expenseAccountId"
                options={expenses}
                placeholder="Choose an expense account"
                triggerClass="set-input-right set-input-wide"
                value={salary?.expenseAccountId
                  ? String(salary.expenseAccountId)
                  : ""}
                disabled={pending}
              />
            </div>
            <div class="set-row">
              <label class="set-row-label" for="wage-liability"
                >Wages payable</label
              ><PayrollSelect
                id="wage-liability"
                label="Wages payable"
                name="liabilityAccountId"
                options={liabilities}
                placeholder="Choose a liability account"
                triggerClass="set-input-right set-input-wide"
                value={salary?.liabilityAccountId
                  ? String(salary.liabilityAccountId)
                  : ""}
                disabled={pending}
              />
            </div>
          </div>
          <Button class="mt-4" size="sm" type="submit" disabled={pending}
            >Save wage accounts</Button
          >
        </form>
      </section>

      <section class="set-section">
        <div class="set-section-head">
          <h2 class="set-section-title">Remittance groups</h2>
          <p class="set-section-sub">
            Map a recipient to a dedicated liability account. Employee and
            employer shares can use the same group.
          </p>
        </div>
        {#if editingGroup !== undefined}
          <form
            method="POST"
            action="?/mapping"
            class="editor"
            use:enhance={save(() => (editingGroup = undefined))}
          >
            <input type="hidden" name="kind" value={editingGroup?.kind ?? ""} />
            <div class="field">
              <label class="field-label" for="group-label">Group name</label
              ><Input
                id="group-label"
                name="label"
                value={editingGroup?.label ?? ""}
                maxlength={100}
                required
              />
            </div>
            <div class="field">
              <label class="field-label" for="group-liability"
                >Liability account</label
              ><PayrollSelect
                id="group-liability"
                label="Liability account"
                name="liabilityAccountId"
                options={liabilities}
                placeholder="Choose an account"
                value={editingGroup?.liabilityAccountId
                  ? String(editingGroup.liabilityAccountId)
                  : ""}
                disabled={pending}
              />
            </div>
            <div class="field">
              <label class="field-label" for="group-recipient">Recipient</label
              ><PayrollSelect
                id="group-recipient"
                label="Recipient"
                name="payeeContactId"
                options={contacts}
                placeholder="Choose a contact"
                value={editingGroup?.payeeContactId
                  ? String(editingGroup.payeeContactId)
                  : ""}
                disabled={pending}
              />
            </div>
            <div class="actions">
              <Button
                type="button"
                variant="outline"
                disabled={pending}
                onclick={() => (editingGroup = undefined)}>Cancel</Button
              ><Button type="submit" disabled={pending}
                >Save remittance group</Button
              >
            </div>
          </form>
        {:else}
          {#if groups.length}<ul class="set-rows">
              {#each groups as group (group.kind)}
                <li class="set-row">
                  <div>
                    <div class="set-row-label">{group.label || group.kind}</div>
                    <p class="set-section-sub">
                      {contacts.find(
                        (c) => c.value === String(group.payeeContactId),
                      )?.label ?? "Recipient unavailable"} · {liabilities.find(
                        (a) => a.value === String(group.liabilityAccountId),
                      )?.label ?? "Account unavailable"}
                    </p>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    aria-label={"Edit " + (group.label || group.kind)}
                    disabled={pending}
                    onclick={() => (editingGroup = group)}>Edit</Button
                  >
                </li>
              {/each}
            </ul>{:else}<p class="set-section-sub">
              No remittance groups yet.
            </p>{/if}
          <Button
            class="mt-4"
            size="sm"
            disabled={pending}
            onclick={() => (editingGroup = null)}
            ><Plus size={15} /> Add remittance group</Button
          >
        {/if}
      </section>

      <section class="set-section">
        <div class="set-section-head">
          <h2 class="set-section-title">Pay items</h2>
          <p class="set-section-sub">
            Configure earnings, deductions, and employer contributions.
          </p>
        </div>
        {#if editingItem !== undefined}
          {@const type = editingItem?.type ?? newType}
          <form
            method="POST"
            action="?/item"
            class="editor"
            use:enhance={save(() => (editingItem = undefined))}
          >
            <input type="hidden" name="id" value={editingItem?.id ?? ""} />
            <div class="field">
              <label class="field-label" for="item-name">Name</label><Input
                id="item-name"
                name="name"
                value={editingItem?.name ?? ""}
                maxlength={100}
                required
              />
            </div>
            {#if editingItem}<input
                type="hidden"
                name="type"
                value={editingItem.type}
              />{:else}
              <div class="field">
                <label class="field-label" for="item-type">Type</label
                ><PayrollSelect
                  id="item-type"
                  label="Type"
                  name="type"
                  placeholder="Choose a type"
                  value={newType}
                  options={PAY_ITEM_TYPES.map((value) =>
                    option(value, PAY_ITEM_LABELS[value]),
                  )}
                  onValueChange={(value) => (newType = value as PayItemType)}
                  disabled={pending}
                />
              </div>
            {/if}
            {#if type !== "deduction"}<div class="field">
                <label class="field-label" for="item-expense"
                  >Expense account</label
                ><PayrollSelect
                  id="item-expense"
                  label="Expense account"
                  name="expenseAccountId"
                  options={[none, ...expenses]}
                  placeholder="Choose before use"
                  value={editingItem?.expenseAccountId
                    ? String(editingItem.expenseAccountId)
                    : "none"}
                  disabled={pending}
                />
              </div>{/if}
            {#if type !== "earning"}<div class="field">
                <label class="field-label" for="item-group"
                  >Remittance group</label
                ><PayrollSelect
                  id="item-group"
                  label="Remittance group"
                  name="remittanceKey"
                  options={groupOptions}
                  placeholder="Choose before use"
                  value={editingItem?.remittanceKey ?? "none"}
                  disabled={pending}
                />
              </div>{/if}
            <div class="item-options">
              <label
                ><input
                  type="checkbox"
                  name="requiredReview"
                  checked={editingItem?.requiredReview ?? false}
                /> Review on every draft</label
              >
              <label
                ><input
                  type="checkbox"
                  name="active"
                  checked={editingItem?.active ?? true}
                /> Available on drafts</label
              >
            </div>
            <div class="actions">
              <Button
                type="button"
                variant="outline"
                disabled={pending}
                onclick={() => (editingItem = undefined)}>Cancel</Button
              ><Button type="submit" disabled={pending}>Save pay item</Button>
            </div>
          </form>
        {:else}
          {#if data.items.length}<ul class="set-rows">
              {#each data.items as item (item.id)}
                <li class="set-row">
                  <div>
                    <div class="set-row-label">{item.name}</div>
                    <p class="set-section-sub">{itemSummary(item)}</p>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    aria-label={"Edit " +
                      item.name +
                      " " +
                      PAY_ITEM_LABELS[item.type]}
                    disabled={pending}
                    onclick={() => (editingItem = item)}>Edit</Button
                  >
                </li>
              {/each}
            </ul>{:else}<p class="set-section-sub">No pay items yet.</p>{/if}
          <Button
            class="mt-4"
            size="sm"
            disabled={pending}
            onclick={() => {
              newType = "earning";
              editingItem = null;
            }}><Plus size={15} /> Add pay item</Button
          >
        {/if}
      </section>

      <section class="set-section">
        <div class="set-section-head">
          <h2 class="set-section-title">Malaysia template</h2>
          <p class="set-section-sub">
            EPF, SOCSO, EIS and PCB can be calculated for eligible employees on
            regular 2026 payroll. Assign the template items to the accounts and
            recipients used by your business.
          </p>
        </div>
        <div class="set-rows">
          <div class="set-row">
            <div>
              <div class="set-row-label">Malaysia statutory pay items</div>
              <p class="set-section-sub">
                {allTemplateItems ? "Template added" : "Available to add"}
              </p>
            </div>
            {#if !allTemplateItems}<form
                method="POST"
                action="?/malaysia"
                use:enhance={save()}
              >
                <Button
                  variant="outline"
                  size="sm"
                  type="submit"
                  disabled={pending}>Add template</Button
                >
              </form>{/if}
          </div>
        </div>
      </section>
    </div>
  </div>
</div>

<style>
  .editor {
    display: grid;
    gap: 12px;
  }
  .editor .field {
    margin: 0;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 8px;
  }
  .item-options {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
  }
  .item-options input {
    accent-color: var(--primary);
  }
  .form-error {
    color: var(--red);
  }
</style>
