import { beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  read: vi.fn(),
  setup: vi.fn(),
  save: vi.fn(),
  can: vi.fn(),
  previewDraft: vi.fn(),
  previewApproval: vi.fn(),
  approve: vi.fn(),
  pay: vi.fn(),
}));
vi.mock("$lib/server/db/client.js", () => ({ db: {} }));
vi.mock("$lib/server/permissions.js", () => ({ can: mocked.can }));
vi.mock("$lib/server/application/payroll.js", () => ({
  readPayroll: mocked.read,
  readPayrollSetup: mocked.setup,
  savePayrollDraft: mocked.save,
  savePayrollMapping: vi.fn(),
  previewPayrollDraft: mocked.previewDraft,
  previewPayrollApproval: mocked.previewApproval,
  approvePayroll: mocked.approve,
  recordPayrollPayment: mocked.pay,
  voidPayroll: vi.fn(),
  reversePayrollPayment: vi.fn(),
}));
import {
  loadPayrollPage,
  loadPayrollDetail,
  loadPayrollCreate,
  payrollActions,
} from "./payroll-pages.js";
import { POST as postDraftPreview } from "../../routes/api/payroll/preview/+server.js";

const document = {
  id: 901,
  version: "1",
  accrualRecordId: null,
  voided: false,
  draft: {},
};
function event(path = "/payroll", params: Record<string, string> = {}) {
  return {
    url: new URL(path, "https://example.test"),
    params,
    locals: { user: { id: 1 } },
    setHeaders: vi.fn(),
  };
}
function post(fields: Record<string, string>) {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return { ...event(), request: { formData: async () => data } } as never;
}
beforeEach(() => {
  vi.clearAllMocks();
  mocked.can.mockReturnValue(true);
  mocked.setup.mockReturnValue({
    ok: true,
    value: {
      mappings: [],
      reconciliation: [],
      workers: [],
      accounts: [],
      payees: [],
      permissions: { draft: true },
    },
  });
  mocked.read.mockReturnValue({ ok: true, value: [document] });
});

