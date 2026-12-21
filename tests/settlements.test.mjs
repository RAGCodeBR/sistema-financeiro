import test from "node:test";
import assert from "node:assert/strict";
import { correctPaymentDates, financialRows, recordPayment, remaining, reversePayment, SettlementConflict } from "../src/lib/settlements.ts";
import { filterFinanceEntries, summarizeEntries } from "../src/lib/financeExport.ts";

const today = "2026-12-21";
const entry = { id: "a", kind: "despesa", amount: 15000, date: "2026-12-30",
  status: "previsto", unit: "Consultoria", category: "Serviços", seriesId: "s", recurrence: "mensal" };
const pay = (item, amount, date = today, choice = "partial") =>
  recordPayment(item, amount, date, today, choice, "banco");

for (const kind of ["despesa", "receita"]) {
  test(kind + ": só o saldo passa para janeiro, sem deslocar a série ou a baixa", () => {
    const first = { ...entry, kind };
    const next = { ...first, id: "b", date: "2027-01-30" };
    const item = recordPayment(first, 5000, today, today, "partial", "banco", "2027-01-05");
    const change = { id: item.settlements[0].id, date: "2026-12-19" };
    const corrected = correctPaymentDates(item, change, today);
    assert.equal(corrected.date, first.date);
    assert.deepEqual(corrected.settlements, [{ ...item.settlements[0], ...change }]);
    assert.equal(correctPaymentDates(corrected, change, today), corrected);
    const rows = financialRows([JSON.parse(JSON.stringify(corrected)), next]);
    assert.deepEqual(rows.map(r => [r.date, r.amount, r.status]), [
      ["2027-01-05", 10000, "previsto"], ["2026-12-19", 5000, "realizado"], [next.date, 15000, "previsto"],
    ]);
    assert.equal(rows[1].dueDate, first.date);
    const dec = summarizeEntries(filterFinanceEntries(rows, { to: "2026-12-31" }));
    assert.equal(dec[kind === "despesa" ? "pago" : "recebido"], 5000);
    assert.equal(dec.aPagar + dec.aReceber, 0);
    const late = today => filterFinanceEntries(rows, { view: "atrasadas", today });
    assert.deepEqual(late("2027-01-05"), []);
    assert.deepEqual(late("2027-01-06"), [rows[0]]);
    const second = pay(corrected, 2000);
    assert.equal(financialRows([second])[0].date, "2027-01-05");
    assert.equal(financialRows([second])[2].dueDate, "2027-01-05");
    const reverted = reversePayment(second, second.settlements[1].id);
    assert.equal(financialRows([reversePayment(reverted, change.id)])[0].date, first.date);
  });
}

test("permite manter um vencimento atrasado, mas valida o novo e impede reagendar uma quitação", () => {
  const late = { ...entry, date: "2026-12-01" };
  assert.equal(financialRows([pay(late, 5000)])[0].date, late.date);
  for (const due of ["", "2026-12-20", "2027-02-29"])
    assert.throws(() => recordPayment(late, 5000, today, today, "partial", null, due), /vencimento/);
  for (const [amount, choice] of [[15000, "partial"], [5000, "discount"]])
    assert.throws(() => recordPayment(entry, amount, today, today, choice, null, entry.date), /saldo em aberto/);
  assert.throws(() => correctPaymentDates(late, { id: "antiga", date: today }, today), SettlementConflict);
});

test("corrigir uma baixa quitada recalcula a data final, sem abrir saldo", () => {
  const first = pay(entry, 5000, "2026-12-18");
  const full = pay(first, 10000);
  const edit = { id: full.settlements[1].id, date: "2026-12-15" };
  const changed = correctPaymentDates(full, edit, today);
  assert.equal(changed.paidDate, "2026-12-18");
  assert.equal(changed.status, "realizado");
  assert.equal(summarizeEntries(financialRows([changed])).pago, entry.amount);
  assert.throws(() => correctPaymentDates(full, { ...edit, nextDueDate: entry.date }, today), /última baixa/);
});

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
