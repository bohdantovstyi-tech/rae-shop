import { describe, it, expect, vi } from "vitest";
import {
  buildOrderRecord,
  getOrderItems,
  isExpired,
  saveOrderWithUniqueReference,
  ORDER_TTL_MS,
} from "./order-store.js";

// Блоби в юніт-тестах не потрібні: імітуємо store, щоб перевірити логіку повтору номера
const fakeStore = { setJSON: vi.fn() };
vi.mock("@netlify/blobs", () => ({
  connectLambda: vi.fn(),
  getStore: () => fakeStore,
}));

// Назви вже з конфігураціями — так їх склеює composeProductName у public/app.js
const wfp = {
  orderReference: "RAE_12345678",
  amount: "1250.00",
  currency: "USD",
  productName: ["Столик Ola — Колір: Graphite, Матеріал: Oak, Висота: 45, Радіус: 30", "Столик Mono"],
  productCount: ["1", "2"],
  productPrice: ["450.00", "400.00"],
};

describe("buildOrderRecord", () => {
  it("зберігає товари з конфігураціями, суму і час створення зі статусом pending", () => {
    expect(buildOrderRecord(wfp, 1000)).toEqual({
      status: "pending",
      productName: wfp.productName,
      productCount: ["1", "2"],
      productPrice: ["450.00", "400.00"],
      amount: "1250.00",
      currency: "USD",
      createdAt: 1000,
    });
  });

  it("приводить числа до рядків", () => {
    const record = buildOrderRecord({ ...wfp, amount: 1250, productCount: [1, 2], productPrice: [450, 400] }, 1);
    expect(record.amount).toBe("1250");
    expect(record.productCount).toEqual(["1", "2"]);
    expect(record.productPrice).toEqual(["450", "400"]);
  });
});

describe("getOrderItems", () => {
  it("збирає товари в однаковому порядку з усіх масивів", () => {
    expect(getOrderItems(buildOrderRecord(wfp))).toEqual([
      { name: wfp.productName[0], count: "1", price: "450.00" },
      { name: "Столик Mono", count: "2", price: "400.00" },
    ]);
  });

  it("порожній масив для відсутнього запису чи позначки sent", () => {
    expect(getOrderItems(null)).toEqual([]);
    expect(getOrderItems({ status: "sent", sentAt: 1 })).toEqual([]);
  });
});

describe("isExpired", () => {
  it("старше TTL або без дати — прострочено", () => {
    const now = 10 * ORDER_TTL_MS;
    expect(isExpired(now - ORDER_TTL_MS - 1, now)).toBe(true);
    expect(isExpired(now - 1000, now)).toBe(false);
    expect(isExpired(undefined, now)).toBe(true);
  });
});

describe("saveOrderWithUniqueReference", () => {
  it("при збігу номера (onlyIfNew не записав) генерує новий", async () => {
    fakeStore.setJSON.mockReset();
    fakeStore.setJSON
      .mockResolvedValueOnce({ modified: false })
      .mockResolvedValueOnce({ modified: true });
    const generate = vi.fn().mockReturnValueOnce("RAE_11111111").mockReturnValueOnce("RAE_22222222");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const orderReference = await saveOrderWithUniqueReference({}, wfp, generate);

    expect(orderReference).toBe("RAE_22222222");
    expect(fakeStore.setJSON).toHaveBeenCalledTimes(2);
    expect(fakeStore.setJSON.mock.calls[1][2]).toMatchObject({ onlyIfNew: true });
    warn.mockRestore();
  });

  it("кидає помилку, якщо всі спроби збіглися", async () => {
    fakeStore.setJSON.mockReset();
    fakeStore.setJSON.mockResolvedValue({ modified: false });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await expect(saveOrderWithUniqueReference({}, wfp, () => "RAE_11111111")).rejects.toThrow(/unique orderReference/);
    warn.mockRestore();
  });
});
