<script lang="ts">
  import { onMount } from "svelte";
  import { resolve } from "$app/paths";
  import { enhance } from "$app/forms";
  import { invalidateAll } from "$app/navigation";
  import {
    PAYROLL_KINDS,
    PAYROLL_SCHEMES,
    PAYROLL_LABELS,
    emptyPayrollSchemes,
    type PayrollDraft,
  } from "$lib/payroll.js";
  import { AccountType, AccountSubType } from "$lib/enums.js";
  import { localToday } from "$lib/local-date.js";
  import type { PageData, ActionData } from "./$types.js";

  let { data, form }: { data: PageData; form: ActionData } = $props();
  const money = (minor: number) => (minor / 100).toFixed(2);
  const today = localToday();
  function blank(): PayrollDraft {
    return {
      workerId: 0,
      periodStart: today,
      periodEnd: today,
      accountingDate: today,
      cutoffReviewed: false,
      gross: "",
      particulars: "",
      schemes: emptyPayrollSchemes(),
    };
  }
  let draft = $state<PayrollDraft>(blank());
  let editingId = $state<number | undefined>();
  let expectedVersion = $state<string | undefined>();
  let replacesId = $state<number | undefined>();
  let operationKey = $state("");
  let paymentDate = $state(today);
  let bankAccountId = $state(0);
  let payeeContactId = $state(0);
  let paymentReference = $state("");
  let paymentAmounts = $state<Record<number, string>>({});
  let confirmDuplicate = $state(false);
  const expenses = $derived(
    data.accounts.filter((a) => a.type === AccountType.Expense),
  );
  const liabilities = $derived(
    data.accounts.filter(
      (a) =>
        a.type === AccountType.Liability &&
        [
          AccountSubType.AccruedLiabilities,
          AccountSubType.OtherCurrentLiability,
          AccountSubType.TaxPayable,
        ].includes(a.subType as 10),
    ),
  );
  const banks = $derived(
    data.accounts.filter(
      (a) => a.type === AccountType.Asset && a.subType === AccountSubType.Bank,
    ),
  );
  const selected = $derived(data.selectedDocument);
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
        })),
    ),
  );
  const payees = $derived([
    ...new Map(
      obligations.map((o) => {
        const document = paymentDocuments.find((d) =>
          d.obligations.some((v) => v.id === o.id),
        )!;
        const name =
          o.kind === "salary"
            ? o.worker
            : document.snapshot!.mappings.find((m) => m.kind === o.kind)!
                .payeeName!;
        return [o.payeeContactId, { id: o.payeeContactId, name }];
      }),
    ).values(),
  ]);
  const review = $derived(form && "preview" in form ? form.preview : null);
  const errorMessage = $derived(form && "error" in form ? form.error : null);
  function edit(document: PageData["documents"][number], replace = false) {
    draft = structuredClone(document.draft);
    editingId = replace ? undefined : document.id;
    expectedVersion = replace ? undefined : document.version;
    replacesId = replace ? document.id : undefined;
  }
  onMount(() => {
    operationKey = crypto.randomUUID();
    const source = new EventSource("/api/payroll/stream");
    source.onmessage = () => {
      void invalidateAll();
    };
    return () => source.close();
  });
</script>

<svelte:head><title>Payroll - Akaun</title></svelte:head>

