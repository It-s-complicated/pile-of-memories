import type { RequestHandler } from "./$types";
import { createMemoriesMcpHandler } from "#lib/server/mcp.js";
import { authenticateMcpRequest } from "#lib/server/mcp-auth.js";

const mcpHandler = createMemoriesMcpHandler();
const MCP_ALLOW_HEADER = "POST, OPTIONS";

export const POST: RequestHandler = async ({ request }) => {
  const auth = await authenticateMcpRequest(request);
  if (auth instanceof Response) return auth;
  return mcpHandler.fetch(request, { authInfo: auth });
};

export const GET: RequestHandler = () =>
  new Response("Method Not Allowed", {
    status: 405,
    headers: { Allow: MCP_ALLOW_HEADER },
  });

export const DELETE: RequestHandler = () =>
  new Response("Method Not Allowed", {
    status: 405,
    headers: { Allow: MCP_ALLOW_HEADER },
  });

export const OPTIONS: RequestHandler = () =>
  new Response(null, {
    status: 204,
    headers: { Allow: MCP_ALLOW_HEADER },
  });
