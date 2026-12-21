import { AccountSubType, AccountType } from "$lib/enums.js";
import type { AccountView } from "$lib/server/ledger/types.js";

export function isAdvanceFundingAccount(account: AccountView): boolean {
  return (
    account.type === AccountType.Asset &&
    [AccountSubType.Bank, AccountSubType.Cash, AccountSubType.Wallet].some(
      (subType) => subType === account.subType,
    )
  );
}
