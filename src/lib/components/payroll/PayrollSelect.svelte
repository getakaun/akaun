<script lang="ts">
  import { tick } from "svelte";
  import * as Select from "$lib/components/ui/select/index.js";

  let {
    value = $bindable(""),
    options,
    placeholder,
    label,
    id,
    name,
    disabled = false,
    triggerClass = "w-full",
    resetAfterPick = false,
    onValueChange,
  }: {
    value?: string;
    options: { value: string; label: string }[];
    placeholder: string;
    label: string;
    id?: string;
    name?: string;
    disabled?: boolean;
    triggerClass?: string;
    resetAfterPick?: boolean;
    onValueChange?: (value: string) => void;
  } = $props();
</script>

{#if name}<input type="hidden" {name} {value} />{/if}
<Select.Root
  type="single"
  bind:value
  {disabled}
  onValueChange={(next) => {
    onValueChange?.(next);
    if (resetAfterPick && next)
      void tick().then(() => {
        value = "";
      });
  }}
>
  <Select.Trigger {id} aria-label={label} class={triggerClass}>
    <span class="min-w-0 truncate"
      >{options.find((option) => option.value === value)?.label ??
        placeholder}</span
    >
  </Select.Trigger>
  <Select.Content>
    {#each options as option (option.value)}
      <Select.Item value={option.value} label={option.label} />
    {/each}
  </Select.Content>
</Select.Root>
