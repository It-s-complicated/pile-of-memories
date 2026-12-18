import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { expect, it, vi } from "vite-plus/test";
import { approveSignIn, pocketIdHandlers } from "../../mocks/pocket-id";
import { connect, openDatabase } from "./db/migrate";

vi.mock("$app/env/private", () => ({
  APPROVED_OIDC_SUB: "owner",
  BETTER_AUTH_SECRET: "mock-only-secret-never-used-outside-tests",
  BETTER_AUTH_URL: "http://localhost:5173",
  OIDC_CLIENT_ID: "mock",
  OIDC_CLIENT_SECRET: "test-only",
  OIDC_ISSUER: "https://auth.pile-of-memories.test",
}));
vi.mock("$app/env", () => ({ building: false }));
vi.mock("./db/client", () => ({ database: () => ({ auth: client }) }));
let client: ReturnType<typeof connect>;

it("retains the owner's identity, rejects an unapproved link and invalidates the signed-out session", async ({
  onTestFinished,
}) => {
  const folder = mkdtempSync(join(tmpdir(), "memories-auth-"));
  const path = join(folder, "auth.sqlite");
  const board = openDatabase(path, true);
  client = connect(path);
  const server = setupServer(...pocketIdHandlers);
  server.listen({ onUnhandledFrame: "error" });
  onTestFinished(() => {
    server.close();
    client.close();
    board.close();
    rmSync(folder, { recursive: true });
  });
  const { auth, isApprovedUser } = await import("./auth");
  const origin = "http://localhost:5173";
  const cookie = (response: Response) =>
    response.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");
  async function login() {
    const signIn = await approveSignIn(
      await auth.handler(
        new Request(origin + "/api/auth/sign-in/social", {
          method: "POST",
          headers: { origin, "content-type": "application/json" },
          body: JSON.stringify({ provider: "pocket-id", callbackURL: "/" }),
        }),
      ),
    );
    const { url } = await signIn.json();
    const response = await auth.handler(new Request(url, { headers: { cookie: cookie(signIn) } }));
    return new Headers({ cookie: cookie(response) });
  }
  const headers = await login();
  const first = await auth.api.getSession({ headers });
  expect(first?.user.name).toBe("Mock Owner");
  expect(await isApprovedUser(first!.user.id)).toBe(true);
  await auth.api.signOut({ headers });
  expect(await auth.api.getSession({ headers })).toBeNull();
  const again = await auth.api.getSession({ headers: await login() });
  expect(again?.user.id).toBe(first!.user.id);
  server.use(
    http.get("https://auth.pile-of-memories.test/api/oidc/userinfo", () =>
      HttpResponse.json({
        sub: "not-approved",
        name: "Other",
        email: first!.user.email,
        email_verified: true,
      }),
    ),
  );
  const denied = await login();
  expect(await auth.api.getSession({ headers: denied })).toBeNull();
});
