<script lang="ts">
  import { invalidateAll } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { Input } from "$lib/components/ui/input/index.js";

  let {
    recordId,
    receipt,
    canIssue,
    voided,
  }: {
    recordId: number;
    receipt: { number: string; issueDate: string } | null;
    canIssue: boolean;
    voided: boolean;
  } = $props();
  const url = $derived(
    resolve("/api/records/[id]/receipt", { id: String(recordId) }),
  );
  let method = $state("");
  let working = $state(false);
  let failure = $state("");
  let editing = $state(false);

  async function issue(event: SubmitEvent) {
    event.preventDefault();
    if (working) return;
    working = true;
    failure = "";
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ method }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        failure =
          body?.reason ?? body?.error ?? "The receipt could not be issued.";
        return;
      }
      editing = false;
      await invalidateAll();
    } catch {
      failure =
        "The result could not be confirmed. Retry to check whether the receipt was issued.";
    } finally {
      working = false;
    }
  }
</script>

{#if receipt || (canIssue && !voided)}
  <section class="detail-card">
    <div class="detail-card-head">
      <span class="detail-card-title">Official receipt</span>
    </div>
    {#if receipt}
      <p>{receipt.number} · {receipt.issueDate}{voided ? " · Void" : ""}</p>
      <div class="mt-2 flex flex-wrap gap-2">
        <a class="sheet-btn" href={url} target="_blank" rel="noopener"
          >Preview and print</a
        >
        <a class="sheet-btn" href={resolve("/api/records/[id]/receipt?download=1", { id: String(recordId) })}>Download PDF</a>
      </div>
    {:else if editing}
      <form onsubmit={issue}>
        <label class="field"
          ><span class="field-label">Payment method (if known)</span>
          <Input bind:value={method} maxlength={80} />
        </label>
        {#if failure}<p class="form-error" role="alert">{failure}</p>{/if}
        <div class="flex flex-wrap gap-2">
          <button class="sheet-btn sheet-btn-primary" disabled={working}
            >Issue receipt</button
          >
          <button
            class="sheet-btn"
            type="button"
            disabled={working}
            onclick={() => (editing = false)}>Cancel</button
          >
        </div>
      </form>
    {:else}
      <button class="sheet-btn" type="button" onclick={() => (editing = true)}
        >Issue receipt</button
      >
    {/if}
  </section>
{/if}
