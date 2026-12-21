<script lang="ts">
  import { Dialog } from "bits-ui";
  import { Button } from "$lib/components/ui/button/index.js";
  import type { Snippet } from "svelte";

  let {
    open = $bindable(false),
    label,
    description,
    busy,
    error,
    danger = false,
    disabled = false,
    onStart,
    onSubmit,
    children,
  }: {
    open?: boolean;
    label: string;
    description: string;
    busy: boolean;
    error: string;
    danger?: boolean;
    disabled?: boolean;
    onStart: () => void;
    onSubmit: (event: SubmitEvent) => void;
    children: Snippet;
  } = $props();
</script>

<Dialog.Root
  {open}
  onOpenChange={(next) => {
    if (busy) return;
    if (next) onStart();
    open = next;
  }}
>
  <Dialog.Trigger class="sheet-btn">{label}</Dialog.Trigger>
  <Dialog.Portal>
    <Dialog.Overlay class="fixed inset-0 z-[60] bg-black/35" />
    <Dialog.Content
      class="bg-popover text-popover-foreground fixed top-1/2 left-1/2 z-[60] max-h-[90dvh] w-[min(92vw,420px)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg border p-5 shadow-lg"
      escapeKeydownBehavior={busy ? "ignore" : "close"}
      interactOutsideBehavior={busy ? "ignore" : "close"}
    >
      <Dialog.Title class="text-[15px] font-semibold">{label}</Dialog.Title>
      <Dialog.Description
        class="text-muted-foreground mt-2 text-[13px] leading-relaxed"
        >{description}</Dialog.Description
      >
      <form class="mt-4" onsubmit={onSubmit}>
        {@render children()}
        {#if error}<p class="form-error" role="alert">{error}</p>{/if}
        <div class="mt-5 flex justify-end gap-2">
          <Dialog.Close>
            {#snippet child({ props })}
              <Button
                {...props}
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}>Cancel</Button
              >
            {/snippet}
          </Dialog.Close>
          <Button
            type="submit"
            variant={danger ? "destructive" : "default"}
            size="sm"
            disabled={busy || disabled}
          >
            {busy ? "Saving…" : label}
          </Button>
        </div>
      </form>
    </Dialog.Content>
  </Dialog.Portal>
</Dialog.Root>
