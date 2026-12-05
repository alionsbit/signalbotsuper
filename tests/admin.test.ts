import { describe, expect, it } from "vitest";
import { isAdminUser, parseAdminUserId } from "../src/admin.js";

describe("parseAdminUserId", () => {
  it("accepts numeric ids", () => {
    expect(parseAdminUserId("8674834278")).toBe("8674834278");
    expect(parseAdminUserId(" 42 ")).toBe("42");
  });

  it("returns undefined for empty", () => {
    expect(parseAdminUserId(undefined)).toBeUndefined();
    expect(parseAdminUserId("")).toBeUndefined();
    expect(parseAdminUserId("   ")).toBeUndefined();
  });

  it("rejects non-numeric", () => {
    expect(() => parseAdminUserId("abc")).toThrow(/ADMIN_USER_ID/);
  });
});

describe("isAdminUser", () => {
  it("matches only the configured id", () => {
    expect(isAdminUser(8674834278, "8674834278")).toBe(true);
    expect(isAdminUser("8674834278", "8674834278")).toBe(true);
    expect(isAdminUser(1, "8674834278")).toBe(false);
    expect(isAdminUser(8674834278, undefined)).toBe(false);
    expect(isAdminUser(undefined, "8674834278")).toBe(false);
  });
});
