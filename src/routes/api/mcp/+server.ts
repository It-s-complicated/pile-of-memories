import type { RequestHandler } from "./$types";
import { createMemoriesMcpHandler } from "#lib/server/mcp.js";
import { authenticateMcpRequest } from "#lib/server/mcp-auth.js";

const mcpHandler = createMemoriesMcpHandler();
const MCP_ALLOW_HEADER = "POST, OPTIONS";
const MCP_CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": MCP_ALLOW_HEADER,
  "Access-Control-Allow-Headers":
    "Authorization, Content-Type, Accept, MCP-Protocol-Version, Mcp-Session-Id",
  "Access-Control-Expose-Headers": "WWW-Authenticate, Mcp-Session-Id",
} as const;

function withCorsHeaders(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(MCP_CORS_HEADERS)) {
    headers.set(name, value);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function methodNotAllowed(): Response {
  return new Response("Method Not Allowed", {
    status: 405,
    headers: { Allow: MCP_ALLOW_HEADER, ...MCP_CORS_HEADERS },
  });
}

export const POST: RequestHandler = async ({ request }) => {
  const auth = await authenticateMcpRequest(request);
  if (auth instanceof Response) return withCorsHeaders(auth);
  return withCorsHeaders(await mcpHandler.fetch(request, { authInfo: auth }));
};

export const GET: RequestHandler = methodNotAllowed;

export const DELETE: RequestHandler = methodNotAllowed;

export const fallback: RequestHandler = methodNotAllowed;

export const OPTIONS: RequestHandler = () =>
  new Response(null, {
    status: 204,
    headers: { Allow: MCP_ALLOW_HEADER, ...MCP_CORS_HEADERS },
  });
