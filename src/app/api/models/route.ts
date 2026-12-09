import { fail, ok } from "@/lib/api";
import { currentUser } from "@/lib/auth";
import { FALLBACK_IMAGE, FALLBACK_MAINLINE, sortImageIds, sortMainlineIds } from "@/lib/models";
import { describeProviders, legacyImageApi } from "@/lib/providers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  if (!(await currentUser())) return fail(401, "未登录或会话已过期", { code: "unauthorized" });
  const url = new URL(req.url);
  const force = url.searchParams.get("force") === "1";
  try {
    // 并行探测所有生图供应商的在线状态（带 60s 缓存，force=1 强制刷新）
    const snapshot = await describeProviders({ force });
    const primary = snapshot.providers.find((p) => p.id === snapshot.defaultProviderId) ?? snapshot.providers[0];
    const mainline = primary?.mainlineModels?.length ? primary.mainlineModels : sortMainlineIds(FALLBACK_MAINLINE);
    const image = primary?.models?.length ? primary.models : sortImageIds(FALLBACK_IMAGE);
    return ok({
      mainline,
      image,
      all: [...mainline, ...image],
      source: primary?.online ? "api" : "fallback",
      fetchedAt: new Date().toISOString(),
      // 兼容旧前端字段：描述自动选中（或第一个）供应商
      imageApi: legacyImageApi(snapshot),
      // 多供应商：页面/MCP 据此切换
      providers: snapshot.providers,
      order: snapshot.order,
      defaultProviderId: snapshot.defaultProviderId,
      onlineResponsesProviderId: snapshot.onlineResponsesProviderId,
      hasResponsesProvider: snapshot.hasResponsesProvider,
      onlineTransparentProviderId: snapshot.onlineTransparentProviderId,
      hasTransparentProvider: snapshot.hasTransparentProvider,
    });
  } catch (err) {
    return fail(502, err instanceof Error ? err.message : "无法获取模型列表", { code: "models_unavailable" });
  }
}
