import test from "node:test";
import assert from "node:assert/strict";
import { incomeSchedule } from "../src/lib/incomeSchedule.ts";

const deposits = [{ date: "2026-11-15", amount: 8000 }, { date: "2026-12-15", amount: 8000 }];
test("duas entradas separadas e saldo começando em janeiro, sem duplicar o total da venda", () => {
  const rows = incomeSchedule(26000, deposits, "2027-01-31", 3);
  assert.deepEqual(rows.map(p => p.amount), [8000, 8000, 3333.34, 3333.33, 3333.33]);
  assert.deepEqual(rows.map(p => p.date), ["2026-11-15","2026-12-15","2027-01-31","2027-02-28","2027-03-31"]);
  assert.equal(rows.reduce((s,p) => s + Math.round(p.amount * 100), 0), 2600000);
});
test("aceita valores diferentes nas entradas e saldo em parcela única", () => {
  assert.deepEqual(incomeSchedule(100, [{date:"2026-11-01",amount:20}, {date:"2026-12-02",amount:30}], "2027-01-10", 1).map(x => x.amount), [20,30,50]);
});
test("recusa cronogramas inválidos", () => {
  for (const args of [[15000,deposits,"2027-01-01",1],[16000.01,deposits,"2027-01-01",2],
    [26000,deposits,"2026-11-01",2],[26000,deposits,"2027-02-31",2],
    [26000,deposits,"2027-01-01",2.5],[26000,[],"2027-01-01",2]]) {
    assert.throws(() => incomeSchedule(...args));
  }
});
