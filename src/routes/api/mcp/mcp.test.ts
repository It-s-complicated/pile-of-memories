import type { AuthInfo } from "@modelcontextprotocol/server";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { MCP_READ_SCOPE, MCP_WRITE_SCOPE } from "#lib/server/mcp-auth.js";

const { authenticateMcpRequest, listCards } = vi.hoisted(() => ({
  authenticateMcpRequest: vi.fn<(request: Request) => Promise<AuthInfo | Response>>(),
  listCards: vi.fn(async () => []),
}));

vi.mock("$app/env/private", () => ({
  ANALYTICS_FINGERPRINT_KEY: "test-analytics-fingerprint-key-at-least-32-chars",
  BETTER_AUTH_URL: "https://memories.example.test",
  DATABASE_CONNECTION_STRING: "postgresql://test",
  DATABASE_SSL: "false",
  OIDC_ISSUER: "https://auth.example.test",
  MCP_OAUTH_ISSUER: undefined,
  MCP_RESOURCE_URI: undefined,
  MCP_OAUTH_ALLOWED_SUBS: undefined,
  MCP_DEV_BYPASS: "false",
  OPENCODE_API_KEY: "test",
  TYPESAFE_API_KEY: "test",
}));

vi.mock("#lib/server/mcp-auth.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("#lib/server/mcp-auth.js")>();
  return {
    ...actual,
    authenticateMcpRequest,
  };
});

vi.mock("#lib/server/database.js", () => ({
  CardValidationError: class CardValidationError extends Error {},
  findCard: vi.fn(async () => null),
  listCards,
  listLabels: vi.fn(async () => []),
  insertCard: vi.fn(),
  insertAutoPlacedCard: vi.fn(),
  updateCard: vi.fn(),
  patchCard: vi.fn(),
  createLabel: vi.fn(),
  recordEnrichmentAttemptStarted: vi.fn(async () => undefined),
  recordEnrichmentAttemptSucceeded: vi.fn(async () => undefined),
  recordEnrichmentAttemptFailed: vi.fn(async () => undefined),
}));

import { DELETE, fallback, GET, OPTIONS, POST } from "./+server";

const RESOURCE_URI = "https://memories.example.test/api/mcp";
const METADATA_URL = "https://memories.example.test/.well-known/oauth-protected-resource/api/mcp";

function expectCorsHeaders(response: Response): void {
  expect(response.headers.get("access-control-allow-origin")).toBe("*");
  expect(response.headers.get("access-control-allow-methods")).toBe("POST, OPTIONS");
  expect(response.headers.get("access-control-allow-headers")).toBe(
    "Authorization, Content-Type, Accept, MCP-Protocol-Version, Mcp-Session-Id",
  );
  expect(response.headers.get("access-control-expose-headers")).toBe(
    "WWW-Authenticate, Mcp-Session-Id",
  );
  expect(response.headers.get("access-control-allow-credentials")).toBeNull();
}

function makeRpcRequest(body: Record<string, unknown>): Request {
  return new Request(RESOURCE_URI, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, ...body }),
  });
}

function makeAuth(scopes: string[]): AuthInfo {
  return {
    token: "test-token",
    clientId: "test-client",
    scopes,
    expiresAt: Math.floor(Date.now() / 1000) + 600,
    resource: new URL(RESOURCE_URI),
    resourceMetadataUrl: METADATA_URL,
    extra: { sub: "user-1" },
  };
}

describe("/api/mcp route CORS headers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("sets CORS and Allow headers on OPTIONS preflight and 405 responses", async () => {
    const optionsRes = await OPTIONS({} as never);
    expect(optionsRes.status).toBe(204);
    expect(optionsRes.headers.get("allow")).toBe("POST, OPTIONS");
    expectCorsHeaders(optionsRes);

    for (const handler of [GET, DELETE, fallback]) {
      const res = await handler({} as never);
      expect(res.status).toBe(405);
      expect(res.headers.get("allow")).toBe("POST, OPTIONS");
      expectCorsHeaders(res);
    }
  });

  it("sets CORS headers on POST 401 and 503 authentication responses", async () => {
    authenticateMcpRequest.mockResolvedValueOnce(
      new Response(null, {
        status: 401,
        headers: {
          "WWW-Authenticate": `Bearer error="invalid_token", resource_metadata="${METADATA_URL}"`,
        },
      }),
    );
    const unauthorized = await POST({ request: makeRpcRequest({ method: "tools/list" }) } as never);
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.headers.get("www-authenticate")).toContain(METADATA_URL);
    expectCorsHeaders(unauthorized);

    authenticateMcpRequest.mockResolvedValueOnce(
      Response.json({ error: "service_unavailable" }, { status: 503 }),
    );
    const disabled = await POST({ request: makeRpcRequest({ method: "tools/list" }) } as never);
    expect(disabled.status).toBe(503);
    expectCorsHeaders(disabled);
  });

  it("sets CORS headers on POST 200 MCP responses and 403 insufficient_scope responses", async () => {
    authenticateMcpRequest.mockResolvedValueOnce(makeAuth([MCP_READ_SCOPE, MCP_WRITE_SCOPE]));
    const ok = await POST({ request: makeRpcRequest({ method: "tools/list" }) } as never);
    expect(ok.status).toBe(200);
    expectCorsHeaders(ok);

    authenticateMcpRequest.mockResolvedValueOnce(makeAuth([MCP_READ_SCOPE]));
    const forbidden = await POST({
      request: makeRpcRequest({
        method: "tools/call",
        params: { name: "create_label", arguments: { name: "mcp", kind: "topic" } },
      }),
    } as never);
    expect(forbidden.status).toBe(403);
    expect(forbidden.headers.get("www-authenticate")).toContain('error="insufficient_scope"');
    expectCorsHeaders(forbidden);
  });
});
