import { describe, expect, it } from "vitest";
import { moneyText, parseMoney } from "../src/shared/money";

describe("parseMoney", () => {
  it("reads amounts as minor units", () => {
    expect(parseMoney("1,200.50", "USD")).toBe(120050);
    expect(parseMoney("$ 1200", "USD")).toBe(120000);
    expect(parseMoney("1,5", "USD")).toBe(150);
    expect(parseMoney("1200", "JPY")).toBe(1200);
  });
  it("reads an empty text as 0", () => {
    expect(parseMoney("", "USD")).toBe(0);
    expect(parseMoney("   ", "USD")).toBe(0);
  });
  it("rejects text without a digit", () => {
    for (const text of ["TBD", "n/a", "$", "-", "about a lot"]) expect(parseMoney(text, "USD")).toBeNull();
  });
  it("rejects negative amounts", () => {
    expect(parseMoney("-5", "USD")).toBeNull();
  });
  it("gives back the text that it reads", () => {
    expect(parseMoney(moneyText(120050, "USD"), "USD")).toBe(120050);
  });
});
