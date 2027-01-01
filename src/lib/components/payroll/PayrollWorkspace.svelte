<script lang="ts">
  import { onMount, untrack } from "svelte";
  import { resolve } from "$app/paths";
  import { enhance } from "$app/forms";
  import { invalidateAll, goto, replaceState } from "$app/navigation";
  import {
    MAX_PAY_ITEMS,
    PAY_ITEM_LABELS,
    type PayrollDraft,
    type PayrollLine,
  } from "$lib/payroll.js";
  import {
    activeStatutoryItems,
    isStatutoryItemOf,
    statutoryModuleFor,
  } from "$lib/payroll/statutory.js";
  import PayrollSelect from "./PayrollSelect.svelte";
  import { parseMinor } from "$lib/money-input.js";
  import { AccountType, AccountSubType } from "$lib/enums.js";
  import { localToday } from "$lib/local-date.js";
  import { SvelteURL, SvelteURLSearchParams } from "svelte/reactivity";
  import { page } from "$app/state";
  import {
    Plus,
    Search,
    Wallet,
    FileText,
    ArrowRight,
    Settings2,
    ShieldCheck,
    Download,
  } from "@lucide/svelte";
  import ConfirmDialog from "$lib/components/ui/ConfirmDialog.svelte";
  import DetailPage from "$lib/components/ui/DetailPage.svelte";
  import StatusBadge from "$lib/components/ui/StatusBadge.svelte";
  import EmptyState from "$lib/components/ui/EmptyState.svelte";
  import DatePicker from "$lib/components/ui/date-picker/DatePicker.svelte";
  import "$lib/components/reports/reports.css";
  import { formatDate, formatMinorAmount } from "$lib/format.js";
  import type {
    PayrollDraftSummary,
    PayrollPageData as PageData,
    PayrollFormData as ActionData,
  } from "$lib/server/payroll-pages.js";

  let { data, form }: { data: PageData; form: ActionData } = $props();
  const money = formatMinorAmount;
  const today = localToday();
  // The business country's statutory rules (Settings → General), when Akaun
  // has them; automatic mode calculates the enabled items.
  const rules = $derived(statutoryModuleFor(data.statutory?.country));
  const enabledStatutory = $derived(
    rules ? activeStatutoryItems(rules, data.items) : new Set<string>(),
  );
  const statutoryAvailable = $derived(enabledStatutory.size > 0);
  function blank(): PayrollDraft {
    const auto =
      statutoryAvailable && !!rules?.rulesForMonth(today.slice(0, 7));
    return {
      workerId: 0,
      periodStart: today,
      periodEnd: today,
      accountingDate: today,
      cutoffReviewed: false,
      gross: "",
      particulars: "",
      statutory: auto ? {} : undefined,
      items: data.items
        .filter(
          (item) =>
            item.active &&
            item.requiredReview &&
            (!auto || !isStatutoryItemOf(rules, item.id)),
        )
        .map((item) => blankItem(item.id)),
    };
  }
  function blankItem(itemId: string): PayrollLine {
    return { itemId, amount: "", assessment: "amount", reason: "" };
  }
  function copyDraft(value: PayrollDraft): PayrollDraft {
    return structuredClone($state.snapshot(value));
  }
  const initialDocument = untrack(() => data.editorDocument);
  const selected = $derived(data.selectedDocument);
  const editingId = untrack(() =>
    data.mode === "detail" ? initialDocument?.id : undefined,
  );
  let expectedVersion = $state(
    untrack(() =>
      initialDocument && editingId ? initialDocument.version : undefined,
    ),
  );
  let initialDraft = $state.raw(
    untrack(() => copyDraft(initialDocument?.draft ?? blank())),
  );
  let draft = $state<PayrollDraft>(untrack(() => copyDraft(initialDraft)));
  const monthRules = $derived(
    rules?.rulesForMonth(draft.periodEnd.slice(0, 7)),
  );
  const autoAllowedForMonth = $derived(statutoryAvailable && !!monthRules);
  function setStatutoryMode(active: boolean) {
    if (active) {
      draft.statutory = {};
      draft.items = draft.items.filter(
        (line) => !isStatutoryItemOf(rules, line.itemId),
      );
    } else {
      draft.statutory = undefined;
      for (const item of data.items) {
        if (
          item.active &&
          item.requiredReview &&
          !draft.items.some((line) => line.itemId === item.id)
        )
          draft.items.push(blankItem(item.id));
      }
    }
  }
  const itemById = $derived(new Map(data.items.map((item) => [item.id, item])));
  const addableItems = $derived(
    data.items.filter(
      (item) =>
        item.active &&
        (!draft.statutory || !isStatutoryItemOf(rules, item.id)) &&
        !draft.items.some((line) => line.itemId === item.id),
    ),
  );
  const draftTotals = $derived.by(() => {
    const base = parseMinor(draft.gross);
    let gross = base.ok && base.minor >= 0 ? base.minor : 0;
    let deductions = 0;
    let contributions = 0;
    for (const line of draft.items) {
      if (line.assessment === "not_applicable") continue;
      const amount = parseMinor(line.amount);
      if (!amount.ok || amount.minor < 0) continue;
      switch (itemById.get(line.itemId)?.type) {
        case "earning":
          gross += amount.minor;
          break;
        case "deduction":
          deductions += amount.minor;
          break;
        case "contribution":
          contributions += amount.minor;
          break;
      }
    }
    return {
      gross,
      deductions,
      contributions,
      net: gross - deductions,
      cost: gross + contributions,
    };
  });
  let saving = $state(false);
  let saved = $state(false);
  let draftForm = $state<HTMLFormElement>();
  let draftMode = $state(
    untrack(() => data.mode === "create" || !!data.editorDocument),
  );
  let refreshOpen = $state(false);
  let confirming = $state(false);
  const externalUpdate = $derived(
    !!(draftMode && editingId && selected?.version !== expectedVersion),
  );
  $effect(() => {
    if (data.selectedDocument?.snapshot && !dirty) draftMode = false;
  });
  const dirty = $derived(
    draftMode &&
      !saved &&
      JSON.stringify(draft) !== JSON.stringify(initialDraft),
  );
  let search = $state(untrack(() => page.url.searchParams.get("search") ?? ""));
  let status = $state(untrack(() => page.url.searchParams.get("status") ?? ""));
  function rememberFilters(nextSearch: string, nextStatus: string) {
    const url = new SvelteURL(page.url);
    for (const [key, value] of [
      ["search", nextSearch],
      ["status", nextStatus],
    ]) {
      if (value) url.searchParams.set(key, value);
      else url.searchParams.delete(key);
    }
    // eslint-disable-next-line svelte/no-navigation-without-resolve -- Only query parameters of the already-resolved current URL change.
    replaceState(url, page.state);
  }
  function workspaceHref(
    target = "documents",
    before?: number,
    focus?: number,
  ) {
    const query = new SvelteURLSearchParams();
    if (target !== "documents") query.set("view", target);
    if (before) query.set("before", String(before));
    if (focus) query.set("payroll", String(focus));
    if (search) query.set("search", search);
    if (status) query.set("status", status);
    return resolve(`/payroll?${query.toString()}`);
  }
  const requestedView = $derived(
    page.url.searchParams.get("view") ?? "documents",
  );
  const view = $derived(
    [
      "documents",
      "reconciliation",
      ...(data.permissions.pay ? ["payments"] : []),
    ].includes(requestedView)
      ? requestedView
      : "documents",
  );
  const shown = $derived(
    data.documents.filter(
      (d) =>
        (!status || d.state === status) &&
        `${workerName(d)} ${d.reference ?? `Draft #${d.id}`} ${d.periodStart} ${d.periodEnd}`
          .toLowerCase()
          .includes(search.trim().toLowerCase()),
    ),
  );
  const draftCount = $derived(
    data.documents.filter((d) => !d.accrualRecordId).length,
  );
  const dueCount = $derived(
    data.documents.filter((d) => d.outstandingMinor > 0).length,
  );
  const paidCount = $derived(
    data.documents.filter((d) => d.state === "Paid").length,
  );
  const reconciliationIssues = $derived(
    data.reconciliation.filter((r) => r.differenceMinor || r.unownedMovements)
      .length,
  );
  function workerName(d: PageData["documents"][number]) {
    return (
      d.snapshot?.worker.name ??
      data.workers.find((w) => w.id === d.workerId)?.name ??
      "Employee"
    );
  }
  function statusCode(state: string) {
    return state.toLowerCase().replaceAll(" ", "-");
  }
  function resetDraft() {
    draft = copyDraft(initialDraft);
    if (data.mode === "create") void goto(resolve("/payroll"));
  }

  const replacesId = untrack(() =>
    data.mode === "create" ? initialDocument?.id : undefined,
  );
  let operationKey = $state("");
  let paymentDate = $state(today);
  let bankAccountId = $state(0);
  let payeeContactId = $state(0);
  let paymentReference = $state("");
  let paymentAmounts = $state<Record<number, string>>({});
  let confirmDuplicate = $state(false);
  const banks = $derived(
    data.accounts.filter(
      (a) => a.type === AccountType.Asset && a.subType === AccountSubType.Bank,
    ),
  );
  const paymentDocuments = $derived(
    selected && !data.documents.some((d) => d.id === selected.id)
      ? [...data.documents, selected]
      : data.documents,
  );
  const obligations = $derived(
    paymentDocuments.flatMap((d) =>
      d.obligations
        .filter((o) => o.outstandingMinor > 0)
        .map((o) => ({
          ...o,
          reference: d.reference!,
          worker: d.snapshot!.worker.name,
          label: obligationLabel(d, o.kind),
        })),
    ),
  );
  function obligationLabel(
    document: PageData["documents"][number],
    kind: string,
  ) {
    return (
      document.snapshot?.mappings.find((mapping) => mapping.kind === kind)
        ?.label || (kind === "salary" ? "Wages" : kind)
    );
  }
  const payees = $derived([
    ...new Map(
      obligations.map((obligation) => {
        const document = paymentDocuments.find((d) =>
          d.obligations.some((row) => row.id === obligation.id),
        )!;
        const name =
          obligation.kind === "salary"
            ? obligation.worker
            : document.snapshot!.mappings.find(
                (mapping) => mapping.kind === obligation.kind,
              )!.payeeName!;
        return [
          obligation.payeeContactId,
          { id: obligation.payeeContactId, name },
        ];
      }),
    ).values(),
  ]);
  const paymentReady = $derived(
    !!operationKey &&
      !!bankAccountId &&
      !!payeeContactId &&
      obligations.some(
        (o) =>
          o.payeeContactId === payeeContactId && !!paymentAmounts[o.id]?.trim(),
      ),
  );
  const approvalPreview = $derived(
    !dirty && !externalUpdate ? data.approvalPreview : undefined,
  );
  let calculationRefresh = $state(0);
  const calculationRequest = $derived(
    draftMode &&
      !externalUpdate &&
      !approvalPreview &&
      data.permissions.draft &&
      draft.workerId &&
      draft.gross.trim()
      ? { body: JSON.stringify(draft), refresh: calculationRefresh }
      : null,
  );
  let calculation = $state.raw<{
    request: NonNullable<typeof calculationRequest>;
    summary?: PayrollDraftSummary;
    error?: string;
    retryable?: boolean;
  } | null>(null);
  $effect(() => {
    const request = calculationRequest;
    if (!request) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(resolve("/api/payroll/preview"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: request.body,
          signal: controller.signal,
        });
        if (response.status >= 500)
          throw new Error("Payroll preview unavailable");
        const result = await response.json();
        if (controller.signal.aborted) return;
        calculation = response.ok
          ? { request, summary: result as PayrollDraftSummary }
          : {
              request,
              error: result.error ?? "Payroll could not be calculated.",
            };
      } catch {
        if (controller.signal.aborted) return;
        calculation = {
          request,
          error: "Payroll totals could not be loaded.",
          retryable: true,
        };
      }
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  });
  const currentCalculation = $derived(
    calculation?.request === calculationRequest ? calculation : null,
  );
  const summary = $derived(
    approvalPreview?.ok
      ? approvalPreview.value.snapshot
      : currentCalculation?.summary,
  );
  const calculationError = $derived(
    approvalPreview && !approvalPreview.ok
      ? approvalPreview.reason
      : currentCalculation?.error,
  );
  const summaryTotals = $derived(
    summary
      ? {
          gross: summary.grossMinor,
          deductions: summary.grossMinor - summary.netMinor,
          net: summary.netMinor,
          contributions: summary.employerCostMinor - summary.grossMinor,
          cost: summary.employerCostMinor,
        }
      : !draft.statutory && draft.gross.trim()
        ? draftTotals
        : null,
  );
  const errorMessage = $derived(form && "error" in form ? form.error : null);
  function edit(document: PageData["documents"][number], replace = false) {
    void goto(
      replace
        ? resolve(`/payroll/new?replaces=${document.id}`)
        : resolve("/(app)/payroll/[id]", { id: String(document.id) }),
    );
  }
  onMount(() => {
    operationKey = crypto.randomUUID();
    const source = new EventSource(resolve("/api/payroll/stream"));
    source.onmessage = () => {
      calculationRefresh += 1;
      void invalidateAll();
    };
    return () => source.close();
  });
