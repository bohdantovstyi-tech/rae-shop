import { describe, expect, it } from "vitest";
import {
  ORDER_REFERENCE_DIGITS,
  ORDER_REFERENCE_PREFIX,
  generateOrderReference,
} from "./order-reference.js";

describe("generateOrderReference", () => {
  it("формат за замовчуванням: RAE_ + 8 цифр", () => {
    expect(ORDER_REFERENCE_PREFIX).toBe("RAE");
    expect(ORDER_REFERENCE_DIGITS).toBe(8);
    for (let i = 0; i < 200; i += 1) {
      expect(generateOrderReference()).toMatch(/^RAE_[1-9]\d{7}$/);
    }
  });

  it("поважає власний префікс і кількість цифр", () => {
    expect(generateOrderReference("TEST", 4)).toMatch(/^TEST_[1-9]\d{3}$/);
  });

  it("генерує різні номери", () => {
    const refs = new Set(Array.from({ length: 50 }, () => generateOrderReference()));
    expect(refs.size).toBeGreaterThan(45);
  });
});
