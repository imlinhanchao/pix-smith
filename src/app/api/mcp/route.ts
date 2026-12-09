import type { NextRequest } from "next/server";
import { authenticateRequest } from "@/lib/tokens";
import { handleMcpMessage, rpcError, MCP_SERVER_INFO } from "@/lib/mcp";
import { tokenProviderIds } from "@/lib/tokens";
import type { JsonRpcResponse } from "@/lib/mcp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const CORS_HEADERS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers":
    "authorization, content-type, accept, mcp-session-id, mcp-protocol-version, last-event-id, x-api-key",
  "access-control-allow-methods": "POST, GET, OPTIONS",
  "access-control-expose-headers": "mcp-session-id, mcp-protocol-version",
  "access-control-max-age": "86400",
};

function jsonResponse(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "content-type": "application/json; charset=utf-8", ...extra },
  });
}

export async function OPTIONS(): Promise<Response> {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

/**
 * Streamable HTTP 传输：
 *  - POST 承载 JSON-RPC（支持单条或批量）
 *  - 客户端发的通知（notifications/initialized 等）返回 202
 *  - 认证走 Authorization: Bearer <令牌>（也兼容 x-api-key）
 */
export async function POST(req: NextRequest): Promise<Response> {
  const auth = authenticateRequest(req);
  if (!auth.ok) {
    const message =
      auth.reason === "missing_token"
        ? "缺少令牌：请在 Authorization: Bearer <token> 里带上本工作台生成的 MCP 令牌"
        : auth.reason === "revoked_token"
          ? "令牌已吊销"
          : "令牌无效";
    return jsonResponse(
      rpcError(null, -32001, message, { reason: auth.reason, server: MCP_SERVER_INFO.name }),
      401,
      { "www-authenticate": 'Bearer realm="pixsmith", error="invalid_token"' },
    );
  }

  let body: unknown;
  const rawText = await req.text();
  try {
    body = rawText ? JSON.parse(rawText) : null;
  } catch {
    return jsonResponse(rpcError(null, -32700, "Parse error：请求体不是合法 JSON"), 400);
  }
  if (body === null) return jsonResponse(rpcError(null, -32600, "Invalid Request：空的请求体"), 400);

  const messages = Array.isArray(body) ? body : [body];
  const responses: JsonRpcResponse[] = [];
  // 令牌的供应商授权（null = 全部），MCP 工具只能看到/使用这些供应商
  const ctx = { providerIds: tokenProviderIds(auth.token) };

  for (const message of messages) {
    try {
      const res = await handleMcpMessage(message, ctx);
      if (res) responses.push(res);
    } catch (err) {
      const id =
        message && typeof message === "object" && "id" in (message as Record<string, unknown>)
          ? ((message as Record<string, unknown>).id as string | number | null)
          : null;
      responses.push(
        rpcError(id ?? null, -32603, `Internal error: ${err instanceof Error ? err.message : "unknown"}`),
      );
    }
  }

  // 全部都是通知 → 202 No Content
  if (responses.length === 0) {
    return new Response(null, { status: 202, headers: CORS_HEADERS });
  }

  const payload: unknown = Array.isArray(body) ? responses : responses[0];
  // 会话 id 用服务端实例标识，方便日志关联；无状态实现，客户端不回传也不影响
  return jsonResponse(payload, 200, { "mcp-session-id": MCP_SERVER_INFO.name });
}

/** 不提供服务端主动推送的 SSE 流，按规范返回 405 */
export async function GET(): Promise<Response> {
  return jsonResponse(
    rpcError(null, -32000, "本端点不提供服务端推送流；请用 POST 发送 JSON-RPC 请求（Streamable HTTP）"),
    405,
  );
}

export async function DELETE(): Promise<Response> {
  return jsonResponse(rpcError(null, -32000, "无状态服务，不需要显式结束会话"), 405);
}
