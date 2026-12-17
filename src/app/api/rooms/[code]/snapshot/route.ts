import { authUser, respond } from "../../../../../server/core.ts";
import { snapshot } from "../../../../../server/service.ts";

export const dynamic = "force-dynamic";

export function GET(req: Request, ctx: { params: Promise<{ code: string }> }) {
  return respond(async () => {
    const user = await authUser(req);
    const { code } = await ctx.params;
    return snapshot(user.id, code);
  });
}
