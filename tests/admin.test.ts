import { describe, expect, it } from "vitest";
import { isAdminUser, parseAdminUserId, parseAdminUserIds } from "../src/admin.js";

describe("parseAdminUserIds", () => {
  it("accepts single and list ids", () => {
    expect(parseAdminUserIds("8674834278")).toEqual(["8674834278"]);
    expect(parseAdminUserIds("6722858130,8674834278")).toEqual([
      "6722858130",
      "8674834278",
    ]);
    expect(parseAdminUserIds(" 6722858130 ; 8674834278 ")).toEqual([
      "6722858130",
      "8674834278",
    ]);
  });

  it("returns empty for blank", () => {
    expect(parseAdminUserIds(undefined)).toEqual([]);
    expect(parseAdminUserIds("")).toEqual([]);
    expect(parseAdminUserIds("   ")).toEqual([]);
  });

  it("rejects non-numeric", () => {
    expect(() => parseAdminUserIds("abc")).toThrow(/ADMIN_USER_ID/);
  });
});

describe("parseAdminUserId", () => {
  it("returns first id", () => {
    expect(parseAdminUserId("8674834278")).toBe("8674834278");
    expect(parseAdminUserId("6722858130,8674834278")).toBe("6722858130");
  });
});

describe("isAdminUser", () => {
  it("matches any configured id", () => {
    const ids = ["6722858130", "8674834278"];
    expect(isAdminUser(6722858130, ids)).toBe(true);
    expect(isAdminUser("8674834278", ids)).toBe(true);
    expect(isAdminUser(1, ids)).toBe(false);
    expect(isAdminUser(6722858130, undefined)).toBe(false);
    expect(isAdminUser(undefined, ids)).toBe(false);
    expect(isAdminUser(8674834278, "8674834278")).toBe(true);
  });
});
