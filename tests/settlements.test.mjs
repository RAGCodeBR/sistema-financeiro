import test from "node:test";
import assert from "node:assert/strict";
import { financialRows, recordPayment, remaining, reversePayment } from "../src/lib/settlements.ts";
import { filterFinanceEntries, summarizeEntries } from "../src/lib/financeExport.ts";

const today = "2026-12-21";
const entry = { id: "a", kind: "despesa", amount: 15000, date: "2026-12-30",
  status: "previsto", unit: "Consultoria", category: "Serviços", seriesId: "s", recurrence: "mensal" };
const pay = (item, amount, date = today, choice = "partial") =>
  recordPayment(item, amount, date, today, choice, "banco");

test("pagamento do Lauro: saldo na lista, baixa separada e nenhuma réplica na série", () => {
  const next = { ...entry, id: "b", date: "2027-01-30" };
  const updated = pay(entry, 5000);
  assert.equal(updated.amount, 15000);
  assert.equal(updated.status, "previsto");
  assert.equal(updated.discount, 0);
  const rows = financialRows([JSON.parse(JSON.stringify(updated)), next]);
  assert.deepEqual(rows.map(x => [x.amount, x.status, x.date]), [
    [10000, "previsto", entry.date], [5000, "realizado", today], [15000, "previsto", next.date],
  ]);
  assert.equal(rows[1].bankId, "banco");
  assert.equal(rows[0].source, rows[1].source);
  assert.equal(rows[2], next);
  const month = filterFinanceEntries(rows, { from: "2026-12-01", to: "2026-12-31" });
  assert.deepEqual(summarizeEntries(month), { receitas: 0, despesas: 15000, pago: 5000, aPagar: 10000, recebido: 0, aReceber: 0 });
  assert.equal(filterFinanceEntries(month, { view: "atrasadas", today: "2027-01-01" })[0].amount, 10000);
  assert.equal(filterFinanceEntries(month, { view: "pagas" })[0].amount, 5000);
});

test("centavos, pagamentos em meses diferentes, quitação e reversão individual", () => {
  let current = { ...entry, kind: "receita", amount: 100 };
  current = pay(current, 33.33, "2026-11-19");
  current = pay(current, 33.33, "2026-12-18");
  assert.equal(remaining(current.amount, current.settlements), 3334);
  current = pay(current, 33.34);
  const rows = financialRows([current]);
  assert.equal(current.status, "realizado");
  assert.equal(current.paidDate, today);
  assert.equal(rows.length, 3);
  assert.equal(summarizeEntries(rows).recebido, 100);
  assert.equal(summarizeEntries(rows.filter(x => x.date.startsWith("2026-12"))).recebido, 66.67);
  assert.equal(filterFinanceEntries(rows, {dateField: "vencimento", from: "2026-12-01"}).length, 3);
  assert.equal(filterFinanceEntries(rows, {dateField: "liquidacao", from: "2026-12-01"}).length, 2);
  assert.throws(() => pay(current, 1), /quitado/);
  const reverted = reversePayment(current, current.settlements[1].id);
  assert.equal(reverted.status, "previsto");
  assert.equal(reverted.paidDate, "");
  assert.equal(summarizeEntries(financialRows([reverted])).aReceber, 33.33);
  assert.equal(reverted.settlements.length, 2);
  assert.equal(reverted.settlement_version, 4);
});

test("não deduz intenção dos descontos antigos; distingue baixa parcial, desconto e juros", () => {
  const legacy = { ...entry, discount: 10000, paidDate: today };
  assert.equal(financialRows([legacy])[0], legacy);
  assert.throws(() => pay(legacy, 5000, today, ""), /diferença/);
  const full = pay(legacy, 5000, today, "discount");
  assert.equal(full.status, "realizado");
  assert.equal(full.discount, 10000);
  const partial = pay(legacy, 5000);
  assert.equal(partial.discount, 0);
  const discounted = pay(partial, 9000, today, "discount");
  assert.equal(discounted.discount, 1000);
  assert.equal(summarizeEntries(financialRows([discounted])).pago, 14000);
  const interest = pay(partial, 10200);
  assert.equal(interest.juros, 200);
  assert.equal(summarizeEntries(financialRows([interest])).pago, 15200);
  assert.equal(reversePayment(interest, interest.settlements[1].id).juros, 0);
  assert.equal(summarizeEntries(financialRows([reversePayment(partial, partial.settlements[0].id)])).aPagar, 15000);
});

test("bloqueia datas inválidas, pagamentos vazios e recebimento acima do saldo", () => {
  for (const date of ["", "2026-02-30", "2026-12-22"]) assert.throws(() => pay(entry, 1, date), /data/);
  for (const value of [0, -5, NaN, Infinity]) assert.throws(() => pay(entry, value), /valor/);
  assert.throws(() => pay({ ...entry, kind: "receita" }, 16000), /saldo/);
});
