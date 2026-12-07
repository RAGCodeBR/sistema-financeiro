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

export type SaleEdit = { amount?: string; date?: string; received?: boolean; paidDate?: string; bankId?: string };
export type SalePart = Payment & { label: string; status: "previsto" | "realizado"; paidDate: string; bankId?: string | null };

// Keep explicit values; only untouched rows share the remainder, in whole cents.
export function planSale(total: number, firstDate: string, upfront: number, installments: number,
  edits: Record<string, SaleEdit>, today: string, kind: "receita" | "despesa" = "receita") {
  const operation = kind === "despesa" ? "despesa" : "venda";
  const cents = Math.round(total * 100);
  const validTotal = Number.isSafeInteger(cents) && cents > 0;
  const validCounts = Number.isInteger(upfront) && upfront >= 1 && upfront <= 120 &&
    Number.isInteger(installments) && installments >= 0 && installments <= 120;
  const rows = Array.from({length: validCounts ? upfront + installments : 0}, (_, i) => {
    const entry = i < upfront;
    const n = entry ? i + 1 : i - upfront + 1;
    const key = (entry ? "entry-" : "balance-") + n;
    const edit = edits[key] ?? {};
    return { key, label: entry ? `Entrada ${n}/${upfront}` : `Saldo ${n}/${installments}`,
      date: edit.date ?? (validDate(firstDate) ? addMonthsClamped(firstDate, i) : ""),
      edit, received: !!edit.received, paidDate: edit.received ? edit.paidDate ?? "" : "" };
  });
  const fixed = rows.reduce((sum, r) => sum + (Math.round(Number(r.edit.amount) * 100) || 0), 0);
  const unlocked = rows.filter(r => r.edit.amount === undefined).length;
  const remaining = Math.max(0, (validTotal ? cents : 0) - fixed);
  let index = 0;
  const schedule = rows.map(r => ({...r, amount: r.edit.amount ?? (validTotal
    ? String((Math.floor(remaining / unlocked) + Number(index++ < remaining % unlocked)) / 100) : "")}));
  const sum = schedule.reduce((s, r) => s + Math.round(Number(r.amount) * 100), 0);
  const error = !validTotal ? `Informe o valor total da ${operation}.` :
    !validCounts ? "Informe de 1 a 120 entradas e de 0 a 120 parcelas do saldo." :
    schedule.some((r,i) => !validDate(r.date) || (i > 0 && r.date < schedule[i-1].date)) ? "Confira os vencimentos: as datas devem estar em ordem." :
    schedule.some(r => !Number.isSafeInteger(Math.round(Number(r.amount) * 100)) || Number(r.amount) <= 0) ? "Cada vencimento precisa ter um valor positivo. Confira a divisão do total." :
    sum !== cents ? `A soma dos vencimentos precisa ser igual ao valor total da ${operation}.` :
    schedule.some(r => r.received && (!validDate(r.paidDate) || r.paidDate > today)) ? `Informe a data efetiva de cada ${kind === "despesa" ? "pagamento" : "recebimento"}, até hoje.` : "";
  const parts: SalePart[] | undefined = error ? undefined : schedule.map(r => ({
    amount: Number(r.amount), date: r.date, label: r.label,
    paidDate: r.paidDate, status: r.received ? "realizado" : "previsto",
    ...(kind === "despesa" ? {bankId: r.received ? r.edit.bankId || null : null} : {}),
  }));
  const allocation = validTotal && validCounts && Number.isSafeInteger(sum)
    ? { distributedCents: sum, differenceCents: cents - sum }
    : null;
  return { schedule, parts, error, allocation };
}
