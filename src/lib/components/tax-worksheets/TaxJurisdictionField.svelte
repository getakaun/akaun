<script lang="ts">
  import { untrack } from "svelte";
  import * as Select from "$lib/components/ui/select/index.js";
  import { COUNTRIES, countryLabel, isKnownCountry } from "$lib/countries.js";
  let {
    value = $bindable(null),
    disabled = false,
    id = "tax-jurisdiction",
  }: { value: string | null; disabled?: boolean; id?: string } = $props();
  // A stored code outside the ISO list (an older "Other" entry) stays a choice,
  // so opening the field never silently drops what was saved.
  const stored = untrack(() =>
    value && !isKnownCountry(value) ? value : null,
  );
</script>

<div class="field">
  <label class="field-label" for={id}>Tax jurisdiction</label><Select.Root
    type="single"
    value={value ?? ""}
    {disabled}
    onValueChange={(code) => (value = code || null)}
    ><Select.Trigger {id} class="w-full justify-between"
      >{value ? countryLabel(value) : "Select country"}</Select.Trigger
    ><Select.Content
      >{#if stored}<Select.Item
          value={stored}
          label={`${stored} (unlisted code)`}
        />{/if}{#each COUNTRIES as c (c.code)}<Select.Item
          value={c.code}
          label={c.label}
        />{/each}</Select.Content
    ></Select.Root
  >
  <p class="field-hint">
    Independent of book currency. No country’s tax rules are automatically
    certified.
  </p>
</div>
