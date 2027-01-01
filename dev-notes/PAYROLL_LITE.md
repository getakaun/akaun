# Payroll Lite

Payroll lives at `/payroll`. It reuses `ledger_records`, `ledger_movements` and
`settlements`; its own tables retain drafts, issued particulars, obligation
ownership, payment retry identity and private action history.

## Setup and use

1. Set the employer's company particulars in Settings. This release supports MYR
   books at exchange rate 1.
2. Use existing Individual contacts with the Employee role. Agency recipients are
   existing contacts as well; payroll adds no separate employee directory.
3. Create any missing accounts through Accounts. Map a wage expense and a separate
   Salaries Payable account in Settings → Payroll. Payroll controls must be accrued, other
   current, or tax liabilities, separate from normal AP/AR/reimbursement defaults.
   A newly adopted control must have no existing movements. Reconcile legacy
   payroll separately before attempting adoption.
4. Grant each required `payroll.*` ability explicitly. Regular root grants do not
   imply these sensitive leaves; PAT and OAuth delegation is disabled. Payroll
   operations require a browser session and `payroll.read` alongside their write
   permission. No grants or accounts are added by the migration.
5. Prepare a draft with base wages and any configured pay items. Earnings increase
   gross wages, employee deductions reduce net wages, and employer contributions
   increase employer cost. Items marked for review must appear on every draft.
   Enter reviewed amounts manually and explain items with zero amounts or marked
   not applicable. Deductions and contributions can share a group for the same
   recipient and liability account. Choose the business country in Settings →
   General. Malaysia shows EPF, SOCSO, EIS and PCB as system pay items. Assign
   their accounts and remittance groups before posting amounts.
6. Check the live payroll summary, save the draft, then select Confirm payroll.
   Confirmation seals wage particulars and posts cost and liabilities once. It does
   not move bank money. Cross-month periods require an explicit cut-off review.
7. Download the private payslip. Later profile/company edits do not change its
   issued particulars. Its separately labelled current payment view comes from
   recorded settlement history.
8. After transferring funds, record the actual date, bank, reference and allocations.
   Partial payments and one transfer covering multiple obligations for the same
   payee are supported, including multiple remittance groups when the actual recipient is the
   same. Then match the existing bank movement in Reconciliation.

The list uses 200-document cursor pages and links to an individual document with
`/payroll/ID` (legacy `/payroll?document=ID` links redirect there). New drafts
use `/payroll/new`; saved drafts remain on their own document page for review.
The list workspace separates Documents, Payments and Reconciliation. Payroll setup is under Settings.
Forms use the shared detail frame, calendars, status badges and styled controls,
with unsaved-draft navigation protection. The liability reconciliation includes all obligations and
retained control accounts, irrespective of the displayed page.

## Malaysia automatic payroll

Select Malaysia in Settings → General to see its system pay items in Payroll
settings. Disable individual items that do not apply. Custom pay items stay
available regardless of country. A base-wage draft can use automatic rules for
2026 and 2027 pay months. The server calculates the enabled lines in the payroll
summary. The approver verifies eligibility when confirming payroll, and issuance
freezes the rule version and PCB carry-forward totals. PCB uses the employee EPF
actually included on the payslip.

This profile covers regular base wages for a Malaysian employee aged 18–59 in
EPF Part A, SOCSO first category, and EIS, with resident PCB Category 1, no
dependants, and no additional remuneration, prior-employer income, SKBBK, zakat,
optional claims, disability or other special tax treatment. Wages are paid in
the pay month. January opens at zero. Subsequent months carry forward the
previous consecutive automatic payroll once that month's wages are fully paid.
For the first automatic month after January, enter the same employer's verified
prior gross, employee EPF and PCB totals, including zero when appropriate.
Use reviewed manual amounts when the employee or pay month falls outside this
profile.

The source-controlled integer-sen tables are based on the published schedules:

