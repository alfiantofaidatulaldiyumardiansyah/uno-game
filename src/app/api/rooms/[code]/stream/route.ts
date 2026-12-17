import { ApiError, authUser } from "../../../../../server/core.ts";
import { shared } from "../../../../../server/persist.ts";
import { subscribe } from "../../../../../server/service.ts";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Server-Sent Events: dorong state publik + tangan privat ke pemain secara instan. */
export async function GET(req: Request, ctx: { params: Promise<{ code: string }> }) {
  // Dengan penyimpanan bersama (Vercel/serverless) SSE tidak bisa lintas instance: matikan, klien otomatis polling.
  if (shared) return new Response(null, { status: 204 });
  let userId: string;
  let code: string;
  try {
    userId = (await authUser(req)).id;
    code = (await ctx.params).code;
  } catch (e) {
    const err = e instanceof ApiError ? e : new ApiError(500, "internal", "Error");
    return Response.json({ error: { code: err.code, message: err.message } }, { status: err.status });
  }

  const enc = new TextEncoder();
  let unsub: (() => void) | null = null;
  let ping: ReturnType<typeof setInterval> | null = null;

  const stream = new ReadableStream({
    start(controller) {
      const send = (event: string, data: unknown) => {
        controller.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      };
      try {
        unsub = subscribe(code, userId, send);
      } catch (e) {
        const err = e instanceof ApiError ? e : new ApiError(500, "internal", "Error");
        send("fatal", { code: err.code, message: err.message });
        controller.close();
        return;
      }
      controller.enqueue(enc.encode("retry: 1500\n\n"));
      ping = setInterval(() => {
        try {
          controller.enqueue(enc.encode(": ping\n\n"));
        } catch {
          /* closed */
        }
      }, 15000);
      req.signal.addEventListener("abort", () => {
        unsub?.();
        if (ping) clearInterval(ping);
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      });
    },
    cancel() {
      unsub?.();
      if (ping) clearInterval(ping);
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
