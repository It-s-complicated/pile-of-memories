import { building } from "$app/env";
import { database } from "#lib/server/db/client.js";
import { startCaptureWorker } from "#lib/server/capture-worker.js";
import { startEmbeddingWorker } from "#lib/server/embedding-worker.js";
import type { Handle, ServerInit } from "@sveltejs/kit/hooks";
import { svelteKitHandler } from "better-auth/svelte-kit";
import {
  PROTECTED_RESOURCE_METADATA_PATHS,
  protectedResourceMetadataResponse,
} from "#lib/server/mcp-auth.js";

// adapter-node initializes the server at process startup, independent of requests.
export const init: ServerInit = () => {
  if (!building) {
    const { path } = database();
    startCaptureWorker();
    startEmbeddingWorker(path);
  }
};

const boardHandle: Handle = async ({ event, resolve }) => {
  event.locals.session = null;
  event.locals.user = null;

  if (PROTECTED_RESOURCE_METADATA_PATHS.has(event.url.pathname)) {
    return protectedResourceMetadataResponse(event.request);
  }

  // `/api/mcp` uses OAuth 2.1 Bearer tokens exclusively and never honors browser cookies.
  if (event.url.pathname === "/api/mcp") {
    return resolve(event);
  }

  if (!building) {
    const session = await auth.api.getSession({ headers: event.request.headers });
    if (session && (await isApprovedUser(session.user.id))) {
      event.locals.session = session.session;
      event.locals.user = session.user;
    }
  }

  return svelteKitHandler({ event, resolve, auth, building });
};

// `vp run dev:mock` answers Pocket ID, OpenCode and TypeSafe locally. The app is otherwise unaware
// of it: everything mock-related lives in src/mocks and is left out of production builds.
export const handle: Handle =
  import.meta.env.MODE === "mock"
    ? (await import("./mocks/server.js")).withMockedServices(boardHandle)
    : boardHandle;

// Better Auth starts OIDC discovery on import. Install mock interception first.
const { auth, isApprovedUser } = await import("#lib/server/auth.js");
