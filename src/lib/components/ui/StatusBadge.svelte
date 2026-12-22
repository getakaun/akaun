<script lang="ts">
  type Tone = { label: string; tone: string };
  /**
   * A status, by its label.
   *
   * This used to accept an `ExpenseStatus` integer code as well, from the days
   * when a status was a stored column. Nothing stores one now — every status is
   * derived and named — so every caller passes a string and the numeric branch
   * was unreachable. `ExpenseStatus` itself goes with the tables it described
   * (FR-037).
   */
  let { status }: { status: string } = $props();
  const byLabel: Record<string, Tone> = {
    "payroll-review": { label: "Review required", tone: "amber" },
    "payroll-balanced": { label: "Balanced", tone: "green" },
    "payroll-mapped": { label: "Configured", tone: "green" },
    "payroll-unmapped": { label: "Setup needed", tone: "gray" },
    "tax-draft": { label: "Draft", tone: "gray" },
    "tax-reviewed": { label: "Reviewed", tone: "blue" },
    "tax-finalised": { label: "Finalised", tone: "green" },
    "depreciation-attention": { label: "Needs attention", tone: "amber" },
    "depreciation-stopped": { label: "Stopped", tone: "gray" },
    "depreciation-setup": { label: "Setup needed", tone: "gray" },
    "depreciation-pending": { label: "Pending posting", tone: "amber" },
    "depreciation-current": { label: "Up to date", tone: "green" },
    "depreciation-history": { label: "History needs review", tone: "amber" },
    "depreciation-auto": { label: "Auto enabled", tone: "green" },
    "depreciation-scheduled": { label: "Scheduled", tone: "blue" },
    "depreciation-ready": { label: "Ready to post", tone: "blue" },
    "depreciation-complete": { label: "Fully depreciated", tone: "gray" },
    "depreciation-posted": { label: "Posted", tone: "green" },
    "depreciation-unposted": { label: "Unposted", tone: "amber" },
    "depreciation-reversed": { label: "Reversed", tone: "gray" },
    "depreciation-no-charge": { label: "No charge", tone: "gray" },
    "asset-review": { label: "Needs review", tone: "amber" },
    "asset-linked": { label: "Source linked", tone: "blue" },
    "asset-opening": { label: "Opening values", tone: "gray" },
    unpaid: { label: "Unpaid", tone: "red" },
    pending: { label: "Pending", tone: "amber" },
    paid: { label: "Paid", tone: "green" },
    received: { label: "Received", tone: "green" },
    // Ledger records: a record with no side on a shared owed account is paid the
    // moment it exists; one that owes somebody reads outstanding until
    // settlements cover it, and part-paid while they cover only some of it
    // (FR-012–FR-014). The key stays `owed` — it is the status code the server
    // and `record-status.ts` agree on, not a label.
    owed: { label: "Outstanding", tone: "red" },
    "part-paid": { label: "Partially paid", tone: "amber" },
    settled: { label: "Settled", tone: "green" },
    allocated: { label: "Allocated", tone: "green" },
    unallocated: { label: "Unallocated credit", tone: "amber" },
    // A void pair: the voided record and the reversal that negates it. Neither
    // is paid or owed — the pair nets to zero — so both read neutral.
    voided: { label: "Voided", tone: "gray" },
    reversal: { label: "Void reversal", tone: "gray" },
    // Whether the bank agrees the money moved — a different question from
    // whether it is paid, so a different chip (FR-056).
    cleared: { label: "Reconciled", tone: "blue" },
    "not cleared": { label: "Unreconciled", tone: "" },
    // Quotation statuses (labels from QuotationStatusLabels in enums.ts)
    draft: { label: "Draft", tone: "" },
    sent: { label: "Sent", tone: "blue" },
    accepted: { label: "Accepted", tone: "green" },
    declined: { label: "Declined", tone: "red" },
    converted: { label: "Converted", tone: "blue" },
    superseded: { label: "Superseded", tone: "gray" },
    // Invoice-only
    cancelled: { label: "Cancelled", tone: "red" },
    // Derived statuses (never stored, computed at read time)
    expired: { label: "Expired", tone: "amber" },
    overdue: { label: "Overdue", tone: "red" },
    // Reconciliation statuses are passed by label because their integer codes
    // overlap the expense status codes above.
    open: { label: "Open", tone: "blue" },
    closed: { label: "Closed", tone: "gray" },
    "checks-running": { label: "Checking", tone: "blue" },
    "checks-passed": { label: "Checks passed", tone: "green" },
    active: { label: "Active", tone: "amber" },
    extracting: { label: "Extracting", tone: "blue" },
    failed: { label: "Failed", tone: "red" },
    matched: { label: "Matched", tone: "green" },
    leftovers: { label: "Leftovers", tone: "amber" },
    "exact-match": { label: "Exact match", tone: "green" },
    "partial-match": { label: "Partial", tone: "amber" },
    "needs-manual-choice": { label: "Needs manual choice", tone: "amber" },
    "no-match": { label: "No match", tone: "gray" },
    // An item of an imported document read as several items (006 FR-017).
    // Keyed apart from the record statuses above: "confirmed" here means the
    // item became a record, not that a bill was paid.
    "import-ready": { label: "Ready", tone: "blue" },
    "import-attention": { label: "Needs attention", tone: "amber" },
    "import-confirmed": { label: "Confirmed", tone: "green" },
    "import-skipped": { label: "Skipped", tone: "gray" },
    // An import profile is on (offered under "Read as") or off (006 US6 AS12).
    "profile-enabled": { label: "Enabled", tone: "green" },
    "profile-disabled": { label: "Disabled", tone: "gray" },
  };

  const m = $derived(byLabel[status] ?? byLabel.unpaid);
</script>

<span class="statusbadge tone-{m.tone}">
  <span class="statusdot"></span>{m.label}
</span>
