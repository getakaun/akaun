import type { PageServerLoad, Actions } from "./$types.js";
import {
  loadPayrollCreate,
  payrollActions,
} from "$lib/server/payroll-pages.js";
export const load: PageServerLoad = loadPayrollCreate;
export const actions: Actions = payrollActions;
