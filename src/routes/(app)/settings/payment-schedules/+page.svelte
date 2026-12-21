<script lang="ts">
  import { enhance } from "$app/forms";
  import { Plus } from "@lucide/svelte";
  import { toast } from "svelte-sonner";
  import type { SubmitFunction } from "@sveltejs/kit";
  import SettingsNav from "$lib/components/settings/SettingsNav.svelte";
  import DepositScheduleEditor from "$lib/components/sales/DepositScheduleEditor.svelte";
  import {
    depositScheduleDraft,
    draftPaymentSchedule,
  } from "$lib/components/sales/deposit-schedule-draft.js";
  import ConfirmDialog from "$lib/components/ui/ConfirmDialog.svelte";
  import { Button } from "$lib/components/ui/button/index.js";
  import { Input } from "$lib/components/ui/input/index.js";
  import type { PaymentSchedulePreset } from "$lib/sales/deposit-terms.js";
  import type { PageData } from "./$types.js";

  let { data }: { data: PageData } = $props();
  let editing = $state(false);
  let presetId = $state("");
  let name = $state("");
  let draft = $state(depositScheduleDraft());
  let saving = $state(false);
  let message = $state("");
  let confirmRemove = $state(false);
  let removeForm = $state<HTMLFormElement>();
  const original = $derived(
    data.presets.find((preset) => preset.id === presetId),
  );
  const currency = $derived(original?.currency ?? data.currency);

  function edit(preset?: PaymentSchedulePreset) {
    presetId = preset?.id ?? "";
    name = preset?.name ?? "";
    draft = depositScheduleDraft(
      preset ? { milestones: preset.milestones, balanceDueDate: null } : null,
    );
    message = "";
    editing = true;
  }

  const submit: SubmitFunction = ({ formData, formElement, cancel }) => {
    message = "";
    const removing = formElement === removeForm;
    if (!removing) {
      const schedule = draftPaymentSchedule(draft);
      if (!schedule.ok || !schedule.terms) {
        message = schedule.ok
          ? "Add at least one advance milestone."
          : schedule.reason;
        cancel();
        return;
      }
      formData.set("milestones", JSON.stringify(schedule.terms.milestones));
    }
    saving = true;
    return async ({ result, update }) => {
      try {
        await update({ reset: false });
        if (result.type === "success") {
          editing = false;
          toast.success(removing ? "Preset deleted." : "Preset saved.");
        } else if (result.type === "failure") {
          message = String(
            result.data?.error ?? "Could not update the preset.",
          );
        }
      } finally {
        saving = false;
      }
    };
  };
</script>

<svelte:head><title>Payment schedules - Akaun</title></svelte:head>

<div class="screen">
  <header class="topbar">
    <div class="topbar-left">
      <h1 class="page-title">Settings</h1>
      <p class="page-sub">Configure your workspace</p>
    </div>
  </header>

  <div class="set-layout">
    <SettingsNav
      active="payment-schedules"
      canManageSettings
      canSeeSettings={data.canSeeSettings}
      canReadTax={data.canReadTax}
      canSeeBooks={data.canSeeBooks}
      canManageUsers={data.canManageUsers}
    />
    <div class="set-content">
      <section class="set-section">
        <div class="set-section-head">
          <h2 class="set-section-title">Payment schedules</h2>
          <p class="set-section-sub">
            Save reusable milestones for draft quotations.
          </p>
        </div>

        {#if editing}
          <form method="POST" action="?/save" use:enhance={submit}>
            <input type="hidden" name="id" value={presetId} />
            <fieldset disabled={saving} class="set-fieldset">
              <div class="field">
                <label class="field-label" for="preset-name">Preset name</label>
                <Input
                  id="preset-name"
                  name="name"
                  bind:value={name}
                  maxlength={120}
                  required
                />
              </div>
              <DepositScheduleEditor bind:draft {currency} presetMode />
              <p class="set-section-sub balance-note">
                Any remaining balance is due on delivery. You can set specific
                due dates on each quotation.
              </p>
              {#if message}<p class="preset-error" role="alert">
                  {message}
                </p>{/if}
              <div class="preset-actions">
                {#if original}
                  <Button
                    type="button"
                    variant="outline"
                    onclick={() => (confirmRemove = true)}>Delete preset</Button
                  >
                {/if}
                <div class="save-actions">
                  <Button
                    type="button"
                    variant="outline"
                    onclick={() => (editing = false)}>Cancel</Button
                  >
                  <Button type="submit" disabled={saving}
                    >{saving ? "Saving…" : "Save preset"}</Button
                  >
                </div>
              </div>
            </fieldset>
          </form>
          {#if original}
            <form
              method="POST"
              action="?/remove"
              bind:this={removeForm}
              use:enhance={submit}
              hidden
            >
              <input type="hidden" name="id" value={presetId} />
            </form>
          {/if}
        {:else}
          {#if data.presets.length}
            <ul class="set-rows">
              {#each data.presets as preset (preset.id)}
                <li class="set-row">
                  <div>
                    <div class="set-row-label">{preset.name}</div>
                    <p class="set-section-sub">
                      {preset.milestones.length}
                      {preset.milestones.length === 1
                        ? "milestone"
                        : "milestones"}{preset.currency
                        ? ` · ${preset.currency}`
                        : ""}
                    </p>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    aria-label={`Edit ${preset.name}`}
                    onclick={() => edit(preset)}>Edit</Button
                  >
                </li>
              {/each}
            </ul>
          {:else}
            <p class="set-section-sub">No presets yet.</p>
          {/if}
          <Button class="mt-4" type="button" onclick={() => edit()}
            ><Plus size={16} /> New preset</Button
          >
        {/if}
      </section>
    </div>
  </div>
</div>

<ConfirmDialog
  bind:open={confirmRemove}
  title="Delete payment schedule preset?"
  description={`“${original?.name ?? ""}” will no longer be available on quotations.`}
  confirmLabel="Delete preset"
  danger
  onConfirm={() => removeForm?.requestSubmit()}
/>

<style>
  .set-fieldset {
    min-width: 0;
    margin: 0;
    padding: 0;
    border: 0;
  }
  .balance-note {
    margin-top: 12px;
  }
  .preset-actions,
  .save-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .preset-actions {
    margin-top: 16px;
  }
  .save-actions {
    margin-left: auto;
  }
  .preset-error {
    margin-top: 12px;
    color: var(--red);
    font-size: 13px;
  }
</style>
