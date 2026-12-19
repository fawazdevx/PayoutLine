import { expect, spyOn, test } from "bun:test";
import { guardedCall } from "../src/api/handlers";

test("ISC-82: a context failure is logged with the operation name and hides internals", async () => {
  const spy = spyOn(console, "error").mockImplementation(() => {});
  const res = await guardedCall("listPayments", async () => {
    throw new Error("secret internal detail");
  });
  expect(res).toEqual({ ok: false, error: { code: "internal", message: "Something went wrong. The error was logged." } });
  expect(spy).toHaveBeenCalledTimes(1);
  expect(String(spy.mock.calls[0]?.[0])).toContain("listPayments");
  expect(JSON.stringify(res)).not.toContain("secret internal detail");
  spy.mockRestore();
});

test("ISC-82: a successful call passes through untouched", async () => {
  const res = await guardedCall("x", async () => ({ ok: true, data: 1 }));
  expect(res).toEqual({ ok: true, data: 1 });
});
