import { authUser, respond } from "../../../server/core.ts";
import { resetSession, sessionInfo } from "../../../server/service.ts";

export const dynamic = "force-dynamic";

export function GET(req: Request) {
  return respond(async () => {
    const user = await authUser(req);
    return sessionInfo(user.id);
  });
}

export function DELETE(req: Request) {
  return respond(async () => {
    const user = await authUser(req);
    return resetSession(user.id);
  });
}