</script>

<svelte:head
  ><title
    >{data.mode === "create"
      ? "New payroll"
      : (selected?.reference ?? "Payroll")} - Akaun</title
  ></svelte:head
>
{#snippet errorBanner()}{#if errorMessage}<div
      role="alert"
      class="payroll-alert"
    >
      {errorMessage}
    </div>{/if}{#if externalUpdate}<div role="alert" class="payroll-alert">
      This payroll changed in another session. Your fields are preserved. <button
        type="button"
        class="btn-outline btn-sm"
        onclick={() => (refreshOpen = true)}>Load latest</button
      >
    </div>{/if}{/snippet}
{#snippet documentActivity()}
  {#if selected}
    <section class="detail-card">
      <h2 class="detail-card-title">Document activity</h2>
      {#each selected.history as h (h.id)}<p class="mt-1 text-sm">
          {h.createdAt} · {h.action}{h.reason ? ` · ${h.reason}` : ""}
        </p>{/each}
    </section>{/if}
{/snippet}
{#snippet draftRail()}
  <section
    class="detail-card payroll-summary"
    aria-labelledby="payroll-summary-title"
  >
    <div class="detail-card-head">
      <h2 class="detail-card-title" id="payroll-summary-title">
        Payroll summary
      </h2>
    </div>
    {#if summaryTotals}
      <dl class="payroll-totals">
        <div>
          <dt>Gross pay</dt>
          <dd>MYR {money(summaryTotals.gross)}</dd>
        </div>
        <div>
          <dt>Deductions</dt>
          <dd>MYR {money(summaryTotals.deductions)}</dd>
        </div>
        <div class="payroll-net">
          <dt>Net pay</dt>
          <dd>MYR {money(summaryTotals.net)}</dd>
        </div>
        <div>
          <dt>Employer contributions</dt>
          <dd>MYR {money(summaryTotals.contributions)}</dd>
        </div>
        <div>
          <dt>Employer cost</dt>
          <dd>MYR {money(summaryTotals.cost)}</dd>
        </div>
      </dl>
    {/if}
    {#if externalUpdate}
      <p class="field-hint">Load the latest draft to refresh payroll totals.</p>
    {:else if calculationError}
      <p class="field-hint" role="status">{calculationError}</p>
      {#if currentCalculation?.retryable}<button
          type="button"
          class="btn-outline btn-sm"
          onclick={() => (calculationRefresh += 1)}>Retry calculation</button
        >{/if}
    {:else if calculationRequest && !currentCalculation}
      <p class="field-hint" role="status">Calculating payroll…</p>
    {:else if !summaryTotals}
      <p class="field-hint">
        Choose an employee and enter base wages to calculate payroll.
      </p>
    {/if}
    {#if summary?.statutory}
      {@const calculatedRules = rules?.rulesForMonth(summary.statutory.month)}
      <table class="payroll-calculated-items">
        <caption
          >{calculatedRules?.version === summary.statutory.rules
            ? calculatedRules.name
            : summary.statutory.rules} calculation</caption
        >
        <thead
          ><tr
            ><th scope="col">Pay item</th><th scope="col">Amount (MYR)</th></tr
          ></thead
        >
        <tbody>
          {#each summary.components as item (item.itemId)}
            <tr>
              <td
                >{item.name}
                <div class="field-hint">{PAY_ITEM_LABELS[item.type]}</div></td
              >
              <td>{money(item.amountMinor)}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    {/if}
    {#if summary?.mappings.length}
      <details class="payroll-mappings">
        <summary>Accounts and recipients</summary>
        <dl>
          {#each summary.mappings as mapping (mapping.kind)}
            <dt>{mapping.label || mapping.kind}</dt>
            <dd>
              {mapping.accountName} · {mapping.payeeName ??
                data.workers.find((worker) => worker.id === draft.workerId)
                  ?.name ??
                "Employee"}
            </dd>
          {/each}
        </dl>
      </details>
    {/if}
    {#if approvalPreview?.ok && approvalPreview.value.version === expectedVersion && editingId}
      <form
        method="POST"
        action="?/approve"
        class="payroll-confirm"
        use:enhance={() => {
          confirming = true;
          return async ({ result, update }) => {
            try {
              await update();
              if (result.type === "failure") await invalidateAll();
            } finally {
              confirming = false;
            }
          };
        }}
      >
        <input type="hidden" name="documentId" value={editingId} />
        <input
          type="hidden"
          name="expectedVersion"
          value={approvalPreview.value.version}
        />
        <input
          type="hidden"
          name="fingerprint"
          value={approvalPreview.value.fingerprint}
        />
        <p class="field-hint" id="payroll-confirm-description">
          {summary?.statutory
            ? "By confirming, you verify that this payroll qualifies for automatic calculation and post it to the ledger."
            : "Confirming posts this payroll to the ledger."}
        </p>
        <button
          type="submit"
          name="reviewed"
          value="on"
          class="btn-primary"
          aria-describedby="payroll-confirm-description"
          disabled={saving || confirming}
        >
          {confirming ? "Confirming…" : "Confirm payroll"}
        </button>
      </form>
    {:else if data.permissions.approve && (!editingId || dirty) && !externalUpdate}
      <p class="field-hint">Save the draft to confirm payroll.</p>
    {/if}
    {#if data.permissions.settings}
      <a class="payroll-link" href={resolve("/(app)/settings/payroll")}
        >Payroll settings <ArrowRight size={13} /></a
      >
    {/if}
  </section>
  {@render documentActivity()}
{/snippet}
{#snippet payrollRail()}
  {#if selected?.snapshot && !selected.voided}<section class="detail-card">
      <div class="detail-card-head">
        <h2 class="detail-card-title">Payment overview</h2>
      </div>
      <div class="detail-amount">
        <span class="detail-amount-cur">MYR</span><span
          class="detail-amount-val num">{money(selected.outstandingMinor)}</span
        >
      </div>
      <p class="card-empty">Outstanding wages and contributions</p>
      {#if data.permissions.pay && selected.outstandingMinor > 0}<a
          class="btn-primary"
          href={resolve(`/payroll?view=payments&payroll=${selected.id}`)}
          >Record payment <ArrowRight size={14} /></a
        >{/if}
    </section>{/if}
  <section class="detail-card">
    <div class="detail-card-head">
      <h2 class="detail-card-title">Payroll record</h2>
    </div>
    <div class="payroll-note compact">
      <ShieldCheck size={18} />
      <p>
        Issued wage particulars are frozen. The payment view updates as
        completed transfers are recorded.
      </p>
    </div>
  </section>
  {@render documentActivity()}
{/snippet}
<div class="payroll-workspace" class:editing-payroll={draftMode}>
  {#if data.mode === "list"}
    <div class="screen">
      <header class="topbar">
        <div class="topbar-left">
          <h1 class="page-title">Payroll</h1>
          <p class="page-sub">
            Wage statements, contributions and completed payments
          </p>
        </div>
        <div class="topbar-right">
          {#if data.permissions.settings}<a
              class="btn-outline btn-sm"
              href={resolve("/(app)/settings/payroll")}
              aria-label="Payroll settings"
              title="Payroll settings"><Settings2 size={16} /></a
            >{/if}
          {#if data.permissions.draft}<a
              class="btn-primary"
              href={resolve("/payroll/new")}><Plus size={15} />New payroll</a
            >{/if}
        </div>
      </header>
      <div class="page-scroll">
        <div class="page-inner payroll-inner">
          {@render errorBanner()}
          <nav class="status-tabs payroll-tabs" aria-label="Payroll workspace">
            {#each [{ key: "documents", label: "Documents" }, ...(data.permissions.pay ? [{ key: "payments", label: "Payments" }] : []), { key: "reconciliation", label: "Reconciliation" }] as tab (tab.key)}<a
                class="status-tab"
                class:active={view === tab.key}
                aria-current={view === tab.key ? "page" : undefined}
                href={workspaceHref(
                  tab.key,
                  data.beforeId,
                  tab.key === "payments" ? selected?.id : undefined,
                )}
                >{tab.label}{#if tab.key === "reconciliation" && reconciliationIssues}<span
                    class="tab-count">{reconciliationIssues}</span
                  >{/if}</a
              >{/each}
          </nav>
          {#if view === "payments" && data.permissions.pay}
            <div class="workspace-intro">
              <h2>Record a payment</h2>
              <p>
                Allocate a bank transfer to one payee across wages,
                contributions or several payroll documents.
              </p>
            </div>
            {#if data.permissions.pay && obligations.length}
              <section class="detail-card payment-card">
                <div class="detail-card-head">
                  <h2 class="detail-card-title">Record a completed transfer</h2>
                </div>
                <p class="text-muted-foreground my-2 text-sm">
                  This records a completed transfer. After saving, match its
                  existing bank movement in Reconciliation.
                </p>
                <form
                  method="POST"
                  action="?/pay"
                  use:enhance={() =>
                    async ({ result, update }) => {
                      await update();
                      if (
                        result.type === "redirect" ||
                        result.type === "success"
                      ) {
                        operationKey = crypto.randomUUID();
                        paymentAmounts = {};
                        paymentReference = "";
                        confirmDuplicate = false;
                      }
                    }}
                  class="space-y-4"
                >
                  <input
                    type="hidden"
                    name="returnDocumentId"
                    value={selected?.id ?? ""}
                  />
                  <input
                    type="hidden"
                    name="payload"
                    value={JSON.stringify({
                      operationKey,
                      date: paymentDate,
                      bankAccountId,
                      payeeContactId,
                      reference: paymentReference,
                      confirmDuplicate,
                      allocations: obligations
                        .filter(
                          (o) =>
                            o.payeeContactId === payeeContactId &&
                            paymentAmounts[o.id]?.trim(),
                        )
                        .map((o) => ({
                          obligationId: o.id,
                          amount: paymentAmounts[o.id],
                        })),
                    })}
                  />
                  <div class="grid gap-3 md:grid-cols-2">
                    <div class="field">
                      <label class="field-label" for="payroll-payee"
                        >Payee</label
                      ><PayrollSelect
                        id="payroll-payee"
                        label="Payee"
                        placeholder="Choose payee"
                        value={payeeContactId ? String(payeeContactId) : ""}
                        options={payees.map((payee) => ({
                          value: String(payee.id),
                          label: payee.name,
                        }))}
                        onValueChange={(value) =>
                          (payeeContactId = Number(value))}
                      />
                    </div>
                    <div class="field">
                      <label class="field-label" for="payroll-bank"
                        >Bank account</label
                      ><PayrollSelect
                        id="payroll-bank"
                        label="Bank account"
                        placeholder="Choose bank"
                        value={bankAccountId ? String(bankAccountId) : ""}
                        options={banks.map((bank) => ({
                          value: String(bank.id),
                          label: bank.name,
                        }))}
                        onValueChange={(value) =>
                          (bankAccountId = Number(value))}
                      />
                    </div>
                    <div class="field">
                      <span class="field-label" id="payment-date-label"
                        >Actual transfer date</span
                      ><DatePicker
                        labelledBy="payment-date-label"
                        bind:value={paymentDate}
                      />
                    </div>
                    <label class="field"
                      >Transfer reference<input
                        class="form-input"
                        bind:value={paymentReference}
                        maxlength="100"
                        required
                      /></label
                    >
                  </div>
                  {#if !payeeContactId}<div class="payroll-note">
                      <Wallet size={18} /><span
                        >Choose a payee to see outstanding wages or
                        contributions and allocate this transfer.</span
                      >
                    </div>{/if}
                  {#each obligations.filter((o) => o.payeeContactId === payeeContactId) as obligation (obligation.id)}<label
                      class="field"
                      >{obligation.worker} · {obligation.reference} · {obligation.label}
                      · MYR {money(obligation.outstandingMinor)} outstanding<input
                        class="form-input"
                        bind:value={paymentAmounts[obligation.id]}
                        inputmode="decimal"
                        placeholder="Amount to allocate, or leave blank"
                      /></label
                    >{/each}
                  <label class="flex items-start gap-2 field"
                    ><input
                      type="checkbox"
                      bind:checked={confirmDuplicate}
                      class="mt-1 payroll-check"
                    />I checked any duplicate warning and confirm this is a
                    separate actual transfer.</label
                  >
                  <button
                    class="btn-primary"
                    type="submit"
                    disabled={!paymentReady}>Record payment</button
                  >
                </form>
              </section>
            {/if}
            {#if !obligations.length}<section class="detail-card">
                <EmptyState
                  title="No outstanding payments on this page"
                  sub="Browse older documents or open a specific payroll to see its outstanding obligations."
                  >{#snippet icon()}<Wallet size={22} />{/snippet}</EmptyState
                >
              </section>{/if}
            <div class="payroll-pagination">
              <span
                >Obligations from this document page{selected
                  ? ` and ${selected.reference ?? `payroll #${selected.id}`}`
                  : ""}. Open an older payroll to include it here.</span
              >
              <nav aria-label="Payment document pages">
                {#if data.beforeId}<a
                    class="btn-outline btn-sm"
                    href={workspaceHref("payments", undefined, selected?.id)}
                    >Latest documents</a
                  >{/if}{#if data.documents.length === 200}<a
                    class="btn-outline btn-sm"
                    href={workspaceHref(
                      "payments",
                      data.documents.at(-1)!.id,
                      selected?.id,
                    )}>Older documents <ArrowRight size={13} /></a
                  >{/if}
              </nav>
            </div>
          {:else if view === "reconciliation"}
            <div class="workspace-intro">
              <h2>Payroll reconciliation</h2>
              <p>
                Compare each payroll liability with its outstanding obligations.
              </p>
            </div>
            <section class="detail-card">
              {#if data.reconciliation.length}<div class="table-card">
                  <table class="rep-table">
                    <thead
                      ><tr
                        ><th>Liability account</th><th class="num"
                          >Ledger (MYR)</th
                        ><th class="num">Outstanding (MYR)</th><th class="num"
                          >Difference (MYR)</th
                        ><th>Check</th></tr
                      ></thead
                    ><tbody
                      >{#each data.reconciliation as row (row.accountId)}<tr
                          ><td
                            >{row.name}{#if row.unownedMovements}<p
                                class="field-hint"
                              >
                                {row.unownedMovements} movements need review
                              </p>{/if}</td
                          ><td class="num">{money(row.glMinor)}</td><td
                            class="num">{money(row.outstandingMinor)}</td
                          ><td class="num">{money(row.differenceMinor)}</td><td
                            ><StatusBadge
                              status={row.differenceMinor ||
                              row.unownedMovements
                                ? "payroll-review"
                                : "payroll-balanced"}
                            /></td
                          ></tr
                        >{/each}</tbody
                    >
                  </table>
                </div>{:else}<EmptyState
                  title="No payroll balances yet"
                  sub="Configured payroll liability accounts will appear here after setup."
                  >{#snippet icon()}<ShieldCheck
                      size={22}
                    />{/snippet}</EmptyState
                >{/if}
            </section>
          {:else}
            <div class="payroll-stats">
              <div class="stat-card">
                <div class="stat-label">Documents loaded</div>
                <div class="stat-value">{data.documents.length}</div>
              </div>
              <div class="stat-card tone-amber">
                <div class="stat-label">Drafts</div>
                <div class="stat-value">{draftCount}</div>
              </div>
              <div class="stat-card tone-red">
                <div class="stat-label">With outstanding balances</div>
                <div class="stat-value">{dueCount}</div>
              </div>
              <div class="stat-card tone-green">
                <div class="stat-label">Fully paid</div>
                <div class="stat-value">{paidCount}</div>
              </div>
            </div>
            {#if !data.mappings.some((m) => m.kind === "salary")}<div
                class="payroll-note"
              >
                <Settings2 size={18} />
                <div>
                  <strong>Set up wages before approving payroll</strong>
                  <p>
                    Choose a wage expense and a dedicated salary liability
                    account.{#if data.permissions.settings}
                      <a
                        class="payroll-link"
                        href={resolve("/(app)/settings/payroll")}
                        >Set up accounts <ArrowRight size={13} /></a
                      >{/if}
                  </p>
                </div>
              </div>{/if}
            <div class="payroll-toolbar">
              <div class="payroll-search">
                <Search size={16} /><input
                  class="form-input"
                  aria-label="Search payroll documents"
                  type="search"
                  placeholder="Search employee or reference…"
                  bind:value={search}
                  oninput={(event) =>
                    rememberFilters(event.currentTarget.value, status)}
                />
              </div>
              <PayrollSelect
                label="Filter payroll status"
                placeholder="All statuses"
                triggerClass="status-filter"
                value={status || "all"}
                options={[
                  { value: "all", label: "All statuses" },
                  ...["Draft", "Unpaid", "Part paid", "Paid", "Voided"].map(
                    (state) => ({ value: state, label: state }),
                  ),
                ]}
                onValueChange={(value) => {
                  status = value === "all" ? "" : value;
                  rememberFilters(search, status);
                }}
              />
            </div>
            <div class="result-meta">
              <span
                >{shown.length} documents{#if search || status}
                  matching filters{/if}</span
              ><span>Latest {data.documents.length} loaded</span>
            </div>
            <div class="table-card payroll-table">
              {#if shown.length}<table class="exp-table">
                  <thead
                    ><tr
                      ><th>Employee / reference</th><th>Pay period</th><th
                        >Status</th
                      ><th class="num ta-right">Outstanding</th><th
                        ><span class="sr-only">Open document</span></th
                      ></tr
                    ></thead
                  ><tbody
                    >{#each shown as document (document.id)}<tr
                        class="exp-row"
                        onclick={(event) => {
                          if (
                            !(event.target as HTMLElement).closest("a,button")
                          )
                            void goto(
                              resolve("/(app)/payroll/[id]", {
                                id: String(document.id),
                              }),
                            );
                        }}
                        ><td class="td-primary"
                          ><a
                            class="row-link"
                            href={resolve("/(app)/payroll/[id]", {
                              id: String(document.id),
                            })}>{workerName(document)}</a
                          ><span class="cell-secondary"
                            >{document.reference ??
                              `Draft #${document.id}`}</span
                          ></td
                        ><td class="td-date"
                          >{formatDate(document.periodStart)}<span
                            class="cell-secondary"
                            >to {formatDate(document.periodEnd)}</span
                          ></td
                        ><td
                          ><StatusBadge
                            status={statusCode(document.state)}
                          /></td
                        ><td class="num td-amount"
                          >{document.accrualRecordId
                            ? `MYR ${money(document.outstandingMinor)}`
                            : "—"}<span class="payroll-mobile-only"
                            >Outstanding</span
                          ></td
                        ><td class="payroll-open-cell"
                          ><a
                            class="btn-ghost btn-sm"
                            href={resolve("/(app)/payroll/[id]", {
                              id: String(document.id),
                            })}
                            aria-label={`Open ${document.reference ?? `draft ${document.id}`}`}
                            ><ArrowRight size={16} /></a
                          ></td
                        ><td class="row-break" aria-hidden="true"></td></tr
                      >{/each}</tbody
                  >
                </table>{:else}<EmptyState
                  title={search || status
                    ? "No matching payroll"
                    : "Prepare your first payroll"}
                  sub={search || status
                    ? "Try another employee, reference or status."
                    : "Create a draft wage statement, review the amounts, then approve it when ready."}
                  >{#snippet icon()}<FileText
                      size={22}
                    />{/snippet}{#snippet action()}{#if search || status}<button
                        class="btn-outline btn-sm"
                        onclick={() => {
                          search = "";
                          status = "";
                          rememberFilters("", "");
                        }}>Clear filters</button
                      >{:else if data.permissions.draft}<a
                        class="btn-primary btn-sm"
                        href={resolve("/payroll/new")}
                        ><Plus size={14} />New payroll</a
                      >{/if}{/snippet}</EmptyState
                >{/if}
            </div>
            <div class="payroll-pagination">
              <span
                >Outstanding includes wages and agency contributions. Up to 200
                documents per page.</span
              >
              <nav aria-label="Payroll pages">
                {#if data.beforeId}<a
                    class="btn-outline btn-sm"
                    href={workspaceHref()}>Latest documents</a
                  >{/if}{#if data.documents.length === 200}<a
                    class="btn-outline btn-sm"
                    href={workspaceHref("documents", data.documents.at(-1)!.id)}
                    >Older documents <ArrowRight size={13} /></a
                  >{/if}
              </nav>
            </div>
          {/if}
        </div>
      </div>
    </div>
  {:else}
    <DetailPage
      rail={draftMode ? draftRail : payrollRail}
      backHref={resolve("/payroll")}
      backLabel="Payroll"
      {dirty}
      editing={data.mode === "create"}
      {saving}
      saveLabel="Save draft"
      saveDisabled={externalUpdate ||
        confirming ||
        !data.permissions.draft ||
        !draft.workerId ||
        !draft.gross.trim()}
      onsave={() => draftForm?.requestSubmit()}
      onrevert={resetDraft}
    >
      {#snippet hero()}<div class="detail-hero-eyebrow">
          <Wallet size={14} />{selected?.reference ??
            (selected
              ? `Draft #${selected.id}`
              : replacesId
                ? `Replacement for payroll #${replacesId}`
                : "New payroll")}
        </div>
        <h1 class="detail-hero-title">
          {selected ? workerName(selected) : "Prepare a wage statement"}
        </h1>
        <div class="detail-hero-figure">
          {#if selected?.snapshot}<span class="detail-hero-amount num"
              >MYR {money(selected.snapshot.netMinor)}</span
            ><span class="detail-hero-note">Net wages</span>{/if}<StatusBadge
            status={statusCode(selected?.state ?? "Draft")}
          />
        </div>
        <p class="page-sub payroll-subtitle">
          {draftMode
            ? "Check the payroll summary, save the draft, then confirm."
            : `${formatDate(selected!.periodStart)} – ${formatDate(selected!.periodEnd)}`}
        </p>{/snippet}
      {#snippet actions()}{#if selected?.snapshot}<a
            class="btn-outline btn-sm"
            href={resolve("/api/payroll/[id]/pdf", { id: String(selected.id) })}
            ><Download size={14} />Payslip PDF</a
          >{/if}{#if selected?.voided && data.permissions.draft}<button
            type="button"
            class="btn-primary btn-sm"
            onclick={() => edit(selected!, true)}>Prepare replacement</button
          >{/if}{/snippet}
      {#snippet main()}{@render errorBanner()}{#if draftMode}
          <form
            bind:this={draftForm}
            method="POST"
            action="?/save"
            use:enhance={() => {
              saving = true;
              return async ({ result, update }) => {
                if (result.type === "redirect") saved = true;
                await update();
                if (result.type === "redirect") {
                  initialDraft = copyDraft(data.editorDocument?.draft ?? draft);
                  draft = copyDraft(initialDraft);
                  expectedVersion = data.editorDocument?.version;
                  saved = false;
                }
                saving = false;
              };
            }}
            class="payroll-form"
          >
            {#if !data.workers.length}<div class="payroll-note">
                <FileText size={18} />
                <p>
                  No employees are available. Add an Individual contact with the
                  Employee role in Contacts before preparing a wage statement.
                </p>
              </div>{/if}
            <fieldset
              disabled={!data.permissions.draft || saving || confirming}
              class="payroll-fields"
            >
              <input
                type="hidden"
                name="payload"
                value={JSON.stringify({
                  documentId: editingId,
                  expectedVersion,
                  replacesId,
                  draft,
                })}
              />
              <div class="grid gap-4 md:grid-cols-2">
                <div class="field">
                  <label class="field-label" for="payroll-worker"
                    >Employee</label
                  >
                  <PayrollSelect
                    id="payroll-worker"
                    label="Employee"
                    placeholder="Choose employee"
                    value={draft.workerId ? String(draft.workerId) : ""}
                    disabled={!data.permissions.draft || saving || confirming}
                    options={data.workers.map((worker) => ({
                      value: String(worker.id),
                      label: worker.name,
                    }))}
                    onValueChange={(value) => {
                      draft.workerId = Number(value);
                      if (draft.statutory) draft.statutory = {};
                    }}
                  />
                </div>
                <label class="field"
                  >Base wages (MYR)<input
                    class="form-input"
                    bind:value={draft.gross}
                    inputmode="decimal"
                    required
                    placeholder="100.00"
                  /></label
                >
                <div class="field">
                  <span class="field-label" id="periodStart-label"
                    >Period start</span
                  ><DatePicker
                    labelledBy="periodStart-label"
                    bind:value={draft.periodStart}
                  />
                </div>
                <div class="field">
                  <span class="field-label" id="periodEnd-label"
                    >Period end</span
                  ><DatePicker
                    labelledBy="periodEnd-label"
                    bind:value={draft.periodEnd}
                  />
                </div>
                <div class="field">
                  <span class="field-label" id="accountingDate-label"
                    >Accounting date</span
                  ><DatePicker
                    labelledBy="accountingDate-label"
                    bind:value={draft.accountingDate}
                  />
                </div>
              </div>
              {#if draft.periodStart.slice(0, 7) !== draft.periodEnd.slice(0, 7)}<label
                  class="flex items-start gap-2 field"
                  ><input
                    class="payroll-check"
                    type="checkbox"
                    bind:checked={draft.cutoffReviewed}
                  />I reviewed reporting-month cut-off for this cross-month
                  period and arranged any necessary accrual split.</label
                >{/if}
              <label class="field"
                >Wage particulars<textarea
                  class="form-input"
                  bind:value={draft.particulars}
                  maxlength="2000"
                  rows="3"
                  placeholder="Required wage particulars and earning details"
                ></textarea></label
              >
              {#if statutoryAvailable || draft.statutory}
                <div class="statutory-inputs">
                  <div class="field">
                    <label for="payroll-mode" class="field-label"
                      >Statutory calculation</label
                    >
                    <PayrollSelect
                      id="payroll-mode"
                      label="Statutory calculation"
                      placeholder="Choose calculation mode"
                      value={draft.statutory ? "auto" : "manual"}
                      disabled={!data.permissions.draft || saving || confirming}
                      options={[
                        ...(autoAllowedForMonth || draft.statutory
                          ? [
                              {
                                value: "auto",
                                label: monthRules
                                  ? `Automatic · ${monthRules.name}`
                                  : "Automatic",
                              },
                            ]
                          : []),
                        { value: "manual", label: "Manual amounts" },
                      ]}
                      onValueChange={(value) =>
                        setStatutoryMode(value === "auto")}
                    />
                    {#if !autoAllowedForMonth}<p class="field-hint">
                        {#if rules}
                          Automatic rules are available for {rules.coverage}
                          with {rules.label} turned on in Payroll settings.
                        {:else}
                          The business country has no automatic statutory rules.
                          Use manual amounts.
                        {/if}
                      </p>{/if}
                  </div>
                  {#if draft.statutory && rules}
                    <p class="field-hint">
                      {rules.eligibility}
                      {rules.eligibilityHint}
                    </p>
                    {#if (rules.requiresOpening(enabledStatutory) && draft.periodEnd.slice(5, 7) !== "01") || draft.statutory.opening}
                      <label class="flex items-start gap-2 field">
                        <input
                          class="payroll-check"
                          type="checkbox"
                          checked={!!draft.statutory.opening}
                          onchange={(event) => {
                            if (draft.statutory)
                              draft.statutory.opening = event.currentTarget
                                .checked
                                ? Object.fromEntries(
                                    rules.openingFields.map(({ key }) => [
                                      key,
                                      "",
                                    ]),
                                  )
                                : undefined;
                          }}
                        />
                        <span
                          >Enter year-to-date opening balances for earlier
                          months</span
                        >
                      </label>
                      {#if draft.statutory.opening}
                        <div class="grid gap-3 sm:grid-cols-3">
                          {#each rules.openingFields as field (field.key)}
                            <label class="field"
                              >{field.label}<input
                                class="form-input"
                                inputmode="decimal"
                                maxlength="30"
                                value={draft.statutory.opening[field.key] ?? ""}
                                oninput={(event) => {
                                  if (draft.statutory?.opening)
                                    draft.statutory.opening[field.key] =
                                      event.currentTarget.value;
                                }}
                              /></label
                            >
                          {/each}
                        </div>
                        <p class="field-hint">
                          Use this employer’s confirmed totals before this pay
                          month. Enter zero if none.
                        </p>
                      {:else}
                        <p class="field-hint">
                          Akaun carries forward the previous automatic payroll
                          when wages were paid in that month.
                        </p>
                      {/if}
                    {/if}
                  {/if}
                </div>
              {/if}
              {#if !draft.statutory || draft.items.length}
                <div class="pay-items">
                  <div class="pay-items-heading">
                    <h2>Pay items</h2>
                    {#if addableItems.length && draft.items.length < MAX_PAY_ITEMS}
                      <PayrollSelect
                        label="Add pay item"
                        placeholder="Add pay item…"
                        triggerClass="add-item"
                        resetAfterPick
                        disabled={!data.permissions.draft ||
                          saving ||
                          confirming}
                        options={addableItems.map((item) => ({
                          value: item.id,
                          label: item.name + " · " + PAY_ITEM_LABELS[item.type],
                        }))}
                        onValueChange={(itemId) => {
                          if (itemId) draft.items.push(blankItem(itemId));
                        }}
                      />
                    {/if}
                  </div>
                  {#each draft.items as line, index (line.itemId)}
                    {@const item = itemById.get(line.itemId)}
                    {@const amount = parseMinor(line.amount)}
                    <div class="pay-item-row">
                      <div>
                        <strong>{item?.name ?? "Unavailable item"}</strong>
                        <p class="field-hint">
                          {item
                            ? PAY_ITEM_LABELS[item.type]
                            : "Remove this item before approval."}{#if item && !item.active}
                            · Archived{/if}
                        </p>
                      </div>
                      <div class="pay-item-value">
                        {#if line.assessment === "amount"}<input
                            class="form-input"
                            bind:value={line.amount}
                            inputmode="decimal"
                            maxlength="30"
                            placeholder="0.00"
                            aria-label={`Amount for ${item?.name ?? "pay item"} ${item ? PAY_ITEM_LABELS[item.type] : ""}`}
                          />
                        {:else}<span class="field-hint">Does not apply</span
                          >{/if}
                      </div>
                      <div class="pay-item-actions">
                        {#if item?.active && item.requiredReview}<button
                            type="button"
                            class="btn-outline btn-sm"
                            onclick={() => {
                              line.assessment =
                                line.assessment === "amount"
                                  ? "not_applicable"
                                  : "amount";
                              line.amount = "";
                              line.reason = "";
                            }}
                            >{line.assessment === "amount"
                              ? "Does not apply"
                              : "Enter amount"}</button
                          >
                        {:else}<button
                            type="button"
                            class="btn-ghost btn-sm"
                            onclick={() => draft.items.splice(index, 1)}
                            aria-label={`Remove ${item?.name ?? "pay item"}`}
                            >Remove</button
                          >{/if}
                      </div>
                      {#if line.assessment === "not_applicable" || (amount.ok && amount.minor === 0)}
                        <label class="field pay-item-reason"
                          >Reason<input
                            class="form-input"
                            bind:value={line.reason}
                            maxlength="500"
                            placeholder="Explain why there is no amount"
                          /></label
                        >
                      {/if}
                    </div>
                  {:else}<p class="field-hint">
                      {data.items.some((item) => item.active)
                        ? "Add any earnings, deductions or employer contributions for this period."
                        : "No pay items are configured. Base wages can be prepared on their own."}
                    </p>{/each}
                  {#if !data.items.some((item) => item.active) && data.permissions.settings}<a
                      class="payroll-link"
                      href={resolve("/(app)/settings/payroll")}
                      >Configure pay items <ArrowRight size={13} /></a
                    >{/if}
                </div>
              {/if}
            </fieldset>
          </form>{/if}

        {#if selected?.snapshot}
          {#if selected}
            <section class="detail-card">
              <div class="detail-card-head">
                <h2 class="detail-card-title">Issued wage statement</h2>
              </div>
              {#if selected.snapshot}
                <p class="mt-2">
                  {selected.snapshot.worker.name} · gross MYR {money(
                    selected.snapshot.grossMinor,
                  )} · net MYR {money(selected.snapshot.netMinor)}
                </p>
                {#if selected.snapshot.draft.particulars}<p
                    class="whitespace-pre-wrap text-sm"
                  >
                    {selected.snapshot.draft.particulars}
                  </p>{/if}
              {/if}
              {#if selected.snapshot}
                <dl class="payroll-facts">
                  <div>
                    <dt>Pay period</dt>
                    <dd>
                      {formatDate(selected.periodStart)} – {formatDate(
                        selected.periodEnd,
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt>Accounting date</dt>
                    <dd>
                      {formatDate(selected.snapshot.draft.accountingDate)}
                    </dd>
                  </div>
                  <div>
                    <dt>Employer</dt>
                    <dd>{selected.snapshot.employer.name}</dd>
                  </div>
                </dl>
                {#if selected.snapshot.components.some((item) => item.amountMinor > 0)}
                  <div class="table-card">
                    <table class="rep-table">
                      <thead
                        ><tr
                          ><th>Pay item</th><th>Type</th><th class="num"
                            >Amount (MYR)</th
                          ></tr
                        ></thead
                      >
                      <tbody
                        >{#each selected.snapshot.components.filter((item) => item.amountMinor > 0) as item (item.itemId)}
                          <tr
                            ><td>{item.name}</td><td
                              >{PAY_ITEM_LABELS[item.type]}</td
                            ><td class="num">{money(item.amountMinor)}</td></tr
                          >
                        {/each}</tbody
                      >
                    </table>
                  </div>
                {/if}
              {/if}
              <h3 class="section-heading">Outstanding obligations</h3>
              {#each selected.obligations as obligation (obligation.id)}<p
                  class="mt-2"
                >
                  {obligationLabel(selected, obligation.kind)}: MYR {money(
                    obligation.outstandingMinor,
                  )} outstanding of {money(obligation.amountMinor)}
                </p>{/each}
              <h3 class="mt-4 font-medium">Payment history</h3>
              {#each selected.payments as payment (payment.settlementId)}<p
                  class="text-sm"
                >
                  {payment.date} · MYR {money(payment.amountMinor)} · {payment.reversedAt
                    ? "Recording reversed"
                    : "Recorded"}{#if payment.reference}
                    · {payment.reference}{/if}
                </p>{:else}<p class="text-muted-foreground text-sm">
                  No payments recorded.
                </p>{/each}
              {#if data.permissions.correct && selected.accrualRecordId && !selected.voided}
                <details class="mt-4 payroll-disclosure">
                  <summary class="cursor-pointer payroll-summary"
                    >Correct an unpaid payroll</summary
                  >
                  <form
                    method="POST"
                    action="?/void"
                    use:enhance
                    class="mt-3 space-y-2"
                  >
                    <input
                      type="hidden"
                      name="documentId"
                      value={selected.id}
                    /><input
                      type="hidden"
                      name="expectedVersion"
                      value={selected.version}
                    /><label class="field"
                      >Correction reason<input
                        class="form-input"
                        name="reason"
                        minlength="10"
                        maxlength="1000"
                        required
                      /></label
                    ><button
                      class="btn-outline btn-sm payroll-danger"
                      type="submit">Void unpaid payroll</button
                    >
                  </form>
                </details>
              {/if}
              {#if data.permissions.correct}
                {#each [...new Set(selected.payments
                      .filter((p) => !p.reversedAt)
                      .map((p) => p.recordId))] as recordId (recordId)}
                  <details class="mt-4 payroll-disclosure">
                    <summary class="cursor-pointer payroll-summary"
                      >Correct erroneous payment recording #{recordId}</summary
                    >
                    <p class="my-2 text-sm">
                      Use this only if the transfer entry was recorded in error.
                      Actual transfers, refunds and closed history require the
                      accountant correction workflow.
                    </p>
                    <form
                      method="POST"
                      action="?/reverse"
                      use:enhance
                      class="space-y-2"
                    >
                      <input
                        type="hidden"
                        name="recordId"
                        value={recordId}
                      /><input
                        type="hidden"
                        name="documentId"
                        value={selected.id}
                      /><label class="field"
                        >Recording error reason<input
                          class="form-input"
                          name="reason"
                          minlength="10"
                          maxlength="1000"
                          required
                        /></label
                      ><button
                        class="btn-outline btn-sm payroll-danger"
                        type="submit">Reverse erroneous recording</button
                      >
                    </form>
                  </details>
                {/each}
              {/if}
            </section>
          {/if}
        {/if}{/snippet}
    </DetailPage>
  {/if}
</div>

<ConfirmDialog
  bind:open={refreshOpen}
  title="Load the latest payroll?"
  description="This replaces your unsaved fields with the saved document."
  confirmLabel="Load latest"
  danger
  onConfirm={() => {
    if (selected) {
      initialDraft = copyDraft(selected.draft);
      draft = copyDraft(initialDraft);
      expectedVersion = selected.version;
      if (selected.snapshot) draftMode = false;
    }
  }}
/>

<style>
  .payroll-workspace {
    display: flex;
    flex: 1;
    min-width: 0;
    min-height: 0;
  }
  .payroll-inner {
    display: flex;
    flex-direction: column;
    gap: 20px;
  }
  .payroll-tabs {
    max-width: 100%;
    align-self: flex-start;
    flex-wrap: wrap;
  }
  .payroll-tabs a {
    text-decoration: none;
  }
  .payroll-stats {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 14px;
  }
  .workspace-intro h2 {
    margin: 0 0 4px;
    font-size: 18px;
    font-weight: 600;
    letter-spacing: -0.02em;
  }
  .workspace-intro p,
  .payroll-note p {
    margin: 0;
    color: var(--muted-foreground);
    font-size: 13px;
  }
  .payroll-note {
    display: flex;
    align-items: flex-start;
    gap: 12px;
    padding: 15px 17px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--card);
    font-size: 13px;
  }
  .payroll-note :global(svg) {
    flex-shrink: 0;
    color: var(--primary);
    margin-top: 1px;
  }
  .payroll-note strong {
    display: block;
    margin-bottom: 3px;
    font-weight: 500;
  }
  .payroll-note.compact {
    padding: 0;
    border: 0;
  }
  .payroll-link {
    color: var(--primary);
    display: inline-flex;
    align-items: center;
    gap: 5px;
    text-decoration: none;
    font-size: 13px;
    font-weight: 500;
  }
  .payroll-link:hover {
    text-decoration: underline;
  }
  .payroll-toolbar {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .payroll-search {
    position: relative;
    width: min(360px, 100%);
  }
  .payroll-search :global(svg) {
    position: absolute;
    left: 11px;
    top: 10px;
    color: var(--muted-foreground);
  }
  .payroll-search input {
    padding-left: 35px;
  }
  .payroll-workspace :global(.status-filter) {
    width: 180px;
  }
  .payroll-table {
    flex: none;
    overflow-x: auto;
  }
  .payroll-table table {
    min-width: 690px;
  }
  .payroll-mobile-only {
    display: none;
  }
  .payroll-workspace :global(th.num),
  .payroll-workspace :global(td.num) {
    text-align: right;
    white-space: nowrap;
  }
  .payroll-workspace :global(.rep-table) {
    min-width: 520px;
  }
  .row-link {
    font-weight: 500;
    color: var(--foreground);
    text-decoration: none;
    display: block;
  }
  .row-link:hover {
    color: var(--primary);
    text-decoration: underline;
  }
  .cell-secondary {
    display: block;
    font-size: 12px;
    color: var(--muted-foreground);
    margin-top: 4px;
  }
  .payroll-pagination {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    font-size: 12px;
    color: var(--muted-foreground);
  }
  .payroll-pagination nav {
    display: flex;
    gap: 8px;
  }
  .payroll-alert {
    padding: 12px 16px;
    border: 1px solid var(--red);
    border-radius: var(--radius);
    background: var(--red-soft);
    color: var(--red);
    font-size: 13px;
  }
  .payroll-form {
    display: flex;
    flex-direction: column;
    gap: 20px;
  }
  .payroll-fields {
    display: flex;
    flex-direction: column;
    gap: 20px;
    border: 0;
    padding: 0;
    margin: 0;
    min-width: 0;
  }
  .payroll-fields:disabled {
    opacity: 0.65;
  }
  .field {
    margin-bottom: 0;
  }
  label.field.flex {
    display: flex;
    align-items: flex-start;
    gap: 9px;
    font-weight: 400;
  }
  label.field {
    display: block;
    font-size: 12.5px;
    font-weight: 500;
    margin-bottom: 0;
  }
  label.field > input:not([type="checkbox"]),
  label.field > textarea {
    margin-top: 6px;
  }
  .form-input {
    font-weight: 400;
  }
  textarea.form-input {
    height: auto;
    min-height: 90px;
    padding: 10px 12px;
    resize: vertical;
  }
  .payroll-check {
    width: 16px;
    height: 16px;
    flex-shrink: 0;
    accent-color: var(--primary);
    margin-top: 2px;
  }
  .section-heading {
    font-size: 15px;
    font-weight: 600;
    margin: 22px 0 10px;
  }
  .editing-payroll :global(.detail-grid) {
    max-width: 1268px;
  }
  .statutory-inputs {
    display: grid;
    gap: 10px;
  }
  .pay-items-heading {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding-bottom: 10px;
  }
  .pay-items-heading h2 {
    font-weight: 600;
  }
  .payroll-workspace :global(.add-item) {
    width: auto;
    max-width: 65%;
  }
  .pay-item-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(100px, 145px) auto;
    gap: 10px 14px;
    align-items: center;
    border-top: 1px solid var(--border);
    padding: 12px 0;
  }
  .pay-item-row strong {
    font-weight: 500;
    overflow-wrap: anywhere;
  }
  .pay-item-reason {
    grid-column: 1/-1;
  }
  .payroll-summary {
    display: grid;
    gap: 10px;
  }
  .payroll-summary .detail-card-head {
    margin-bottom: 0;
  }
  .payroll-totals {
    display: grid;
    gap: 9px;
    margin: 0;
  }
  .payroll-totals > div {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 12px;
    font-size: 13px;
  }
  .payroll-totals dt {
    color: var(--muted-foreground);
  }
  .payroll-totals dd {
    margin: 0;
    text-align: right;
    font-weight: 500;
    font-variant-numeric: tabular-nums;
  }
  .payroll-net {
    border-top: 1px solid var(--border);
    border-bottom: 1px solid var(--border);
    padding: 9px 0;
  }
  .payroll-net dt,
  .payroll-net dd {
    color: var(--foreground);
    font-weight: 600;
  }
  .payroll-calculated-items {
    width: 100%;
    border-collapse: collapse;
    font-size: 12px;
  }
  .payroll-calculated-items caption {
    text-align: left;
    font-weight: 600;
    padding: 12px 0 6px;
  }
  .payroll-calculated-items th,
  .payroll-calculated-items td {
    padding: 5px 0;
    border-bottom: 1px solid var(--border);
    text-align: left;
  }
  .payroll-calculated-items th:last-child,
  .payroll-calculated-items td:last-child {
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
  .payroll-mappings {
    font-size: 12px;
  }
  .payroll-mappings summary {
    cursor: pointer;
  }
  .payroll-mappings dl {
    margin: 8px 0 0;
  }
  .payroll-mappings dd {
    margin: 0 0 6px;
    color: var(--muted-foreground);
  }
  .payroll-confirm {
    display: grid;
    gap: 8px;
    justify-items: start;
    border-top: 1px solid var(--border);
    padding-top: 12px;
  }
  .payroll-disclosure {
    margin-top: 18px;
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 14px;
  }
  .payroll-summary {
    cursor: pointer;
    font-size: 13px;
    font-weight: 500;
  }
  .payroll-disclosure form {
    margin-top: 14px;
  }
  .payroll-disclosure summary:focus-visible {
    outline: 2px solid var(--ring);
    outline-offset: 4px;
  }
  .payroll-danger {
    color: var(--red);
    border-color: var(--red);
  }
  .payroll-danger:hover {
    background: var(--red-soft);
  }
  .payroll-facts {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 16px;
    margin: 20px 0;
  }
  .payroll-facts dt {
    font-size: 12px;
    color: var(--muted-foreground);
  }
  .payroll-facts dd {
    margin: 4px 0 0;
    font-size: 13px;
  }
  .payment-card {
    max-width: 960px;
  }
  .payroll-subtitle {
    white-space: normal;
  }
  .detail-card form > .btn-primary,
  .detail-card > .btn-primary,
  .detail-card > .payroll-link {
    margin-top: 16px;
  }
  .detail-card .table-card {
    overflow-x: auto;
  }
  @media (max-width: 1000px) {
    .payroll-stats {
      grid-template-columns: 1fr 1fr;
    }
  }
  @media (max-width: 767px) {
    .payroll-table table {
      min-width: 0;
    }
    .payroll-mobile-only {
      display: block;
      font-size: 11px;
      color: var(--muted-foreground);
      font-family: inherit;
      font-weight: 400;
    }
    .payroll-open-cell {
      display: none;
    }
    .row-link {
      overflow-wrap: anywhere;
    }
  }
  @media (max-width: 640px) {
    .pay-item-row {
      grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    }
    .pay-item-row > div:first-child {
      grid-column: 1/-1;
    }
    .pay-item-actions {
      justify-self: end;
    }

    .payroll-inner {
      gap: 16px;
    }
    .payroll-toolbar {
      align-items: stretch;
      flex-direction: column;
    }
    .payroll-search,
    .payroll-workspace :global(.status-filter) {
      width: 100%;
    }
    .payroll-tabs {
      width: 100%;
    }
    .payroll-tabs a {
      flex: 1 0 auto;
    }
    .payroll-pagination {
      align-items: flex-start;
      flex-direction: column;
    }
    .payroll-facts {
      grid-template-columns: 1fr;
    }
    .payroll-workspace :global(.topbar) {
      align-items: center;
    }
    .payroll-workspace :global(.page-sub) {
      white-space: normal;
    }
  }
</style>
