/** Um lançamento continua sendo uma única linha no banco, mesmo após várias baixas. */
export type Payment = {
  id: string;
  date: string;
  cents: number;
  // Diferença na quitação: juros são positivos, desconto é negativo.
  adjustment: number;
  bankId?: string | null;
};
export type SettlementFields = {
  settlements?: Payment[];
  settlement_version?: number;
  status: "previsto" | "realizado";
  paidDate?: string;
  juros?: number;
  discount?: number;
  bankId?: string | null;
};
type Title = SettlementFields & { amount: number; kind: "despesa" | "receita" };
export type Difference = "partial" | "discount" | "";
export const cents = (value: number) => Math.round(value * 100);
export const principal = (p: Payment) => p.cents - p.adjustment;
export const remaining = (amount: number, payments: Payment[] = []) =>
  cents(amount) - payments.reduce((total, p) => total + principal(p), 0);

export function paymentPreview(balance: number, value: number, difference: Difference) {
  const paid = cents(value);
  const adjustment = paid > balance || difference === "discount" ? paid - balance : 0;
  return { cents: paid, adjustment, left: balance - paid + adjustment };
}

function withHistory<T extends Title>(entry: T, payments: Payment[]): T {
  const left = remaining(entry.amount, payments);
  if (left < 0) throw new Error("O pagamento ultrapassa o saldo em aberto.");
  const lastDate = payments.map(p => p.date).sort().at(-1);
  return {
    ...entry, settlements: payments,
    settlement_version: (entry.settlement_version ?? 0) + 1,
    status: left === 0 ? "realizado" : "previsto",
    paidDate: left === 0 ? lastDate : "",
    juros: payments.reduce((sum, p) => sum + Math.max(0, p.adjustment), 0) / 100,
    discount: payments.reduce((sum, p) => sum + Math.max(0, -p.adjustment), 0) / 100,
  };
}

export function recordPayment<T extends Title>(
  entry: T, value: number, date: string, today: string, difference: Difference,
  bankId?: string | null,
): T {
  const balance = remaining(entry.amount, entry.settlements);
  if (entry.status !== "previsto" || balance <= 0) throw new Error("Este lançamento já foi quitado.");
  const { cents: paid, adjustment, left } = paymentPreview(balance, value, difference);
  if (!Number.isSafeInteger(paid) || paid <= 0 || !Number.isSafeInteger(balance))
    throw new Error("Informe um valor maior que zero.");
  if (!/^\d{4}-\d\d-\d\d$/.test(date) || date > today ||
      !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date)
    throw new Error("Informe a data efetiva da baixa, até hoje.");
  if (paid < balance && !difference)
    throw new Error("Escolha se a diferença ficará em aberto ou será um desconto.");
  if (entry.kind === "receita" && adjustment !== 0)
    throw new Error("O recebimento não pode ultrapassar o saldo em aberto nem aplicar desconto.");
  // Uma baixa integral avulsa mantém o formato usado pelos lançamentos antigos.
  if (!entry.settlements?.length && left === 0) {
    return {
      ...entry, status: "realizado", paidDate: date, bankId: bankId || null,
      juros: Math.max(0, adjustment) / 100, discount: Math.max(0, -adjustment) / 100,
    };
  }
  return withHistory(entry, [...(entry.settlements || []), {
    id: crypto.randomUUID(), cents: paid, date, adjustment, bankId: bankId || null,
  }]);
}

export function reversePayment<T extends Title>(entry: T, paymentId: string): T {
  const previous = entry.settlements || [];
  if (!previous.some(p => p.id === paymentId)) throw new Error("Baixa não encontrada. Atualize a página.");
  return withHistory(entry, previous.filter(p => p.id !== paymentId));
}

/** Projeção de leitura: o saldo usa o vencimento; cada baixa usa a data em que ocorreu.
 * Nunca persistir ou editar as linhas projetadas, apenas o título original (source). */
export function financialRows<T extends Title & { id: string; date: string }>(entries: T[]) {
  const rows: (T & { source?: T; payment?: Payment; dueDate?: string })[] = [];
  for (const entry of entries) {
    if (!entry.settlements?.length) {
      rows.push(entry);
      continue;
    }
    const left = remaining(entry.amount, entry.settlements);
    if (left > 0) rows.push({
      ...entry, source: entry, amount: left / 100, status: "previsto",
      paidDate: "", juros: 0, discount: 0,
    });
    for (const p of entry.settlements) {
      rows.push({
        ...entry, source: entry, payment: p, id: entry.id + ":" + p.id,
        status: "realizado", amount: principal(p) / 100, dueDate: entry.date,
        date: p.date, paidDate: p.date, bankId: p.bankId,
        juros: Math.max(0, p.adjustment) / 100, discount: Math.max(0, -p.adjustment) / 100,
      });
    }
  }
  return rows;
}
