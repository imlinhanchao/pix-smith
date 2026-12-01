import { fail, ok, unauthorized } from "@/lib/api";
import { currentUser } from "@/lib/auth";
import { revokeToken } from "@/lib/tokens";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await currentUser())) return unauthorized();
  const { id } = await ctx.params;
  const revoked = revokeToken(id);
  if (!revoked) return fail(404, "令牌不存在或已吊销", { code: "not_found" });
  return ok({ ok: true, id });
}
