-- One business country (`company.country`, Settings → General) that tax and
-- payroll both follow. It replaces two separate signals:
--
--   * `tax.jurisdiction`, the stored default for new tax worksheets, and
--   * payroll's "Malaysia is on" switch, which was never stored: it was read
--     from all seven fixed-id `my-*` payroll items being present and active.
--
-- Order matters. The tax setting is copied first, so a book with a tax
-- country and Malaysian payroll items keeps its tax country: the payroll
-- settings page then says statutory rules are off for that country, which is
-- visible and fixable, rather than silently changing the tax default.
-- A book with neither keeps no country; the owner chooses it once in General.
--
-- `tax.jurisdiction` is then deleted, so nothing can read a stale copy.
--
-- Payroll drafts rename `malaysia` to `statutory`, the country-neutral name.
-- `json_extract` returns an object as text, so the moved value is wrapped in
-- `json(...)`; without it `json_set` would store the object as a string.
-- Approved snapshots are history and are left as they are: the draft schema
-- still accepts the old key when it reads one.
--
-- No schema change. Running it again changes nothing.
INSERT INTO `settings` (`key`, `value`)
SELECT 'company.country', upper(trim(`value`))
FROM `settings`
WHERE `key` = 'tax.jurisdiction' AND trim(`value`) <> ''
ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
INSERT INTO `settings` (`key`, `value`)
SELECT 'company.country', 'MY'
WHERE NOT EXISTS (SELECT 1 FROM `settings` WHERE `key` = 'company.country')
  AND (
    SELECT count(*) FROM `payroll_items`
    WHERE `active` = 1
      AND `id` IN (
        'my-epf-employee', 'my-epf-employer',
        'my-socso-employee', 'my-socso-employer',
        'my-eis-employee', 'my-eis-employer',
        'my-pcb'
      )
  ) = 7
ON CONFLICT(`key`) DO NOTHING;
--> statement-breakpoint
DELETE FROM `settings` WHERE `key` = 'tax.jurisdiction';
--> statement-breakpoint
UPDATE `payroll_documents`
SET `draft` = json_set(
  json_remove(`draft`, '$.malaysia'),
  '$.statutory',
  json(json_extract(`draft`, '$.malaysia'))
)
WHERE CASE WHEN json_valid(`draft`)
  THEN json_type(`draft`, '$.malaysia') = 'object'
  ELSE 0
END;
