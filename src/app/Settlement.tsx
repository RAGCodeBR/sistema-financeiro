import { useState, type FormEvent } from "react";
import { CurrencyInput, fmt, parseMoney } from "./shared";
import {
  paymentPreview, recordPayment, remaining, reversePayment,
  type Difference, type Payment, type SettlementFields,
} from "../lib/settlements";

type Bank = { id: string; name: string };
type Title = SettlementFields & {
  amount: number; kind: "receita" | "despesa"; description: string; date: string;
};
const day = (date: string) => date.split("-").reverse().join("/");

export function PaymentHistory({ entry, banks }: { entry: Title; banks: Bank[] }) {
  if (!entry.settlements?.length) return null;
  const paid = entry.settlements.reduce((sum, p) => sum + p.cents, 0);
  return (
    <section className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700">
      <div className="flex justify-between font-semibold">
        <span>Histórico de baixas</span>
        <span>Original: {fmt(entry.amount)}</span>
      </div>
      <ul className="my-2 max-h-32 divide-y overflow-y-auto">
        {entry.settlements.map(p => (
          <li key={p.id} className="flex justify-between gap-3 py-1.5 tabular-nums">
            <span>{day(p.date)} {banks.find(b => b.id === p.bankId)?.name}
              {p.adjustment !== 0 && <span className="block text-slate-500">{p.adjustment > 0 ? "Juros" : "Desconto"}: {fmt(Math.abs(p.adjustment) / 100)}</span>}
            </span>
            <strong>{fmt(p.cents / 100)}</strong>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap justify-between gap-2 border-t pt-2 font-semibold">
        <span className="text-emerald-700">{entry.kind === "despesa" ? "Pago" : "Recebido"}: {fmt(paid / 100)}</span>
        <span>Em aberto: {fmt(remaining(entry.amount, entry.settlements) / 100)}</span>
      </div>
    </section>
  );
}

type Fields = {
  expense: boolean; balance: number; value: string; setValue: (v: string) => void;
  date: string; setDate: (v: string) => void; today: string;
  difference: Difference; setDifference: (v: Difference) => void;
  optional?: boolean;
};
export function PaymentFields({ expense, balance, value, setValue, date, setDate, today, difference, setDifference, optional }: Fields) {
  const preview = paymentPreview(balance, parseMoney(value), difference);
  const valid = Number.isSafeInteger(preview.cents) && preview.cents > 0 && balance > 0;
  const smaller = valid && preview.cents < balance;
  return (
    <>
      <label className="block text-xs font-medium">
        {expense ? "Valor pago" : "Valor recebido"} nesta baixa
        <CurrencyInput value={value} onChange={v => {
          setValue(v);
          setDifference("partial");
        }} required={!optional} placeholder={optional ? "Opcional" : "0,00"} />
      </label>
      <label className="block text-xs font-medium">
        Data {expense ? "do pagamento" : "do recebimento"}
        <input type="date" required={!optional || !!value} max={today}
          value={date} onChange={event => setDate(event.target.value)}
          className="mt-1.5 block w-full rounded-xl border bg-gray-50 p-3 text-sm font-normal" />
      </label>
      {smaller && expense && (
        <fieldset className="col-span-full rounded-xl border border-blue-100 bg-blue-50/60 p-3 text-xs text-slate-800">
          <legend className="px-1 font-medium">Diferença de {fmt((balance - preview.cents) / 100)}</legend>
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            <label className="flex items-center gap-2"><input type="radio" name="difference" required
              checked={difference === "partial"} onChange={() => setDifference("partial")} /> Manter em aberto</label>
            <label className="flex items-center gap-2"><input type="radio" name="difference" required
              checked={difference === "discount"} onChange={() => setDifference("discount")} /> Quitar com desconto</label>
          </div>
        </fieldset>
      )}
      {valid && <p role="status" className="col-span-full text-sm font-semibold text-blue-800">
        {smaller && !difference ? "Confirme o destino da diferença antes de salvar."
          : preview.adjustment > 0 ? (expense ? "Quitação com juros de " + fmt(preview.adjustment / 100) : "O valor recebido ultrapassa o saldo.")
          : preview.adjustment < 0 ? "Quitação com desconto de " + fmt(-preview.adjustment / 100)
          : preview.left ? (expense ? "Pagamento parcial · A pagar: " : "Recebimento parcial · A receber: ") + fmt(preview.left / 100)
          : "Quitação integral · Saldo em aberto: " + fmt(0)}
      </p>}
    </>
  );
}

export function SettlementDialog<T extends Title>({ entry, payment, today, banks, save, close }: {
  entry: T; payment?: Payment; today: string; banks: Bank[];
  save: (updated: T) => Promise<void>; close: () => void;
}) {
  const expense = entry.kind === "despesa";
  const balance = remaining(entry.amount, entry.settlements);
  const adjustment = expense && !entry.settlements?.length ? (entry.juros || 0) - (entry.discount || 0) : 0;
  const [date, setDate] = useState(entry.paidDate || today);
  const [value, setValue] = useState(String(balance / 100 + adjustment));
  const [difference, setDifference] = useState<Difference>(adjustment < 0 ? "" : "partial");
  const [bankId, setBankId] = useState(entry.bankId || "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const partial = paymentPreview(balance, parseMoney(value), difference).left > 0;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      await save(payment ? reversePayment(entry, payment.id)
        : recordPayment(entry, parseMoney(value), date, today, difference, bankId));
      close();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível salvar a baixa.");
      setSaving(false);
    }
  };
  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-950/60 p-4">
      <form role="dialog" aria-modal="true" aria-labelledby="settlement-dialog-title" onSubmit={submit}
        className="max-h-[94vh] w-full max-w-lg space-y-4 overflow-y-auto rounded-2xl bg-white p-6 text-slate-900 shadow-2xl">
        <h2 id="settlement-dialog-title" className="text-xl font-semibold">
          {payment ? "Reverter esta baixa?" : expense ? "Confirmar pagamento" : "Confirmar recebimento"}
        </h2>
        <p className="text-sm text-slate-600"><strong>{entry.description}</strong> · Vencimento em {day(entry.date)}</p>
        <PaymentHistory entry={entry} banks={banks} />
        {payment ? (
          <p className="text-sm">Somente a baixa de <strong>{fmt(payment.cents / 100)}</strong> de {day(payment.date)} será revertida. As demais serão mantidas.</p>
        ) : <>
          {!entry.settlements?.length && <p className="font-semibold">Em aberto: {fmt(balance / 100)}</p>}
          <div className="grid gap-4 sm:grid-cols-2">
            <PaymentFields {...{expense, balance, value, setValue, date, setDate, today, difference, setDifference}} />
          </div>
          {expense && banks.length > 0 && <label className="block text-xs font-medium">Banco que pagou
            <select className="mt-1.5 block w-full rounded-xl border bg-gray-50 p-3 text-sm" value={bankId} onChange={e => setBankId(e.target.value)}>
              <option value="">Não informado</option>
              {banks.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </label>}
        </>}
        {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
        <div className="flex justify-end gap-3">
          <button type="button" disabled={saving} onClick={close} className="rounded-xl border px-4 py-2.5 text-sm font-semibold">Cancelar</button>
          <button type="submit" disabled={saving} className="rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50">
            {saving ? "Salvando..." : payment ? "Reverter baixa" : partial ? "Confirmar baixa parcial" : "Confirmar baixa"}
          </button>
        </div>
      </form>
    </div>
  );
}