<div class="mx-auto max-w-6xl space-y-6 p-4 md:p-6">
  <header>
    <h1 class="text-2xl font-semibold">Payroll</h1>
    <p class="text-muted-foreground mt-1 text-sm">
      Prepare wage statements, approve payroll and record transfers that have
      already happened.
    </p>
  </header>
  {#if errorMessage}<p
      role="alert"
      class="rounded-md border border-red-300 bg-red-50 p-3 text-red-900"
    >
      {errorMessage}
    </p>{/if}

  {#if data.permissions.settings}
    <details class="rounded-lg border p-4">
      <summary class="cursor-pointer font-medium"
        >Payroll account mappings</summary
      >
      <p class="text-muted-foreground my-3 text-sm">
        Choose existing accounts. Payroll liabilities must be separate
        current-liability accounts without previous entries. Add any missing
        accounts in Accounts first.
      </p>
      {#each PAYROLL_KINDS as kind (kind)}
        {@const mapping = data.mappings.find((m) => m.kind === kind)}
        <form
          method="POST"
          action="?/mapping"
          use:enhance
          class="mb-4 grid gap-3 border-b pb-4 md:grid-cols-4"
        >
          <input type="hidden" name="kind" value={kind} />
          <label class="text-sm"
            >{PAYROLL_LABELS[kind]} expense
            <select
              name="expenseAccountId"
              value={mapping?.expenseAccountId ?? ""}
              required={kind === "salary"}
            >
              <option value=""
                >{kind === "salary"
                  ? "Choose wages expense"
                  : "No employer expense"}</option
              >
              {#each expenses as a (a.id)}<option value={a.id}>{a.name}</option
                >{/each}
            </select>
          </label>
          <label class="text-sm"
            >Liability
            <select
              name="liabilityAccountId"
              value={mapping?.liabilityAccountId ?? ""}
              required
            >
              <option value="">Choose payroll liability</option>
              {#each liabilities as a (a.id)}<option value={a.id}
                  >{a.name}</option
                >{/each}
            </select>
          </label>
          {#if kind !== "salary"}
            <label class="text-sm"
              >Agency payee
              <select
                name="payeeContactId"
                value={mapping?.payeeContactId ?? ""}
                required
              >
                <option value="">Choose contact</option>
                {#each data.payees as payee (payee.id)}<option value={payee.id}
                    >{payee.name}</option
                  >{/each}
              </select>
            </label>
          {:else}<p class="self-center text-sm">
              The worker receives salary.
            </p>{/if}
          <button class="self-end" type="submit"
            >Save {PAYROLL_LABELS[kind]} mapping</button
          >
        </form>
      {/each}
    </details>
  {/if}

  {#if data.permissions.draft}
    <details class="rounded-lg border p-4" open={!!editingId || !!replacesId}>
      <summary class="cursor-pointer font-medium"
        >{editingId
          ? "Edit draft"
          : replacesId
            ? "Prepare replacement"
            : "Prepare payroll"}</summary
      >
      <form method="POST" action="?/save" use:enhance class="mt-4 space-y-4">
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
          <label
            >Employee
            <select bind:value={draft.workerId} required
              ><option value={0}>Choose employee</option
              >{#each data.workers as worker (worker.id)}<option
                  value={worker.id}>{worker.name}</option
                >{/each}</select
            >
          </label>
          <label
            >Gross fixed wages (MYR)<input
              bind:value={draft.gross}
              inputmode="decimal"
              required
              placeholder="100.00"
            /></label
          >
          <label
            >Period start<input
              type="date"
              bind:value={draft.periodStart}
              required
            /></label
          >
          <label
            >Period end<input
              type="date"
              bind:value={draft.periodEnd}
              required
            /></label
          >
          <label
            >Accounting date<input
              type="date"
              bind:value={draft.accountingDate}
              required
            /></label
          >
        </div>
        {#if draft.periodStart.slice(0, 7) !== draft.periodEnd.slice(0, 7)}<label
            class="flex items-start gap-2"
            ><input type="checkbox" bind:checked={draft.cutoffReviewed} />I
            reviewed reporting-month cut-off for this cross-month period and
            arranged any necessary accrual split.</label
          >{/if}
        <label
          >Wage particulars<textarea
            bind:value={draft.particulars}
            maxlength="2000"
            rows="3"
            placeholder="Required wage particulars and earning details"
          ></textarea></label
        >
        <p class="text-muted-foreground text-sm">
          {PAYROLL_SCHEMES.map(
            (kind) =>
              `${PAYROLL_LABELS[kind]}: ${draft.schemes[kind].applicability.replaceAll("_", " ")} · employee ${draft.schemes[kind].employee} / employer ${draft.schemes[kind].employer}`,
          ).join("; ")}
        </p>
        <details class="rounded-md border p-3">
          <summary class="cursor-pointer font-medium"
            >Deductions, employer contributions and applicability</summary
          >
          <p class="text-muted-foreground my-3 text-sm">
            Review every scheme. Enter reviewed amounts manually; payroll does
            not calculate statutory contributions. Non-applicability and
            applicable zero amounts need a reason.
          </p>
          {#each PAYROLL_SCHEMES as kind (kind)}
            <fieldset class="mb-4 grid gap-3 border-b pb-4 md:grid-cols-3">
              <legend class="mb-2 font-medium">{PAYROLL_LABELS[kind]}</legend>
              <label
                >Applicability<select
                  bind:value={draft.schemes[kind].applicability}
                  ><option value="review_required">Review required</option
                  ><option value="applicable">Applicable</option><option
                    value="not_applicable">Not applicable</option
                  ></select
                ></label
              >
              <label
                >Employee deduction (MYR)<input
                  bind:value={draft.schemes[kind].employee}
                  inputmode="decimal"
                  required
                /></label
              >
              {#if kind !== "pcb"}<label
                  >Employer contribution (MYR)<input
                    bind:value={draft.schemes[kind].employer}
                    inputmode="decimal"
                    required
                  /></label
                >{/if}
              <label class="md:col-span-3"
                >Assessment reason<input
                  bind:value={draft.schemes[kind].reason}
                  maxlength="500"
                /></label
              >
            </fieldset>
          {/each}
        </details>
        <p class="text-muted-foreground text-sm">
          Saving a draft creates no accounting entry. Approval is a separate
          reviewed step.
        </p>
        <div class="flex gap-3">
          <button type="submit">Save draft</button><button
            type="button"
            onclick={() => {
              draft = blank();
              editingId = undefined;
              expectedVersion = undefined;
              replacesId = undefined;
            }}>New draft</button
          >
        </div>
      </form>
    </details>
  {/if}

  {#if review && form && "documentId" in form}
    <section class="rounded-lg border p-4" aria-label="Approval review">
      <h2 class="font-semibold">Review payroll approval</h2>
      <p class="mt-2">
        {review.snapshot.worker.name} · {review.snapshot.draft.periodStart} to {review
          .snapshot.draft.periodEnd}
      </p>
      <p>Accounting date: {review.snapshot.draft.accountingDate}</p>
      <dl class="my-3 grid grid-cols-3 gap-3">
        <div>
          <dt>Gross wages</dt>
          <dd>MYR {money(review.snapshot.grossMinor)}</dd>
        </div>
        <div>
          <dt>Net wages</dt>
          <dd>MYR {money(review.snapshot.netMinor)}</dd>
        </div>
        <div>
          <dt>Employer cost</dt>
          <dd>MYR {money(review.snapshot.employerCostMinor)}</dd>
        </div>
      </dl>
      {#each review.snapshot.components as component (component.kind)}<p
          class="text-sm"
        >
          {PAYROLL_LABELS[component.kind]}: employee {money(
            component.employeeMinor,
          )} · employer {money(component.employerMinor)}
        </p>{/each}
      <p class="mt-3 text-sm">
        Employer: {review.snapshot.employer.name} · {review.snapshot.employer
          .registrationNo}
      </p>
      <p class="whitespace-pre-wrap text-sm">
        {review.snapshot.draft.particulars}
      </p>
      {#each PAYROLL_SCHEMES as kind (kind)}<p class="text-sm">
          {PAYROLL_LABELS[kind]} assessment: {review.snapshot.draft.schemes[
            kind
          ].applicability.replaceAll("_", " ")} · {review.snapshot.draft
            .schemes[kind].reason}
        </p>{/each}
      {#each review.snapshot.mappings as mapping (mapping.kind)}
        <p class="mt-1 text-sm">
          {PAYROLL_LABELS[mapping.kind]} liability: {mapping.accountName} · Payee:
          {mapping.payeeName ?? review.snapshot.worker.name}
        </p>
      {/each}
      <form method="POST" action="?/approve" use:enhance class="mt-4 space-y-3">
        <input type="hidden" name="documentId" value={form.documentId} /><input
          type="hidden"
          name="expectedVersion"
          value={review.version}
        /><input type="hidden" name="fingerprint" value={review.fingerprint} />
        <label class="flex items-start gap-2"
          ><input type="checkbox" name="reviewed" required class="mt-1" />I
          reviewed the wage particulars, jurisdiction, applicability, deductions
          and manually entered amounts. Approval records the payroll liability.</label
        >
        <button type="submit">Approve payroll</button>
      </form>
    </section>
  {/if}

  <section class="rounded-lg border p-4">
    <h2 class="mb-3 font-semibold">Payroll documents</h2>
    <div class="overflow-x-auto">
      <table class="w-full text-left text-sm">
        <thead
          ><tr
            ><th>Worker / reference</th><th>Pay period</th><th>State</th><th
              >Outstanding</th
            ><th>Actions</th></tr
          ></thead
        ><tbody>
          {#each data.documents as document (document.id)}
            <tr class="border-t">
              <td class="py-3"
                >{document.snapshot?.worker.name ??
                  data.workers.find((w) => w.id === document.workerId)?.name ??
                  "Employee"}<br /><span class="text-muted-foreground"
                  >{document.reference ?? `Draft #${document.id}`}</span
                ></td
              >
              <td>{document.periodStart}<br />{document.periodEnd}</td><td
                >{document.state}</td
              ><td>MYR {money(document.outstandingMinor)}</td>
              <td
                ><div class="flex flex-wrap gap-2">
                  <a
                    class="underline"
                    href={resolve(`/payroll?document=${document.id}`)}>View</a
                  >
                  {#if !document.accrualRecordId && data.permissions.draft}<button
                      type="button"
                      onclick={() => edit(document)}>Edit</button
                    >{/if}
                  {#if !document.accrualRecordId && data.permissions.approve}<form
                      method="POST"
                      action="?/preview"
                      use:enhance
                    >
                      <input
                        type="hidden"
                        name="documentId"
                        value={document.id}
                      /><button type="submit">Review approval</button>
                    </form>{/if}
                  {#if document.snapshot}<a
                      class="underline"
                      href={resolve("/api/payroll/[id]/pdf", {
                        id: String(document.id),
                      })}>Payslip PDF</a
                    >{/if}
                  {#if document.voided && data.permissions.draft}<button
                      type="button"
                      onclick={() => edit(document, true)}
                      >Prepare replacement</button
                    >{/if}
                </div></td
              >
            </tr>
          {:else}<tr
              ><td colspan="5" class="py-6 text-muted-foreground"
                >No payroll documents yet.</td
              ></tr
            >{/each}
        </tbody>
      </table>
    </div>
    <p class="text-muted-foreground mt-3 text-xs">
      Up to 200 documents per page. Outstanding includes wages and agency
      obligations.
    </p>
    <nav aria-label="Payroll pages" class="mt-3 flex gap-4 text-sm">
      <a href={resolve("/payroll")} class="underline">Latest documents</a
      >{#if data.documents.length === 200}<a
          href={resolve(`/payroll?before=${data.documents.at(-1)!.id}`)}
          class="underline">Older documents</a
        >{/if}
    </nav>
  </section>

  {#if data.reconciliation.length}
    <details class="rounded-lg border p-4">
      <summary class="cursor-pointer font-medium"
        >Payroll liability reconciliation</summary
      >
      {#each data.reconciliation as row (row.accountId)}<p class="mt-2 text-sm">
          {row.name}: ledger MYR {money(row.glMinor)} · payroll outstanding MYR {money(
            row.outstandingMinor,
          )}{#if row.differenceMinor || row.unownedMovements}<strong
              class="text-red-700"
            >
              · Review required: difference {money(row.differenceMinor)}, {row.unownedMovements}
              unowned movements</strong
            >{/if}
        </p>{/each}
    </details>
  {/if}

  {#if selected}
    <section class="rounded-lg border p-4">
      <h2 class="font-semibold">
        {selected.reference ?? `Draft #${selected.id}`} · {selected.state}
      </h2>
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
      {#each selected.obligations as obligation (obligation.id)}<p class="mt-2">
          {PAYROLL_LABELS[obligation.kind]}: MYR {money(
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
        <details class="mt-4">
          <summary class="cursor-pointer">Correct an unpaid payroll</summary>
          <form
            method="POST"
            action="?/void"
            use:enhance
            class="mt-3 space-y-2"
          >
            <input type="hidden" name="documentId" value={selected.id} /><input
              type="hidden"
              name="expectedVersion"
              value={selected.version}
            /><label
              >Correction reason<input
                name="reason"
                minlength="10"
                maxlength="1000"
                required
              /></label
            ><button type="submit">Void unpaid payroll</button>
          </form>
        </details>
      {/if}
      {#if data.permissions.correct}
        {#each [...new Set(selected.payments
              .filter((p) => !p.reversedAt)
              .map((p) => p.recordId))] as recordId (recordId)}
          <details class="mt-4">
            <summary class="cursor-pointer"
              >Correct erroneous payment recording #{recordId}</summary
            >
            <p class="my-2 text-sm">
              Use this only if the transfer entry was recorded in error. Actual
              transfers, refunds and closed history require the accountant
              correction workflow.
            </p>
            <form
              method="POST"
              action="?/reverse"
              use:enhance
              class="space-y-2"
            >
              <input type="hidden" name="recordId" value={recordId} /><label
                >Recording error reason<input
                  name="reason"
                  minlength="10"
                  maxlength="1000"
                  required
                /></label
              ><button type="submit">Reverse erroneous recording</button>
            </form>
          </details>
        {/each}
      {/if}
      <details class="mt-4">
        <summary class="cursor-pointer">Document activity</summary
        >{#each selected.history as h (h.id)}<p class="mt-1 text-sm">
            {h.createdAt} · {h.action}{h.reason ? ` · ${h.reason}` : ""}
          </p>{/each}
      </details>
    </section>
  {/if}

  {#if data.permissions.pay && obligations.length}
    <section class="rounded-lg border p-4">
      <h2 class="font-semibold">Record an actual payment</h2>
      <p class="text-muted-foreground my-2 text-sm">
        This records a completed transfer. After saving, match its existing bank
        movement in Reconciliation.
      </p>
      <form
        method="POST"
        action="?/pay"
        use:enhance={() =>
          async ({ result, update }) => {
            await update();
            if (result.type === "redirect" || result.type === "success") {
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
          <label
            >Payee<select bind:value={payeeContactId} required
              ><option value={0}>Choose payee</option
              >{#each payees as payee (payee.id)}<option value={payee.id}
                  >{payee.name}</option
                >{/each}</select
            ></label
          ><label
            >Bank account<select bind:value={bankAccountId} required
              ><option value={0}>Choose bank</option
              >{#each banks as bank (bank.id)}<option value={bank.id}
                  >{bank.name}</option
                >{/each}</select
            ></label
          ><label
            >Actual transfer date<input
              type="date"
              bind:value={paymentDate}
              required
            /></label
          ><label
            >Transfer reference<input
              bind:value={paymentReference}
              maxlength="100"
              required
            /></label
          >
        </div>
        {#each obligations.filter((o) => o.payeeContactId === payeeContactId) as obligation (obligation.id)}<label
            >{obligation.reference} · {PAYROLL_LABELS[obligation.kind]} · MYR {money(
              obligation.outstandingMinor,
            )} outstanding<input
              bind:value={paymentAmounts[obligation.id]}
              inputmode="decimal"
              placeholder="Amount to allocate, or leave blank"
            /></label
          >{/each}
        <label class="flex items-start gap-2"
          ><input
            type="checkbox"
            bind:checked={confirmDuplicate}
            class="mt-1"
          />I checked any duplicate warning and confirm this is a separate
          actual transfer.</label
        >
        <button type="submit" disabled={!operationKey}>Record payment</button>
      </form>
    </section>
  {/if}
</div>

<style>
  label {
    display: block;
    font-size: 0.875rem;
  }
  input:not([type="checkbox"]):not([type="hidden"]),
  select,
  textarea {
    display: block;
    width: 100%;
    margin-top: 0.3rem;
    padding: 0.55rem 0.7rem;
    border: 1px solid var(--border);
    border-radius: 0.375rem;
    background: var(--background);
    color: var(--foreground);
  }
  button {
    border: 1px solid var(--border);
    border-radius: 0.375rem;
    padding: 0.45rem 0.75rem;
    font-size: 0.875rem;
    cursor: pointer;
  }
  button:hover {
    background: var(--muted);
  }
  button:disabled {
    opacity: 0.5;
    cursor: default;
  }
  th {
    padding-bottom: 0.6rem;
    font-weight: 500;
  }
  td {
    padding-right: 0.75rem;
  }
</style>
