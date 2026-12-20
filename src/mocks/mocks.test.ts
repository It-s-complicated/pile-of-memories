import type { RequestEvent } from "@sveltejs/kit";
import { genericOAuth } from "better-auth/plugins";
import { generateKeyPair, SignJWT } from "jose";
import { beforeAll, expect, it, vi } from "vite-plus/test";
import type { Card } from "#lib/card.js";
import type { LabelDefinition } from "#lib/labels.js";
import { generateThemeReview } from "#lib/server/theme-review.js";
import { enrichMemory } from "#lib/server/enrichment.js";
import { generateReflection, suggestRelatedCards } from "#lib/server/exploration.js";
import {
  authenticateMcpRequest,
  getMcpAuthMode,
  MCP_READ_SCOPE,
  MCP_WRITE_SCOPE,
} from "#lib/server/mcp-auth.js";
import { signMockAccessToken } from "./pocket-id.js";
import { withMockedServices } from "./server.js";

const env = vi.hoisted(() => ({ database: ".data/mock.sqlite" }));
const ISSUER = "https://auth.pile-of-memories.test";
vi.mock("$app/env/private", () => ({
  APPROVED_OIDC_SUB: "owner-sub",
  MCP_DEV_BYPASS: "false",
  MCP_OAUTH_ALLOWED_SUBS: undefined,
  MCP_OAUTH_ISSUER: undefined,
  MCP_RESOURCE_URI: undefined,
  OIDC_ISSUER: "https://auth.pile-of-memories.test",
  OPENCODE_API_KEY: "mock",
  TYPESAFE_API_KEY: "mock",
  get DATABASE_PATH() {
    return env.database;
  },
}));

const AUTHORIZE_URL =
  `${ISSUER}/authorize?client_id=mock&state=abc` +
  "&redirect_uri=http%3A%2F%2Flocalhost%3A5173%2Fapi%2Fauth%2Fcallback%2Fpocket-id";

