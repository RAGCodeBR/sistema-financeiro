import { addMonthsClamped } from "./seriesDates.ts";

type Payment = { date: string; amount: number };
function validDate(value: string) {
  const time = Date.parse(value + "T12:00:00Z");
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(time) &&
    new Date(time).toISOString().slice(0, 10) === value;
}

export function incomeSchedule(total: number, deposits: Payment[], firstDue: string, count: number) {
  const cents = Math.round(total * 100);
  if (!Number.isSafeInteger(cents) || cents <= 0) throw new Error("Informe o valor total da venda.");
  if (!deposits.length || deposits.some((p, i) => !validDate(p.date) ||
    (i > 0 && p.date < deposits[i - 1].date) || !Number.isSafeInteger(Math.round(p.amount * 100)) ||
    Math.round(p.amount * 100) <= 0)) throw new Error("Informe valores positivos e datas em ordem para as entradas.");
  if (!validDate(firstDue) || firstDue < deposits[deposits.length - 1].date)
    throw new Error("A primeira parcela do saldo não pode vencer antes da última entrada.");
  const balance = cents - deposits.reduce((s, p) => s + Math.round(p.amount * 100), 0);
  if (balance <= 0) throw new Error("As entradas devem deixar um saldo para parcelar.");
  if (!Number.isInteger(count) || count < 1 || count > 120 || balance < count)
    throw new Error("Escolha de 1 a 120 parcelas, com pelo menos R$ 0,01 em cada.");
  return [
    ...deposits.map((p, i) => ({ ...p, label: `Entrada ${i + 1}/${deposits.length}` })),
    ...Array.from({ length: count }, (_, i) => ({
      date: addMonthsClamped(firstDue, i),
      amount: (Math.floor(balance / count) + Number(i < balance % count)) / 100,
      label: `Saldo ${i + 1}/${count}`,
    })),
  ];
}
