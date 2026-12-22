<script lang="ts">
  import { enhance } from "$app/forms";
  import { beforeNavigate, goto } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { ChevronRight, LoaderCircle, Plus, X } from "@lucide/svelte";
  import { toast } from "svelte-sonner";
  import { Button } from "$lib/components/ui/button/index.js";
  import { Input } from "$lib/components/ui/input/index.js";
  import { Switch } from "$lib/components/ui/switch/index.js";
  import * as Collapsible from "$lib/components/ui/collapsible/index.js";
  import ConfirmDialog from "$lib/components/ui/ConfirmDialog.svelte";
  import SettingsNav from "$lib/components/settings/SettingsNav.svelte";
  import PayrollSelect from "$lib/components/payroll/PayrollSelect.svelte";
  import { AccountSubType, AccountType } from "$lib/enums.js";
  import {
    PAY_ITEM_LABELS,
    PAY_ITEM_TYPES,
    type PayItemType,
  } from "$lib/payroll.js";
  import { statutoryModuleOfItem } from "$lib/payroll/statutory.js";
  import { countryLabel } from "$lib/countries.js";
  import type { ActionData, PageData } from "./$types.js";

  let { data, form }: { data: PageData; form: ActionData } = $props();

  // Everything on this page is staged here and written by the one Save, the
  // same as the other settings pages. A row the user added has a `tempKey`;
  // the server swaps a new group's tempKey for its real key in the same save,
  // so a new pay item can point at a group that does not exist yet.
  type GroupDraft = {
    kind?: string;
    tempKey?: string;
    label: string;
    liabilityAccountId: number | null;
    payeeContactId: number | null;
  };
  type ItemDraft = {
    id?: string;
    tempKey?: string;
    name: string;
    type: PayItemType;
    expenseAccountId: number | null;
    remittanceKey: string | null;
    requiredReview: boolean;
    active: boolean;
  };
  type Draft = {
    salary: {
      expenseAccountId: number | null;
      liabilityAccountId: number | null;
    };
    groups: GroupDraft[];
    items: ItemDraft[];
  };

  const saved = $derived.by<Draft>(() => {
    const salary = data.mappings.find((m) => m.kind === "salary");
    return {
      salary: {
        expenseAccountId: salary?.expenseAccountId ?? null,
        liabilityAccountId: salary?.liabilityAccountId ?? null,
      },
      groups: data.mappings
        .filter((m) => m.kind !== "salary")
        .map((m) => ({
          kind: m.kind,
          label: m.label,
          liabilityAccountId: m.liabilityAccountId,
          payeeContactId: m.payeeContactId,
        })),
      items: data.items.map((item) => ({
        id: item.id,
        name: item.name,
        type: item.type,
        expenseAccountId: item.expenseAccountId,
        remittanceKey: item.remittanceKey,
        requiredReview: item.requiredReview,
        active: item.active,
      })),
    };
  });

  let draft = $state<Draft>({
    salary: { expenseAccountId: null, liabilityAccountId: null },
    groups: [],
    items: [],
  });
  let openItems = $state<Record<string, boolean>>({});
  let saving = $state(false);
  let confirmLeave = $state(false);
  let destination: URL | null = null;
  let discarding = false;

  function resetDraft() {
    draft = JSON.parse(JSON.stringify(saved)) as Draft;
    openItems = {};
  }
  $effect.pre(resetDraft);

  const dirty = $derived(JSON.stringify(draft) !== JSON.stringify(saved));

  beforeNavigate((navigation) => {
    if (!dirty || discarding) return;
    navigation.cancel();
    if (navigation.willUnload) return;
    destination = navigation.to?.url ?? null;
    confirmLeave = true;
  });

  async function discardChanges() {
    const target = destination;
    if (!target) return;
    destination = null;
    discarding = true;
    try {
      // SvelteKit already resolved this destination in beforeNavigate.
      // eslint-disable-next-line svelte/no-navigation-without-resolve
      await goto(target);
    } finally {
      discarding = false;
    }
  }

  // ---- Options ----
  type Option = { value: string; label: string };
  const option = (id: number | string, label: string): Option => ({
    value: String(id),
    label,
  });
  const later = option("none", "Choose later");
  const liabilityTypes = new Set<number>([
    AccountSubType.AccruedLiabilities,
    AccountSubType.OtherCurrentLiability,
    AccountSubType.TaxPayable,
  ]);
  const expenses = $derived(
    data.accounts
      .filter((account) => account.type === AccountType.Expense)
      .map((account) => option(account.id, account.name)),
  );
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
  const typeOptions = PAY_ITEM_TYPES.map((type) =>
    option(type, PAY_ITEM_LABELS[type]),
  );
  const groupKey = (group: GroupDraft) => (group.kind ?? group.tempKey)!;
  const groupName = (group: GroupDraft) =>
    group.label.trim() || "Unnamed group";
  const groupOptions = $derived([
    later,
    ...draft.groups.map((group) => option(groupKey(group), groupName(group))),
  ]);
  const idValue = (value: number | null, empty = "") =>
    value === null ? empty : String(value);
  const toId = (value: string) =>
    value && value !== "none" ? Number(value) : null;

  // ---- Statutory items ----
  // The business country (Settings → General) picks the rules. Only its own
  // items count here: an item left over from another country's rules is an
  // ordinary pay item on this page.
  const statutory = $derived(data.statutory);
  const isStatutoryItem = (id: string | undefined) =>
    !!id && !!statutory?.payItems.some((item) => item.id === id);
  const statutoryOn = $derived(
    !!statutory &&
      statutory.payItems.every(({ id }) =>
        draft.items.some((item) => item.id === id && item.active),
      ),
  );

  function setStatutory(on: boolean) {
    if (!statutory) return;
    for (const template of statutory.payItems) {
      const row = draft.items.find((item) => item.id === template.id);
      if (row) row.active = on;
      else if (on) {
        draft.items.push({
          id: template.id,
          tempKey: template.id,
          name: template.name,
          type: template.type,
          expenseAccountId: null,
          remittanceKey: null,
          requiredReview: true,
          active: true,
        });
        openItems[template.id] = true;
      }
    }
    // Turning it off before saving takes back the rows it just added.
    if (!on)
      draft.items = draft.items.filter(
        (item) => !(item.tempKey && isStatutoryItem(item.id)),
      );
  }

  // crypto.randomUUID needs a secure context, which a LAN install over plain
  // HTTP is not. The key only has to be unique within this page.
  let keySeq = 0;
  const newKey = () => `new-${Date.now()}-${++keySeq}`;

  // ---- Groups ----
  function addGroup() {
    draft.groups.push({
      tempKey: newKey(),
      label: "",
      liabilityAccountId: null,
      payeeContactId: null,
    });
  }
  function removeGroup(group: GroupDraft) {
    const key = groupKey(group);
    draft.groups = draft.groups.filter((g) => g !== group);
    for (const item of draft.items)
      if (item.remittanceKey === key) item.remittanceKey = null;
  }

  // ---- Pay items ----
  const itemKey = (item: ItemDraft) => (item.id ?? item.tempKey)!;
  function addItem() {
    const tempKey = newKey();
    draft.items.push({
      tempKey,
      name: "",
      type: "earning",
      expenseAccountId: null,
      remittanceKey: null,
      requiredReview: false,
      active: true,
    });
    openItems[tempKey] = true;
  }
  function removeItem(item: ItemDraft) {
    draft.items = draft.items.filter((i) => i !== item);
  }
  function setType(item: ItemDraft, type: PayItemType) {
    item.type = type;
    // The server refuses an account an item type cannot use.
    if (type === "deduction") item.expenseAccountId = null;
    if (type === "earning") item.remittanceKey = null;
  }
  /** The country whose statutory rules an item belongs to, as a tag. */
  function itemCountry(id: string | undefined) {
    const owner = id ? statutoryModuleOfItem(id) : null;
    return owner ? countryLabel(owner.country) : null;
  }
  function itemSummary(item: ItemDraft) {
    const group = draft.groups.find((g) => groupKey(g) === item.remittanceKey);
    const needsAccount = item.type !== "deduction" && !item.expenseAccountId;
    const needsGroup = item.type !== "earning" && !group;
    const status = !item.active
      ? "Archived"
      : needsAccount || needsGroup
        ? "Needs setup"
        : group
          ? groupName(group)
          : null;
    return [
      PAY_ITEM_LABELS[item.type],
      status,
      itemCountry(item.id),
    ]
      .filter(Boolean)
      .join(" · ");
  }

  const payload = $derived(JSON.stringify({ revision: data.revision, ...draft }));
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
    <!-- The form is the column: the fields scroll, and the save footer sits
         under them, outside the scroll, like a drawer's .sheet-foot. -->
    <form
      class="payroll-form"
      method="POST"
      action="?/save"
      use:enhance={({ cancel }) => {
        if (saving) {
          cancel();
          return;
        }
        saving = true;
        return async ({ update, result }) => {
          try {
            await update({ reset: false });
            if (result.type === "success")
              toast.success("Payroll settings saved");
            else if (result.type === "failure")
              toast.error(
                String(result.data?.error ?? "Payroll settings were not saved."),
              );
          } finally {
            saving = false;
          }
        };
      }}
    >
      <input type="hidden" name="setup" value={payload} />
      <div class="set-content">
      {#if form?.error}<p role="alert" class="form-error">{form.error}</p>{/if}

      <fieldset class="payroll-fields" disabled={saving}>
        <section class="set-section">
          <div class="set-section-head">
            <h2 class="set-section-title">Wage accounts</h2>
            <p class="set-section-sub">
              Where pay is expensed, and what is still owed to staff.
            </p>
          </div>
          <div class="set-rows">
            <div class="set-row">
              <label class="set-row-label" for="wage-expense"
                >Wage expense</label
              ><PayrollSelect
                id="wage-expense"
                label="Wage expense"
                options={expenses}
                placeholder="Choose an expense account"
                triggerClass="set-input-right set-input-wide"
                value={idValue(draft.salary.expenseAccountId)}
                onValueChange={(v) => (draft.salary.expenseAccountId = toId(v))}
                disabled={saving}
              />
            </div>
            <div class="set-row">
              <label class="set-row-label" for="wage-liability"
                >Wages payable</label
              ><PayrollSelect
                id="wage-liability"
                label="Wages payable"
                options={liabilities}
                placeholder="Choose a liability account"
                triggerClass="set-input-right set-input-wide"
                value={idValue(draft.salary.liabilityAccountId)}
                onValueChange={(v) =>
                  (draft.salary.liabilityAccountId = toId(v))}
                disabled={saving}
              />
            </div>
          </div>
        </section>

        <section class="set-section">
          <div class="set-section-head">
            <h2 class="set-section-title">Statutory contributions</h2>
            <p class="set-section-sub">
              Contributions and tax worked out for you, following the business
              country.
            </p>
          </div>
          <div class="set-rows">
            {#if statutory}
              <div class="set-row">
                <div>
                  <label class="set-row-label" for="statutory-switch"
                    >Calculate {statutory.label}</label
                  >
                  <p class="set-desc">
                    For eligible employees on regular payroll, {statutory.coverage}
                    only. Adds the {statutory.payItems.length} statutory pay items
                    below; give each one a remittance group.
                  </p>
                </div>
                <Switch
                  id="statutory-switch"
                  checked={statutoryOn}
                  onCheckedChange={setStatutory}
                  disabled={saving}
                />
              </div>
            {:else}
              <div class="set-row">
                <p class="set-desc">
                  {#if data.country}
                    Akaun has no automatic statutory rules for {countryLabel(
                      data.country,
                    )} yet. Add contributions as pay items.
                  {:else}
                    Choose the business country in General settings to use
                    statutory contributions.
                  {/if}
                </p>
                {#if data.canSeeSettings}<a
                    class="country-link"
                    href={resolve("/(app)/settings?tab=general")}
                    >{data.country ? "Change" : "Choose"} in General settings</a
                  >{/if}
              </div>
            {/if}
          </div>
        </section>

        <section class="set-section">
          <div class="set-section-head">
            <h2 class="set-section-title">Remittance groups</h2>
            <p class="set-section-sub">
              Who receives deductions and contributions, and the account that
              holds them until paid. Employee and employer shares can share a
              group.
            </p>
          </div>
          {#if draft.groups.length}
            <div class="set-rows">
              <div class="group-row group-head" aria-hidden="true">
                <span>Name</span><span>Recipient</span><span
                  >Liability account</span
                ><span></span>
              </div>
              {#each draft.groups as group (groupKey(group))}
                <div class="group-row">
                  <Input
                    aria-label="Group name"
                    placeholder="Group name"
                    maxlength={100}
                    bind:value={group.label}
                  />
                  <PayrollSelect
                    label={"Recipient for " + groupName(group)}
                    options={contacts}
                    placeholder="Choose recipient"
                    value={idValue(group.payeeContactId)}
                    onValueChange={(v) => (group.payeeContactId = toId(v))}
                    disabled={saving}
                  />
                  <PayrollSelect
                    label={"Liability account for " + groupName(group)}
                    options={liabilities}
                    placeholder="Choose account"
                    value={idValue(group.liabilityAccountId)}
                    onValueChange={(v) => (group.liabilityAccountId = toId(v))}
                    disabled={saving}
                  />
                  {#if group.tempKey}
                    <button
                      type="button"
                      class="row-remove"
                      aria-label={"Remove " + groupName(group)}
                      onclick={() => removeGroup(group)}><X size={14} /></button
                    >
                  {:else}<span></span>{/if}
                </div>
              {/each}
            </div>
          {:else}
            <p class="set-section-sub">No remittance groups yet.</p>
          {/if}
          <button type="button" class="list-add" onclick={addGroup}
            ><Plus size={14} /> Add group</button
          >
        </section>

        <section class="set-section">
          <div class="set-section-head">
            <h2 class="set-section-title">Pay items</h2>
            <p class="set-section-sub">What can appear on a payslip.</p>
          </div>
          {#if draft.items.length}
            <div class="set-rows">
              {#each draft.items as item (itemKey(item))}
                {@const key = itemKey(item)}
                <Collapsible.Root
                  open={!!openItems[key]}
                  onOpenChange={(next) => (openItems[key] = next)}
                  class="item-row"
                >
                  <div class="item-head">
                    <Collapsible.Trigger class="item-trigger">
                      <ChevronRight
                        size={14}
                        class={"item-chevron" +
                          (openItems[key] ? " is-open" : "")}
                        aria-hidden="true"
                      />
                      <span class="item-text">
                        <span class="set-row-label"
                          >{item.name.trim() || "New pay item"}</span
                        >
                        <span class="set-desc">{itemSummary(item)}</span>
                      </span>
                    </Collapsible.Trigger>
                    {#if item.tempKey}
                      <button
                        type="button"
                        class="row-remove"
                        aria-label={"Remove " + (item.name || "new pay item")}
                        onclick={() => removeItem(item)}
                        ><X size={14} /></button
                      >
                    {/if}
                  </div>
                  <Collapsible.Content class="item-body">
                    <div class="item-fields">
                      <div class="field">
                        <label class="field-label" for={"name-" + key}
                          >Name</label
                        >
                        <Input
                          id={"name-" + key}
                          maxlength={100}
                          bind:value={item.name}
                        />
                      </div>
                      {#if item.tempKey && !item.id}
                        <div class="field">
                          <label class="field-label" for={"type-" + key}
                            >Type</label
                          >
                          <PayrollSelect
                            id={"type-" + key}
                            label="Type"
                            options={typeOptions}
                            placeholder="Choose a type"
                            value={item.type}
                            onValueChange={(v) =>
                              setType(item, v as PayItemType)}
                            disabled={saving}
                          />
                        </div>
                      {/if}
                      {#if item.type !== "deduction"}
                        <div class="field">
                          <label class="field-label" for={"expense-" + key}
                            >Expense account</label
                          >
                          <PayrollSelect
                            id={"expense-" + key}
                            label="Expense account"
                            options={[later, ...expenses]}
                            placeholder="Choose later"
                            value={idValue(item.expenseAccountId, "none")}
                            onValueChange={(v) =>
                              (item.expenseAccountId = toId(v))}
                            disabled={saving}
                          />
                        </div>
                      {/if}
                      {#if item.type !== "earning"}
                        <div class="field">
                          <label class="field-label" for={"group-" + key}
                            >Remittance group</label
                          >
                          <PayrollSelect
                            id={"group-" + key}
                            label="Remittance group"
                            options={groupOptions}
                            placeholder="Choose later"
                            value={item.remittanceKey ?? "none"}
                            onValueChange={(v) =>
                              (item.remittanceKey = v === "none" ? null : v)}
                            disabled={saving}
                          />
                        </div>
                      {/if}
                    </div>
                    <div class="item-switches">
                      <label class="item-switch"
                        ><Switch
                          size="sm"
                          bind:checked={item.requiredReview}
                          disabled={saving}
                        /> Review on every draft</label
                      >
                      <label class="item-switch"
                        ><Switch
                          size="sm"
                          bind:checked={item.active}
                          disabled={saving}
                        /> Available on drafts</label
                      >
                    </div>
                  </Collapsible.Content>
                </Collapsible.Root>
              {/each}
            </div>
          {:else}
            <p class="set-section-sub">No pay items yet.</p>
          {/if}
          <button type="button" class="list-add" onclick={addItem}
            ><Plus size={14} /> Add pay item</button
          >
        </section>
      </fieldset>

      </div>

      {#if dirty || saving}
        <div class="payroll-foot">
          <div class="payroll-foot-inner">
            <span class="payroll-foot-note">Unsaved changes</span>
            <Button
              type="button"
              variant="outline"
              disabled={saving}
              onclick={resetDraft}>Discard</Button
            >
            <Button type="submit" disabled={saving}>
              {#if saving}<LoaderCircle class="animate-spin" /> Saving…{:else}Save
                changes{/if}
            </Button>
          </div>
        </div>
      {/if}
    </form>
  </div>
</div>

<ConfirmDialog
  bind:open={confirmLeave}
  title="Unsaved changes"
  description="You have unsaved payroll settings. Leave and discard them?"
  confirmLabel="Discard changes"
  cancelLabel="Keep editing"
  onConfirm={discardChanges}
/>

<style>
  .payroll-fields {
    border: 0;
    margin: 0;
    padding: 0;
    min-width: 0;
  }
  .set-section + .set-section {
    margin-top: 32px;
  }
  .form-error {
    color: var(--red);
    margin: 0 0 16px;
    max-width: 640px;
  }
  .payroll-form {
    flex: 1;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  .payroll-foot {
    flex-shrink: 0;
    border-top: 1px solid var(--border);
    background: var(--background);
    padding: 12px 28px;
  }
  .payroll-foot-inner {
    max-width: 640px;
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 8px;
  }
  .payroll-foot-note {
    margin-right: auto;
    font-size: 12.5px;
    color: var(--muted-foreground);
  }

  /* Remittance groups: one editable line per group. */
  .group-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1fr) 28px;
    gap: 8px;
    align-items: center;
    padding: 10px 0;
    border-bottom: 1px solid var(--border);
  }
  .group-row:last-child {
    border-bottom: none;
  }
  .group-head {
    padding: 12px 0 0;
    border-bottom: none;
    font-size: 12px;
    color: var(--muted-foreground);
  }
  .group-row :global([data-slot="select-trigger"]) {
    width: 100%;
  }

  /* Pay items: a summary line that opens in place. */
  :global(.item-row) {
    border-bottom: 1px solid var(--border);
  }
  :global(.item-row:last-child) {
    border-bottom: none;
  }
  .item-head {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  :global(.item-trigger) {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 14px 0;
    background: none;
    border: none;
    text-align: left;
    cursor: pointer;
    font: inherit;
    color: inherit;
    border-radius: 6px;
  }
  :global(.item-trigger:focus-visible) {
    outline: 2px solid var(--ring);
    outline-offset: 2px;
  }
  :global(.item-chevron) {
    flex-shrink: 0;
    color: var(--muted-foreground);
    transition: transform 0.15s;
  }
  :global(.item-chevron.is-open) {
    transform: rotate(90deg);
  }
  .item-text {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .country-link {
    flex-shrink: 0;
    color: var(--primary);
    text-decoration: none;
    font-size: 13px;
  }
  .item-text .set-desc {
    margin-top: 2px;
  }
  :global(.item-body) {
    padding: 0 0 16px 24px;
  }
  .item-fields {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 0 12px;
  }
  .item-fields :global([data-slot="select-trigger"]) {
    width: 100%;
  }
  .item-switches {
    display: flex;
    flex-wrap: wrap;
    gap: 10px 20px;
  }
  .item-switch {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
    cursor: pointer;
  }

  .row-remove {
    width: 28px;
    height: 28px;
    display: grid;
    place-items: center;
    border: none;
    border-radius: 6px;
    background: none;
    color: var(--muted-foreground);
    cursor: pointer;
  }
  .row-remove:hover {
    background: var(--red-soft);
    color: var(--red);
  }
  .list-add {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    margin-top: 10px;
    padding: 4px 2px;
    border: none;
    background: none;
    font: inherit;
    font-size: 13px;
    font-weight: 500;
    color: var(--primary);
    cursor: pointer;
  }
  .list-add:hover {
    text-decoration: underline;
  }
  .list-add:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  /* On a phone the settings page scrolls the document, not .set-content,
     so the footer sticks to the bottom of the screen instead. */
  @media (max-width: 767px) {
    .payroll-foot {
      position: sticky;
      bottom: 0;
      z-index: 5;
      padding: 12px 16px;
    }
  }

  @media (max-width: 640px) {
    .group-row {
      grid-template-columns: minmax(0, 1fr) 28px;
    }
    .group-row > :global(:first-child) {
      grid-column: 1;
    }
    .group-row > :global(:nth-child(2)),
    .group-row > :global(:nth-child(3)) {
      grid-column: 1;
    }
    .group-row > :global(:last-child) {
      grid-column: 2;
      grid-row: 1;
    }
    .group-head {
      display: none;
    }
    .item-fields {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
