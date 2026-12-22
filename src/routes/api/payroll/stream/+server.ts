import type { RequestHandler } from "./$types.js";
import { can } from "$lib/server/permissions.js";
import { payrollEvents } from "$lib/server/application/payroll.js";
import { eventStream } from "$lib/server/sse-stream.js";

export const GET: RequestHandler = ({ locals }) => {
  if (
    !locals.user ||
    locals.credential ||
    locals.oauth ||
    !can(locals, "payroll.read")
  )
    return new Response("Forbidden", {
      status: 403,
      headers: { "Cache-Control": "private, no-store" },
    });
  return eventStream([
    {
      emitter: payrollEvents,
      events: { refresh: "payroll-refresh" },
      signalOnly: true,
    },
  ]);
};
