import { describe, expect, it } from "vite-plus/test";
import { isApprovedAccount } from "./auth-policy";

describe("account admission", () => {
  it("allows only the configured Pocket ID subject", () => {
    expect(isApprovedAccount("pocket-id", "user-1", "user-1")).toBe(true);
    expect(isApprovedAccount("pocket-id", "user-2", "user-1")).toBe(false);
    expect(isApprovedAccount("github", "user-1", "user-1")).toBe(false);
    expect(isApprovedAccount("pocket-id", "user-1", undefined)).toBe(false);
    expect(isApprovedAccount("pocket-id", "user-1", "")).toBe(false);
  });
});
