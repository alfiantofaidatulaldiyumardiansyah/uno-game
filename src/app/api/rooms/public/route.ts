import { authUser, respond } from "../../../../server/core.ts";
import { listPublicRooms } from "../../../../server/service.ts";

export const dynamic = "force-dynamic";

export function GET(req: Request) {
  return respond(async () => {
    await authUser(req);
    return { rooms: await listPublicRooms() };
  });
}
