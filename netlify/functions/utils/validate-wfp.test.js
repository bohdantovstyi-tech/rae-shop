import { describe, expect, it } from "vitest";
import { validateWfpPayload } from "./validate-wfp.js";

// Базовий валідний payload: 100.00 × 2 = 200.00
const validPayload = () => ({
  orderDate: 1700000000,
  amount: "200.00",
  currency: "UAH",
  productName: ["Aria, Oak, Black, 45x60 CM"],
  productPrice: ["100.00"],
  productCount: ["2"],
});

describe("validateWfpPayload", () => {
  it("не знаходить помилок у коректному payload", () => {
    expect(validateWfpPayload(validPayload())).toEqual([]);
  });

  it("відхиляє нульовий і нечисловий amount", () => {
    expect(validateWfpPayload({ ...validPayload(), amount: "0" }))
      .toContain("amount must be a positive number");
    expect(validateWfpPayload({ ...validPayload(), amount: "abc" }))
      .toContain("amount must be a positive number");
  });

  it("відхиляє невідому валюту й перелічує дозволені", () => {
    expect(validateWfpPayload({ ...validPayload(), currency: "PLN" }))
      .toContain("currency must be one of: UAH");
  });

  it("приймає лише UAH: USD і EUR з тією ж сумою відхиляються", () => {
    expect(validateWfpPayload({ ...validPayload(), currency: "UAH" })).toEqual([]);
    // USD шле старий app.js з кешу: тиха заміна на UAH дала б оплату в ~40 разів меншу
    for (const currency of ["USD", "EUR", "uah", "", undefined]) {
      expect(validateWfpPayload({ ...validPayload(), currency }))
        .toContain("currency must be one of: UAH");
    }
  });

  it("відхиляє відʼємну ціну із зазначенням індексу", () => {
    const errors = validateWfpPayload({ ...validPayload(), amount: "10", productPrice: ["-5"], productCount: ["1"] });
    expect(errors).toContain("productPrice[0] must be a positive number");
  });

  it("вимагає, щоб кількість була цілим додатним числом", () => {
    expect(validateWfpPayload({ ...validPayload(), productCount: ["1.5"] }))
      .toContain("productCount[0] must be a positive integer");
    expect(validateWfpPayload({ ...validPayload(), productCount: ["0"] }))
      .toContain("productCount[0] must be a positive integer");
  });

  it("ловить розходження amount із сумою позицій", () => {
    expect(validateWfpPayload({ ...validPayload(), amount: "999" }))
      .toEqual(["amount does not match sum(productPrice × productCount)"]);
  });

  it("пропускає розбіжність у межах порогу 0.01", () => {
    // 200.005 vs 200.00 — різниця 0.005, менша за поріг
    expect(validateWfpPayload({ ...validPayload(), amount: "200.005" })).toEqual([]);
  });

  it("порожні масиви товарів дають розходження суми (pricesSum = 0)", () => {
    // Зафіксовано як поточна поведінка: окремої помилки "кошик порожній" немає,
    // порожній кошик відсікається розбіжністю amount із нульовою сумою позицій.
    expect(validateWfpPayload({ orderDate: 1700000000, amount: "100", currency: "UAH", productPrice: [], productCount: [] }))
      .toEqual(["amount does not match sum(productPrice × productCount)"]);
  });

  it("відхиляє \";\" у productName (зсув полів у рядку підпису)", () => {
    expect(validateWfpPayload({ ...validPayload(), productName: ["Approved;1"] }))
      .toContain('productName[0] must not contain ";"');
  });

  it("відхиляє порожню назву товару", () => {
    expect(validateWfpPayload({ ...validPayload(), productName: ["  "] }))
      .toContain("productName[0] must be a non-empty string");
  });

  it("orderDate — лише unix-секунди", () => {
    for (const orderDate of ["1700000000;x", "abc", "", undefined, "-1"]) {
      expect(validateWfpPayload({ ...validPayload(), orderDate }))
        .toContain("orderDate must be unix seconds");
    }
    expect(validateWfpPayload({ ...validPayload(), orderDate: "1700000000" })).toEqual([]);
  });
});
