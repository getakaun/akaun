import type { PageServerLoad, Actions } from "./$types.js";
import { loadPayrollPage, payrollActions } from "$lib/server/payroll-pages.js";
export const load: PageServerLoad = loadPayrollPage;
export const actions: Actions = payrollActions;
