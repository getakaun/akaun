import type { PageServerLoad, Actions } from "./$types.js";
import {
  loadPayrollDetail,
  payrollActions,
} from "$lib/server/payroll-pages.js";
export const load: PageServerLoad = loadPayrollDetail;
export const actions: Actions = payrollActions;
