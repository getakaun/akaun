<script lang="ts">
  import PayrollWorkspace from "$lib/components/payroll/PayrollWorkspace.svelte";
  import type { PageData, ActionData } from "./$types.js";
  let { data, form }: { data: PageData; form: ActionData } = $props();
</script>

{#key `${data.mode}-${data.selectedDocument?.id ?? data.editorDocument?.id ?? "new"}`}
  <PayrollWorkspace {data} {form} />
{/key}