function card(index: number, title: string, body: string): Card {
  return {
    id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    title,
    body,
    kind: "note",
    tags: [],
    topics: [],
    position: { x: 0, y: 0 },
    archived: false,
    links: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function label(index: number, name: string, kind: LabelDefinition["kind"]): LabelDefinition {
  return { ...card(index, name, ""), name, kind, description: "" };
}

function request(handle: ReturnType<typeof withMockedServices>, path: string) {
  return handle({
    event: { url: new URL(path, "http://localhost:5173") } as RequestEvent,
    resolve: () => Promise.resolve(new Response()),
  });
}

// These drive the app's real provider code, so a request the mocks cannot answer fails here.
let handle: ReturnType<typeof withMockedServices>;
beforeAll(() => {
  handle = withMockedServices(() =>
    Response.json(
      { url: AUTHORIZE_URL, redirect: true },
      { headers: [["set-cookie", "state=abc"]] },
    ),
  );
});

it("titles and labels a memory without a model", async () => {
  const { output } = await enrichMemory(
    { description: "## Grid tricks\n\nAn idea for laying out cards with CSS subgrid." },
    [label(1, "CSS", "topic"), label(2, "Finance", "topic"), label(3, "Project", "tag")],
  );

  expect(output).toEqual({ kind: "idea", title: "Grid tricks", tags: [], topics: ["CSS"] });
});

it("relates cards that share long words", async () => {
  const seed = card(1, "Offline sync", "Local-first databases keep working without network.");
  const related = card(2, "Replication", "Databases that replicate over a flaky network.");
  const unrelated = card(3, "Sourdough", "Feed the starter every morning.");

  const result = await suggestRelatedCards(
    seed,
    [seed, related, unrelated],
    "",
    { links: [], rejectedIds: [] },
    AbortSignal.timeout(5_000),
  );

  expect(result.suggestions).toEqual([{ cardId: related.id, relationship: "shared_theme" }]);
});

it("reflects on the selected cards and cites only them", async () => {
  const cards = [card(1, "Offline sync", "Notes"), card(2, "Replication", "Notes")];

  const reflection = await generateReflection(cards, "What connects these?", new AbortController());

  expect(reflection.observations[0]?.text).toContain("“Offline sync”, “Replication”");
  expect(reflection.ideas[0]?.sourceIds).toEqual(cards.map(({ id }) => id));
});

it("signs in as the approved Pocket ID account", async () => {
  const plugin = genericOAuth({
    config: [
      {
        providerId: "pocket-id",
        clientId: "mock",
        clientSecret: "mock",
        discoveryUrl: `${ISSUER}/.well-known/openid-configuration`,
        pkce: true,
        scopes: ["openid", "profile", "email"],
      },
    ],
  });
  const init = await plugin.init({ socialProviders: [], logger: console } as never);
  const provider = init.context.socialProviders[0]!;
  const tokens = await provider.validateAuthorizationCode({
    code: "mock-code",
    codeVerifier: "mock-verifier",
    redirectURI: "http://localhost:5173/api/auth/callback/pocket-id",
  });

  const account = await provider.getUserInfo(tokens!);

  expect(provider.issuer).toBe(ISSUER);
  expect(account?.data).toMatchObject({ sub: "owner-sub" });
  expect(account?.user).toMatchObject({ name: "Mock Owner", emailVerified: true });
  expect(provider.accountSubject({ tokens: tokens!, profile: account!.data })).toBe("owner-sub");
});

it("verifies MCP access tokens against the mocked Pocket ID JWKS endpoint", async () => {
  const resourceUri = "http://localhost:5173/api/mcp";
  const mode = getMcpAuthMode({ OIDC_ISSUER: ISSUER, MCP_RESOURCE_URI: resourceUri }, false);
  const token = await signMockAccessToken({ audience: resourceUri });

  // Omit `keys` so `authenticateMcpRequest` fetches `${ISSUER}/.well-known/jwks.json` via
  // `createRemoteJWKSet` against the MSW mock.
  const auth = await authenticateMcpRequest(
    new Request(resourceUri, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    }),
    { mode },
  );

  expect(auth).not.toBeInstanceOf(Response);
  if (auth instanceof Response) return;
  expect(auth.clientId).toBe("mock-mcp-client");
  expect(auth.scopes).toEqual([MCP_READ_SCOPE, MCP_WRITE_SCOPE]);
  expect(auth.extra).toEqual({ sub: "owner-sub" });

  const { privateKey: foreignKey } = await generateKeyPair("ES256");
  const forged = await new SignJWT({
    sub: "owner-sub",
    client_id: "mock-mcp-client",
    scope: MCP_READ_SCOPE,
  })
    .setProtectedHeader({ alg: "ES256", typ: "at+jwt", kid: "mock-pocket-id-key-1" })
    .setIssuer(ISSUER)
    .setAudience(resourceUri)
    .setExpirationTime("10m")
    .sign(foreignKey);

  const rejected = await authenticateMcpRequest(
    new Request(resourceUri, {
      method: "POST",
      headers: { Authorization: `Bearer ${forged}` },
    }),
    { mode },
  );
  expect(rejected).toBeInstanceOf(Response);
  expect((rejected as Response).status).toBe(401);
});

it("sends a sign-in straight to the app's callback instead of Pocket ID", async () => {
  const response = await request(handle, "/api/auth/sign-in/social");

  expect(await response.json()).toEqual({
    url: `http://localhost:5173/api/auth/callback/pocket-id?code=mock-code&state=abc&iss=${encodeURIComponent(ISSUER)}`,
    redirect: true,
  });
  expect(response.headers.getSetCookie()).toEqual(["state=abc"]);
  expect(await (await request(handle, "/")).json()).toMatchObject({ url: AUTHORIZE_URL });
});

it("fails requests to services that are not mocked", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});

  await expect(fetch("https://example.com/")).rejects.toMatchObject({
    cause: { message: expect.stringContaining("[MSW]") },
  });
});

it("refuses to start against a database that is not a mock", () => {
  env.database = "/data/memories.sqlite";

  expect(() => withMockedServices(() => new Response())).toThrow(".data/mock.sqlite");
});

it("reviews the pile through OpenCode, respecting hidden themes and rejected additions", async () => {
  const cards = [
    card(1, "Winter", "River"),
    card(2, "Spring", "Birds"),
    card(3, "Summer", "Garden"),
  ];
  const context = { cards, relationshipDecisions: [], themes: [] };
  const [proposal] = await generateThemeReview(context, new AbortController());
  expect(proposal?.themeId).toBeNull();
  expect(proposal?.body).toContain("?memory=" + cards[0]?.id);
  const theme = {
    id: crypto.randomUUID(),
    title: "Seasons",
    body: "",
    updatedAt: 1,
    cardIds: [cards[0]!.id],
    excludedIds: [cards[1]!.id],
    pending: null,
  };
  const [update] = await generateThemeReview(
    { ...context, themes: [{ ...theme, status: "active" }] },
    new AbortController(),
  );
  expect(update).toMatchObject({ themeId: theme.id, cardIds: [cards[0]!.id, cards[2]!.id] });
  expect(
    await generateThemeReview(
      { ...context, themes: [{ ...theme, status: "hidden" }] },
      new AbortController(),
    ),
  ).toEqual([]);
});
