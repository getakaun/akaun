<script lang="ts">
  import { SvelteMap } from "svelte/reactivity";
  import { invalidateAll } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { Plus } from "@lucide/svelte";
  import { toast } from "svelte-sonner";
  import { Button } from "$lib/components/ui/button/index.js";
  import BackLink from "$lib/components/ui/BackLink.svelte";
  import SettingsNav from "./SettingsNav.svelte";
  import AssetTaxSchemesSheet from "./AssetTaxSchemesSheet.svelte";
  import { assetTaxSchemeRemark } from "$lib/asset-tax-scheme.js";
  import { countryLabel } from "$lib/countries.js";
  import { createResourceStream } from "$lib/sse.js";
  import type { AssetTaxSchemeVersion } from "$lib/server/queries/asset-tax-schemes.js";
  let {
    schemes,
    canManage,
    canSeeSettings,
    canSeeBooks = false,
    canManageSettings = false,
    canManageUsers = false,
    country = null,
  }: {
    schemes: AssetTaxSchemeVersion[];
    canManage: boolean;
    canSeeSettings: boolean;
    canSeeBooks?: boolean;
    canManageSettings?: boolean;
    canManageUsers?: boolean;
    country?: string | null;
  } = $props();
  const latest = $derived([
    ...new SvelteMap(schemes.map((s) => [s.familyKey, s])).values(),
  ]);
  let editing = $state(false);
  let familyKey = $state<string | null>(null);
  createResourceStream("/api/tax/stream", () => {
    void invalidateAll();
  });
  function open(family: string | null = null) {
    familyKey = family;
    editing = true;
  }
  async function saved() {
    await invalidateAll();
    toast.success("Asset tax scheme saved");
  }
</script>

<div class="screen">
  <header class="topbar">
    <div class="topbar-left">
      {#if !canSeeSettings}<BackLink
          href={resolve("/(app)/tax")}
          label="Annual tax"
        />{/if}
      <h1 class="page-title">Settings</h1>
      <p class="page-sub">Configure your workspace</p>
    </div>
  </header>
  <div class="set-layout">
    <SettingsNav
      active="tax"
      {canSeeSettings}
      {canSeeBooks}
      {canManageSettings}
      {canManageUsers}
      canReadTax={true}
    />
    <div class="set-content">
      <section class="set-section">
        <div class="set-section-head">
          <h2 class="set-section-title">Business country</h2>
          <p class="set-section-sub">
            New asset tax worksheets use the business country. Existing
            worksheets keep their own.
          </p>
        </div>
        <div class="set-rows">
          <div class="set-row">
            {#if country}
              <div class="set-row-label">{countryLabel(country)}</div>
            {:else}
              <p class="set-row-value">
                No business country is set. {canSeeSettings
                  ? "Choose it in General settings."
                  : "Someone with settings access can choose it in General settings."}
              </p>
            {/if}
            {#if canSeeSettings}<a
                class="country-link"
                href={resolve("/(app)/settings?tab=general")}
                >Change in General settings →</a
              >{/if}
          </div>
        </div>
      </section>
      <section class="set-section">
        <div class="set-section-head scheme-section-head">
          <div>
            <h2 class="set-section-title">Asset tax schemes</h2>
            <p class="set-section-sub">
              Reusable rates for your annual asset tax workings.
            </p>
          </div>
          {#if canManage}
            <Button size="sm" onclick={() => open()}
              ><Plus size={14} />New scheme</Button
            >
          {/if}
        </div>
        {#if !canManage}<p class="field-hint scheme-notice">
            Read-only. Tax update permission is required to make changes.
          </p>{/if}
        <div class="set-rows">
          {#if latest.length === 0}
            <div class="set-row">
              <p class="set-row-value">
                No schemes yet. Create a scheme to reuse its rates in annual tax
                worksheets.
              </p>
            </div>
          {:else}
            {#each latest as scheme (scheme.id)}
              {@const remark = assetTaxSchemeRemark(scheme.definition)}
              <div class="set-row">
                <div class="scheme-details">
                  <div class="set-row-label">{scheme.definition.name}</div>
                  <p class="set-desc">
                    {countryLabel(scheme.definition.jurisdiction)} · {scheme
                      .definition.yearTo === scheme.definition.yearFrom
                      ? scheme.definition.yearFrom
                      : `${scheme.definition.yearFrom}–${scheme.definition.yearTo ?? "onwards"}`}
                  </p>
                  <p class="set-desc">
                    First year {scheme.definition.firstYearRateBps / 100}% ·
                    Regular {scheme.definition.regularRateBps / 100}%
                  </p>
                  <p class="set-desc">
                    {scheme.definition.method === "original_cost"
                      ? "Business-use qualifying cost"
                      : "Remaining tax residual"}
                  </p>
                  {#if remark}<p class="set-desc scheme-remark">
                      {remark}
                    </p>{/if}
                </div>
                {#if canManage}<Button
                    variant="outline"
                    size="sm"
                    onclick={() => open(scheme.familyKey)}
                    aria-label={`Edit ${scheme.definition.name}`}>Edit</Button
                  >{/if}
              </div>
            {/each}
          {/if}
        </div>
        <p class="field-hint scheme-notice">
          Custom schemes. Confirm the applicable tax rules before use.
        </p>
      </section>
    </div>
  </div>
</div>
{#if editing}<AssetTaxSchemesSheet
    {schemes}
    initialFamilyKey={familyKey}
    onclose={() => (editing = false)}
    onsaved={saved}
  />{/if}

<style>
  .country-link {
    flex-shrink: 0;
    color: var(--primary);
    text-decoration: none;
    font-size: 13px;
  }
  .scheme-section-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 12px;
  }
  .scheme-details {
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .scheme-remark {
    white-space: pre-wrap;
  }
  .scheme-notice {
    margin-top: 12px;
    margin-bottom: 12px;
  }
</style>