- [KWSP Third Schedule, Part A, October 2025](https://www.kwsp.gov.my/documents/d/guest/third_schedule_from_-1-october-2025).
- [PERKESO contribution rates](https://www.perkeso.gov.my/en/rate-of-contribution.html) and [Act A1788, Third Schedule, first phase](https://www.perkeso.gov.my/images/akta/ACT%204/Act_A1788_-_EMPLOYEES_SOCIAL_SECURITY_AMENDMENT_ACT_2026.pdf).
- [EIS Act A1725, Second Schedule](https://perkeso.gov.my/images/akta/ACT%20800/ACT%20A1725%20%28BI%29_EMPLOYMENT%20INSURANCE%20SYSTEM%20%28AMENDMENT%29%20ACT%202024.pdf).
- [HASiL 2026 computerized PCB specification, normal remuneration and Table 1](https://www.hasil.gov.my/wp-content/uploads/spesifikasi-kaedah-pengiraan-berkomputer-pcb-2026.pdf).
- [HASiL 2027 computerized PCB specification](https://www.hasil.gov.my/wp-content/uploads/Spesifikasi-Kaedah-Pengiraan-Berkomputer-PCB-2027.pdf), updated 1 January 2027. The 2027 table uses the Category 1 figures from Table 1 and the RM12,000 personal relief. The normal remuneration formula remains the same.

The numeric data was cross-checked against the [Payroll Insight statutory
transcriptions and source notes](https://github.com/Hollowpath/payroll-insight/blob/main/docs/statutory-data.md).
Future rule versions need their own verified effective dates and worked examples.

## Accounting and corrections

Plain wages of RM100 post debit wages / credit Salaries Payable. An actual payment
posts debit Salaries Payable / credit bank. Employee deductions increase agency
payables and reduce net wages. Employer contributions add expense and agency
payables. Only transfers affect cash. Generic contact AP balances are unchanged.

Payment state is never stored. It is derived from the obligation movement and
active allocation rows. Approval and payment operations use immediate synchronous
transactions; events wait for commit. A lost-response retry returns the original
result. Reusing a payment key with changed inputs refuses. A separate key can still
describe a duplicate real-world transfer, so likely duplicates require confirmation.

An open, wholly unpaid accrual can be voided through Payroll and replaced with a
new reference. A payment entry recorded in error can be reversed while open and
unmatched. This reverses every allocation and the posting atomically, retaining
history and its retry key. After correcting the error, a genuinely new recording
needs a new payment operation key.

Actual transfers, refunds, overpayments, closed history, zero-net pay, advances and
negative/retroactive adjustments require an accountant-reviewed workflow. This
release does not create those compensating entries automatically. Transfers before
the selected accrual date refuse; select a reviewed accounting date rather than
inventing a later payment date. A new open-period payment can settle a closed
accrual.

Generated entries and their allocations are protected against generic edits,
deletion, voids, attachments and reallocation. Ordinary writes into reserved payroll
control accounts refuse. Expense-tax-only classification remains available so
month-end review and close can proceed without changing wage facts. Mappings can
change for future documents; existing obligations retain their original accounts.
Retained control accounts remain protected. Referenced contacts cannot be merged
or deleted, but removing an employee role does not prevent paying existing debts.

## Privacy boundary

Payroll permissions protect employee wage particulars, assessment reasons, private
payment references and PDFs. Generic journals use neutral descriptions and opaque
references without employee contacts. The shared ledger/report/bank surfaces still
show accounting amounts. A named bank memo may identify a worker. Organizations
requiring salary amounts themselves to be hidden from bookkeeping users need a
broader row-visibility design before use.

PDF and page responses are private/no-store. A NetworkOnly service-worker rule
excludes payroll pages, data and API routes from offline caching. No payslip is
attached to generic records, indexed for search, OCR, or AI, or exposed through MCP.
Payroll SSE carries refresh signals only. The private history records actors and
reasons; generated bookkeeping entries retain their usual safe accounting audit.
Treat database/storage backups as containing payroll data.

## Release and verification

Migrations `0056_payroll_lite` and `0057_configurable_payroll_items` are additive.
The configurable item format assumes the earlier payroll workspace has not been used.
It creates no accounts, maps no legacy entries and expands no existing grants.
Startup migration and FK validation remain the deployment path. Do not run the
application against a real book just to test the migration.

Use a consistent restricted-access DB/storage backup before an authorized rollout.
After payroll has posted, retain its tables, migration manifest, ownership guards
and read access. To roll back behavior, disable new payroll use with permissions
and use a compatible build. Do not return to an older build that can edit generated
entries or restore a snapshot that discards later bookkeeping.

The fixture suite covers posting, independent-connection races, retries, injected
rollback failures, partial/mixed payments, corrections, bank matching, tax review,
closed periods, permissions, private output and frozen PDF text. The migration
fixture upgrades from 0055 and checks that financial rows and grants are unchanged.
Both suites are in the release manifest. Run with the repository's isolated Bun
preload; it refuses imports of the configured database client. No browser UI test
or dev-server start is needed. The user performs visual/behavioral review per
`CLAUDE.md`.

No statutory calculator or filing integration is included. Confirm jurisdiction,
eligibility, effective contribution rules, wage-statement particulars, delivery
timing, deduction limits and retention with the business's payroll adviser before
live use. The form records assessed inputs; it does not certify compliance.
