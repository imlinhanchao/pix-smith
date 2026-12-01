import { fail, ok } from "@/lib/api";
import { currentUser } from "@/lib/auth";
import { getModelCatalog } from "@/lib/models";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  if (!(await currentUser())) return fail(401, "未登录或会话已过期", { code: "unauthorized" });
  const url = new URL(req.url);
  const force = url.searchParams.get("force") === "1";
  try {
    const catalog = await getModelCatalog(force);
    return ok(catalog);
  } catch (err) {
    return fail(502, err instanceof Error ? err.message : "无法获取模型列表", { code: "models_unavailable" });
  }
}
