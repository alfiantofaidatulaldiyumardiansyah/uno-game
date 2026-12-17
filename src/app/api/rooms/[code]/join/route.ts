import { authUser, clientIp, readJson, respond } from "../../../../../server/core.ts";
import { joinRoom } from "../../../../../server/service.ts";

export const dynamic = "force-dynamic";

export function POST(req: Request, ctx: { params: Promise<{ code: string }> }) {
  return respond(async () => {
    const user = await authUser(req);
    const { code } = await ctx.params;
    const body = await readJson(req);
    return joinRoom(user.id, clientIp(req), body.name, code);
  });
}
