import { authUser, clientIp, readJson, respond } from "../../../server/core.ts";
import { createRoom } from "../../../server/service.ts";

export const dynamic = "force-dynamic";

export function POST(req: Request) {
  return respond(async () => {
    const user = await authUser(req);
    const body = await readJson(req);
    return createRoom(user.id, clientIp(req), body.name, body);
  });
}