describe("payroll page boundaries", () => {
  it.each(["list", "detail", "create"] as const)(
    "keeps the %s response private",
    (mode) => {
      const e = event("/payroll", { id: "901" });
      ({
        list: loadPayrollPage,
        detail: loadPayrollDetail,
        create: loadPayrollCreate,
      })[mode]!(e as never);
      expect(e.setHeaders).toHaveBeenCalledWith({
        "Cache-Control": "private, no-store",
      });
    },
  );
  it("loads a deep-linked document directly without loading the latest 200", () => {
    const e = event("/payroll/901", { id: "901" });
    const result = loadPayrollDetail(e as never);
    expect(result.selectedDocument).toEqual(document);
    expect(result.documents).toEqual([document]);
    expect(mocked.read).toHaveBeenCalledTimes(1);
    expect(mocked.read).toHaveBeenCalledWith({ db: {}, locals: e.locals }, 901);
  });
  it("loads the confirmation preview with the saved draft for approvers", () => {
    mocked.setup.mockReturnValue({
      ok: true,
      value: { permissions: { approve: true } },
    });
    const preview = { ok: true, value: { version: "1", fingerprint: "draft" } };
    mocked.previewApproval.mockReturnValue(preview);
    const e = event("/payroll/901", { id: "901" });
    expect(loadPayrollDetail(e as never).approvalPreview).toBe(preview);
    expect(mocked.previewApproval).toHaveBeenCalledWith(
      { db: {}, locals: e.locals },
      901,
    );
  });
  it("calculates private editor input without saving it", async () => {
    const e = event("/api/payroll/preview");
    const draft = { workerId: 8, gross: "500.00" };
    const summary = { grossMinor: 50000 };
    mocked.previewDraft.mockReturnValue({ ok: true, value: summary });
    const response = await postDraftPreview({
      ...e,
      request: new Request(e.url, {
        method: "POST",
        body: JSON.stringify(draft),
      }),
    } as never);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(summary);
    expect(e.setHeaders).toHaveBeenCalledWith({
      "Cache-Control": "private, no-store",
    });
    expect(mocked.previewDraft).toHaveBeenCalledWith(
      { db: {}, locals: e.locals },
      draft,
    );
    expect(mocked.save).not.toHaveBeenCalled();
  });
  it("submits a saved version and fingerprint through Confirm payroll", async () => {
    mocked.approve.mockReturnValue({ ok: true, value: document });
    const fields = {
      documentId: "901",
      expectedVersion: "1",
      fingerprint: "draft",
    };
    await expect(
      payrollActions.approve!(post({ ...fields, reviewed: "on" })),
    ).rejects.toMatchObject({
      status: 303,
      location: "/payroll/901",
    });
    expect(mocked.approve).toHaveBeenCalledWith(
      { db: {}, locals: { user: { id: 1 } } },
      { ...fields, documentId: 901, reviewed: true },
    );
  });
  it("includes a focused older document without replacing the current list page", () => {
    mocked.read
      .mockReturnValueOnce({ ok: true, value: [{ ...document, id: 1 }] })
      .mockReturnValueOnce({ ok: true, value: [document] });
    const result = loadPayrollPage(
      event("/payroll?view=payments&payroll=901") as never,
    );
    expect(result.documents[0].id).toBe(1);
    expect(result.selectedDocument?.id).toBe(901);
    expect(mocked.read).toHaveBeenCalledTimes(2);
  });
  it("keeps legacy document links working", () => {
    expect(() =>
      loadPayrollPage(event("/payroll?document=901") as never),
    ).toThrow(
      expect.objectContaining({ status: 303, location: "/payroll/901" }),
    );
  });
  it("redirects a missing document to the list", () => {
    mocked.read.mockReturnValue({
      ok: false,
      code: "NOT_FOUND",
      reason: "Missing",
    });
    expect(() =>
      loadPayrollDetail(event("/payroll/902", { id: "902" }) as never),
    ).toThrow(expect.objectContaining({ status: 303, location: "/payroll" }));
  });
  it("denies reads before requesting a document", () => {
    mocked.setup.mockReturnValue({
      ok: false,
      code: "FORBIDDEN",
      reason: "Forbidden",
    });
    expect(() =>
      loadPayrollDetail(event("/payroll/901", { id: "901" }) as never),
    ).toThrow(expect.objectContaining({ status: 403 }));
    expect(mocked.read).not.toHaveBeenCalled();
  });
  it("requires draft permission for the create page", () => {
    mocked.can.mockReturnValue(false);
    expect(() => loadPayrollCreate(event("/payroll/new") as never)).toThrow(
      expect.objectContaining({ status: 403 }),
    );
    expect(mocked.read).not.toHaveBeenCalled();
  });
  it("initializes replacements only from a voided payroll", () => {
    mocked.read.mockReturnValue({
      ok: true,
      value: [{ ...document, voided: true }],
    });
    const result = loadPayrollCreate(
      event("/payroll/new?replaces=901") as never,
    );
    expect(result.editorDocument?.id).toBe(901);
    expect(result.selectedDocument).toBeNull();
    mocked.read.mockReturnValue({ ok: true, value: [document] });
    expect(() =>
      loadPayrollCreate(event("/payroll/new?replaces=901") as never),
    ).toThrow(
      expect.objectContaining({ status: 303, location: "/payroll/901" }),
    );
  });
  it("navigates a saved draft to its own document", async () => {
    mocked.save.mockReturnValue({ ok: true, value: document });
    await expect(
      payrollActions.save!(post({ payload: JSON.stringify({ draft: {} }) })),
    ).rejects.toMatchObject({ status: 303, location: "/payroll/901" });
  });
  it("keeps payments in the payments workspace after saving", async () => {
    mocked.pay.mockReturnValue({ ok: true, value: {} });
    await expect(
      payrollActions.pay!(post({ payload: "{}" })),
    ).rejects.toMatchObject({
      status: 303,
      location: "/payroll?view=payments",
    });
  });
  it("preserves an older document's payment context after a partial payment", async () => {
    mocked.pay.mockReturnValue({ ok: true, value: {} });
    await expect(
      payrollActions.pay!(post({ payload: "{}", returnDocumentId: "901" })),
    ).rejects.toMatchObject({
      status: 303,
      location: "/payroll?view=payments&payroll=901",
    });
  });
  it("returns malformed payload errors without calling the write operation", async () => {
    expect(await payrollActions.save!(post({ payload: "{" }))).toMatchObject({
      status: 400,
      data: { error: "Invalid payroll form." },
    });
    expect(mocked.save).not.toHaveBeenCalled();
  });
});
