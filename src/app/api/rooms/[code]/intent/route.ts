import { authUser, readJson, respond } from "../../../../../server/core.ts";
import { handleIntent } from "../../../../../server/service.ts";

export const dynamic = "force-dynamic";

export function POST(req: Request, ctx: { params: Promise<{ code: string }> }) {
  return respond(async () => {
    const user = await authUser(req);
    const { code } = await ctx.params;
    return handleIntent(user.id, code, await readJson(req));
  });
}
