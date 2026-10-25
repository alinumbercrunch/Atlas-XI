import { envNumber } from "./env.js";

describe("envNumber", () => {
  it("returns the fallback when unset or empty", () => {
    expect(envNumber("X", 7, { env: {} })).toBe(7);
    expect(envNumber("X", Infinity, { env: { X: "" } })).toBe(Infinity);
  });

  it("parses valid numbers", () => {
    expect(envNumber("X", 7, { env: { X: "20" } })).toBe(20);
    expect(envNumber("X", 7, { env: { X: "0" } })).toBe(0);
    expect(envNumber("X", 7, { env: { X: "1.5" } })).toBe(1.5);
  });

  it("fails loudly on garbage or negatives instead of yielding NaN", () => {
    expect(() => envNumber("LIMIT", 7, { env: { LIMIT: "abc" } })).toThrow(/Invalid LIMIT="abc"/);
    expect(() => envNumber("LIMIT", 7, { env: { LIMIT: "-5" } })).toThrow(/non-negative/);
    expect(() => envNumber("LIMIT", 7, { env: { LIMIT: "Infinity" } })).toThrow();
  });
});
