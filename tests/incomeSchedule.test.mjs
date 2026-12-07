import test from "node:test";
import assert from "node:assert/strict";
import { incomeSchedule, planSale } from "../src/lib/incomeSchedule.ts";

const deposits = [{ date: "2026-11-15", amount: 8000 }, { date: "2026-12-15", amount: 8000 }];
test("duas entradas separadas e saldo começando em janeiro, sem duplicar o total da venda", () => {
  const rows = incomeSchedule(26000, deposits, "2027-01-31", 3);
  assert.deepEqual(rows.map(p => p.amount), [8000, 8000, 3333.34, 3333.33, 3333.33]);
  assert.deepEqual(rows.map(p => p.date), ["2026-11-15","2026-12-15","2027-01-31","2027-02-28","2027-03-31"]);
  assert.equal(rows.reduce((s,p) => s + Math.round(p.amount * 100), 0), 2600000);
});

const plan = (edits = {}, total = 5000, entries = 1, balance = 2) =>
  planSale(total, "2026-01-31", entries, balance, edits, "2026-12-07");
test("despesa: só a linha paga leva baixa, data e banco; saldo e vencimentos fecham o total", () => {
  const expense = edits => planSale(100, "2026-01-31", 1, 2, edits, "2026-12-07", "despesa");
  const {parts} = expense({"entry-1":{amount:"20",received:true,paidDate:"2026-02-01",bankId:"A"},
    "balance-1":{amount:"35",date:"2026-03-02",bankId:"B",paidDate:"2026-02-10"}});
  assert.deepEqual(parts.map(p=>[p.date,p.amount,p.status,p.paidDate,p.bankId]), [
    ["2026-01-31",20,"realizado","2026-02-01","A"],["2026-03-02",35,"previsto","",null],["2026-03-31",45,"previsto","",null]]);
  assert.match(expense({"entry-1":{received:true,paidDate:"2026-12-08"}}).error,/pagamento/);
  const short = expense({"entry-1":{amount:"20"},"balance-1":{amount:"20"},"balance-2":{amount:"40"}});
  assert.equal(short.parts, undefined);
  assert.equal(short.allocation.differenceCents,2000);
  assert.match(short.error,/despesa/);
});
test("sugere valores em centavos e vencimentos sem presumir recebimento", () => {
  const {parts} = plan();
  assert.deepEqual(parts.map(p=>p.amount), [1666.67,1666.67,1666.66]);
  assert.deepEqual(parts.map(p=>p.date), ["2026-01-31","2026-02-28","2026-03-31"]);
  assert.ok(parts.every(p => p.status === "previsto" && !p.paidDate));
});
test("preserva ajustes e permite receber apenas uma entrada posterior", () => {
  const edits = {"entry-1":{amount:"1500"}, "entry-2":{received:true,paidDate:"2026-03-04"},
    "balance-1":{date:"2026-04-10"}};
  const {parts} = plan(edits, 5000, 2, 1);
  assert.deepEqual(parts.map(p=>p.amount), [1500,1750,1750]);
  assert.equal(parts[2].date, "2026-04-10");
  assert.deepEqual(parts.map(p=>p.paidDate), ["","2026-03-04",""]);
  assert.deepEqual(parts.map(p=>p.status), ["previsto","realizado","previsto"]);
  assert.deepEqual(plan(edits, 6000, 2, 1).parts.map(p=>p.amount), [1500,2250,2250]);
});
test("mostra a diferença em centavos entre a venda e os valores efetivamente distribuídos", () => {
  const fixed = (last) => plan({"entry-1":{amount:"1500"}, "balance-1":{amount:"1500"}, "balance-2":{amount:last}});
  assert.deepEqual(fixed("1750").allocation, {distributedCents:475000, differenceCents:25000});
  assert.equal(fixed("2000.01").allocation.differenceCents, -1);
  assert.equal(fixed("").allocation.differenceCents, 200000);
  assert.equal(fixed("2000").allocation.differenceCents, 0);
  assert.equal(plan({"entry-1":{amount:"1500"}}).allocation.differenceCents, 0);
  assert.equal(plan({}, NaN).allocation, null);
});
test("permite distribuir todo o valor em entradas, sem saldo obrigatório", () => {
  const edits = {"entry-1":{amount:"1500"}, "entry-2":{amount:"1500"}};
  assert.deepEqual(plan(edits, 5000, 3, 0).parts.map(p=>p.amount), [1500,1500,2000]);
});
test("impede cronograma divergente ou baixa sem data válida; desmarcar limpa a baixa", () => {
  assert.equal(plan({"entry-1":{amount:"5001"}}).parts, undefined);
  assert.equal(plan({"entry-1":{amount:"10"}}, 100, 1, 0).parts, undefined);
  for (const paidDate of ["", "2027-01-01", "2026-02-30"])
    assert.equal(plan({"balance-2":{received:true,paidDate}}).parts, undefined);
  assert.equal(plan({"balance-1":{date:"2025-12-01"}}).parts, undefined);
  assert.equal(plan({"balance-2":{received:false,paidDate:"2026-04-10"}}).parts[2].paidDate, "");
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
