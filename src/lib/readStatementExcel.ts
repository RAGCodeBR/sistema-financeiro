import type { Cell, Row, Worksheet } from "exceljs";
import {
  brlCents,
  normalizeStatementText,
  type CardStatement,
  type StatementTransaction,
} from "./cardStatement.ts";
import { statementBanks } from "./cardBanks.ts";
import { statementDate } from "./genericStatement.ts";

const aliases = {
  date: [
    "data",
    "data da compra",
    "data de compra",
    "data da transacao",
    "data do lancamento",
    "data da movimentacao",
    "date",
  ],
  description: [
    "descricao",
    "nome na fatura",
    "descricao da compra",
    "descricao da transacao",
    "estabelecimento",
    "historico",
    "lancamento",
    "compra",
    "title",
    "description",
    "merchant",
  ],
  amount: [
    "valor",
    "valor r",
    "valor brl",
    "valor em reais",
    "valor da compra",
    "valor da transacao",
    "amount",
  ],
  kind: [
    "tipo",
    "tipo de movimentacao",
    "tipo de lancamento",
    "tipo de transacao",
  ],
  installment: ["parcela", "parcelamento"],
  bank: ["banco", "emissor"],
  card: ["final do cartao", "final cartao", "final", "cartao"],
  due: ["vencimento", "vencimento da fatura", "data de vencimento"],
  nature: ["pf ou pj", "pj ou pf", "pf pj", "pj pf", "natureza"],
  center: ["centro de custo", "centro de custos", "centro"],
  category: ["categoria", "categoria da despesa"],
  note: ["observacao", "observacoes"],
} as const;
type Field = keyof typeof aliases;
type Columns = Partial<Record<Field, number>>;
const maxItems = 5000;
const normalize = normalizeStatementText;

function cellValue(cell: Cell | undefined) {
  const value = cell?.value;
  if (value && typeof value === "object" && !(value instanceof Date)) {
    if ("formula" in value || "sharedFormula" in value) return value.result;
    if ("richText" in value)
      return value.richText.map((part) => part.text).join("");
    if ("hyperlink" in value) return value.text;
  }
  return value;
}

function cellText(value: unknown): string {
  return typeof value === "string" || typeof value === "number"
    ? String(value).trim()
    : "";
}

function rowLabels(row: Row) {
  const labels = new Map<string, number>();
  row.eachCell((cell, column) => {
    const label = normalize(cellText(cellValue(cell)));
    if (!labels.has(label)) labels.set(label, column);
  });
  return labels;
}

function findHeader(sheet: Worksheet) {
  for (let number = 1; number <= Math.min(sheet.rowCount, 30); number++) {
    const labels = rowLabels(sheet.getRow(number));
    const columns: Columns = {};
    for (const field of Object.keys(aliases) as Field[]) {
      const label = aliases[field].find((alias) => labels.has(alias));
      if (label) columns[field] = labels.get(label);
    }
    if (columns.date && columns.description && columns.amount)
      return { sheet, number, columns };
  }
  return undefined;
}

function cardReference(value: unknown) {
  const label = cellText(value);
  const key = normalize(label);
  const match = key.match(/^(.+) (?:final (\d{4})|(pf|pj))$/);
  if (!match) return;
  const bank = statementBanks.find(b => [b.code, normalize(b.name)].includes(match[1]));
  if (bank) return { key, label, bank, last4: match[2] || "" };
}

function addChoice(choices: Map<string, Set<string>>, key: string, value: string) {
  if (!choices.has(key)) choices.set(key, new Set());
  choices.get(key)!.add(value);
}

function readInvoiceDates(sheet: Worksheet | undefined, date1904: boolean) {
  const dates = new Map<string, Set<string>>();
  if (!sheet || sheet.state !== "visible") return dates;
  let columns: { card: number; due: number } | undefined;
  sheet.eachRow(row => {
    const labels = rowLabels(row), card = labels.get("cartao"), due = labels.get("vencimento");
    if (card && due && labels.has("valor da fatura")) {
      columns = { card, due };
      return;
    }
    if (!columns) return;
    const reference = cardReference(cellValue(row.getCell(columns.card)));
    if (reference) {
      try { addChoice(dates, reference.key, readDate(cellValue(row.getCell(columns.due)), date1904)); }
      catch { /* A missing date can be completed during review. */ }
    }
  });
  return dates;
}

function readInvoiceCenters(sheet: Worksheet | undefined) {
  const centers = new Map<string, Set<string>>();
  if (!sheet || sheet.state !== "visible") return centers;
  const labels = rowLabels(sheet.getRow(1));
  const description = labels.get("descricao"), type = labels.get("tipo"), center = labels.get("centro");
  if (!description || !type || !center) return centers;
  sheet.eachRow((row, number) => {
    if (number === 1 || normalize(cellText(cellValue(row.getCell(type)))) !== "despesa") return;
    const match = cellText(cellValue(row.getCell(description))).match(/^Fatura\s+(.+?)\s*[-–—]\s*parte\s+(da empresa|pessoal)$/i);
    if (!match) return;
    const reference = cardReference(match[1]), value = cellText(cellValue(row.getCell(center)));
    if (reference && value) addChoice(centers, `${reference.key}:${normalize(match[2]) === "pessoal" ? "PF" : "PJ"}`, value);
  });
  return centers;
}

function readDate(value: unknown, date1904: boolean, allowShort = false) {
  if (value instanceof Date && Number.isFinite(value.getTime()))
    return value.toISOString().slice(0, 10);
  if (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 1 &&
    value <= 110000
  ) {
    const days = Math.floor(value);
    if (!date1904 && days === 60) throw new Error("Informe uma data válida.");
    const epoch = date1904
      ? Date.UTC(1904, 0, 1)
      : Date.UTC(1899, 11, days < 60 ? 31 : 30);
    return new Date(epoch + days * 86_400_000).toISOString().slice(0, 10);
  }
  const text = cellText(value);
  const short = text.match(/^(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2}|\d{4}))?$/);
  if (short) {
    const [, day, month, year] = short;
    const normalized = `${day.padStart(2, "0")}/${month.padStart(2, "0")}`;
    if (
      !year &&
      allowShort &&
      Number(day) >= 1 &&
      Number(day) <= 31 &&
      Number(month) >= 1 &&
      Number(month) <= 12
    )
      return normalized;
    if (year) return statementDate(`${normalized}/${year}`);
  }
  if (/^\d{4}-\d{2}-\d{2}(?:[T ][\d:.+-]+Z?)?$/.test(text))
    return statementDate(text.slice(0, 10));
  throw new Error("Informe uma data válida.");
}

function readAmount(value: unknown) {
  const text = cellText(value)
    .replace(/R\$/gi, "")
    .replace(/\s/g, "")
    .replace(/^\((.+)\)$/, "-$1");
  const numeric =
    typeof value === "number"
      ? value
      : /^-?\d+(?:\.\d{1,2})?$/.test(text)
        ? Number(text)
        : null;
  let cents: number;
  if (numeric === null)
    cents = brlCents(text.replace(/,([0-9])$/, (_, digit) => `,${digit}0`));
  else {
    cents = Math.round(numeric * 100);
    if (Math.abs(numeric * 100 - cents) > 0.001)
      throw new Error("Use até duas casas decimais no valor.");
  }
  if (
    !Number.isSafeInteger(cents) ||
    cents === 0 ||
    Math.abs(cents) > 999999999999
  )
    throw new Error("Informe um valor diferente de zero dentro do limite.");
  return cents;
}

function cardIdentifier(value: unknown) {
  const card = cellText(value)
    .replace(/[.\s-]/g, "")
    .replace(/[*•]/g, "X")
    .toUpperCase();
  if (/^\d{4}X{4,16}\d{4}$/.test(card)) return card;
  if (/^X*\d{4}$/.test(card)) return card.slice(-4);
  if (typeof value === "number" && /^\d{1,3}$/.test(card))
    return card.padStart(4, "0");
  throw new Error(
    "Use somente o final de quatro dígitos ou a identificação mascarada do cartão.",
  );
}

function transactionKind(
  kind: string,
  description: string,
  cents: number,
): StatementTransaction["kind"] {
  if (
    /^pagamento(?: da fatura)?$/.test(kind) ||
    /^(pagamento da fatura|pagamento recebido)\b/.test(description)
  )
    return "payment";
  if (/^(estorno|credito|reembolso)$/.test(kind) || cents < 0) return "credit";
  if (/^(parcela futura|futuro)$/.test(kind)) return "future";
  if (
    /^(juros|iof|tarifa|anuidade|encargo)$/.test(kind) ||
    /^(iof|anuidade|tarifa|juros)\b/.test(description)
  )
    return "fee";
  return "purchase";
}

export async function readStatementExcel(
  bytes: ArrayBuffer,
  fileName: string,
  fingerprint: string,
) {
  const { default: ExcelJS } = await import("exceljs");
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(bytes);
  } catch {
    throw new Error(
      "Não foi possível abrir a planilha. Salve uma cópia em .xlsx sem senha e tente novamente.",
    );
  }
  const headers = workbook.worksheets
    .filter((sheet) => sheet.state === "visible")
    .map(findHeader)
    .filter((header) => header !== undefined);
  if (!headers.length)
    throw new Error(
      "Use uma aba com as colunas Data, Descrição e Valor (R$). Coloque os títulos nas primeiras 30 linhas.",
    );
  if (headers.length > 1)
    throw new Error(
      "Há mais de uma aba com lançamentos. Para evitar duplicidades, deixe uma aba de movimentações por arquivo.",
    );
  const { sheet, number: headerRow, columns } = headers[0];
  const date1904 = Boolean(workbook.properties.date1904);
  const summaryDates = readInvoiceDates(workbook.getWorksheet("Resumo"), date1904);
  const summaryCenters = readInvoiceCenters(workbook.worksheets.find(s => normalize(s.name) === "lancar no fincore"));
  const groups = new Map<string, {
    reference: ReturnType<typeof cardReference>;
    transactions: StatementTransaction[];
    banks: Map<string, string>;
    cards: Set<string>;
    dueDates: Set<string>;
  }>();
  let itemCount = 0;

  function readRow(row: Row, number: number) {
    if (number <= headerRow) return;
    const cell = (field: Field) =>
      columns[field] ? row.getCell(columns[field]!) : undefined;
    const value = (field: Field) => cellValue(cell(field));
    const rawDate = value("date"),
      rawAmount = value("amount"),
      description = cellText(value("description"));
    const present = (field: Field) => {
      const raw = cell(field)?.value;
      return (
        raw !== null &&
        raw !== undefined &&
        (typeof raw !== "string" || raw.trim() !== "")
      );
    };
    if (
      !["date", "description", "amount", "kind", "installment"].some((field) =>
        present(field as Field),
      )
    )
      return;
    if (
      !present("date") &&
      /^(?:sub)?total(?: geral| da fatura| das compras| de lancamentos| a pagar)?$/.test(
        normalize(description),
      )
    )
      return;
    if (itemCount >= maxItems)
      throw new Error(
        "Divida o arquivo para importar até 5.000 movimentações por planilha.",
      );
    try {
      if (!description || description.length > 300)
        throw new Error("Preencha uma descrição de até 300 caracteres.");
      const cents = readAmount(rawAmount);
      const kind = transactionKind(
        normalize(cellText(value("kind"))),
        normalize(description),
        cents,
      );
      const amountCents =
        kind === "payment" || kind === "credit" ? -Math.abs(cents) : cents;
      const date = readDate(rawDate, date1904, true);
      const installment = cellText(value("installment"))
        .replace(/^(\d{1,2})\s+de\s+(\d{1,2})$/i, (_, number, count) => `${number.padStart(2, "0")}/${count.padStart(2, "0")}`);
      if (installment && !/^\d{1,2}\/\d{1,2}$/.test(installment))
        throw new Error("Use uma parcela no formato 01/03 ou deixe em branco.");
      const reference = cardReference(value("card"));
      const key = reference?.key || "";
      if (!groups.has(key))
        groups.set(key, { reference, transactions: [], banks: new Map(), cards: new Set(), dueDates: new Set() });
      const { transactions, banks, cards, dueDates } = groups.get(key)!;
      if (present("bank")) {
        const bank = cellText(value("bank"));
        if (!normalize(bank) || bank.length > 40)
          throw new Error("Confira o nome do banco.");
        if (reference && ![reference.bank.code, normalize(reference.bank.name)].includes(normalize(bank)))
          throw new Error("O banco informado diverge da identificação do cartão.");
        banks.set(normalize(bank), bank);
      }
      if (reference?.last4) cards.add(reference.last4);
      else if (!reference && present("card")) cards.add(cardIdentifier(value("card")));
      if (present("due")) dueDates.add(readDate(value("due"), date1904));
      const natureText = normalize(cellText(value("nature")));
      const nature = ["pf", "pessoa fisica"].includes(natureText) ? "PF" :
        ["pj", "pessoa juridica"].includes(natureText) ? "PJ" : "";
      const centerChoices = summaryCenters.get(`${key}:${nature}`);
      const costCenter = cellText(value("center")) || (centerChoices?.size === 1 ? [...centerChoices][0] : "");
      const category = cellText(value("category")), note = cellText(value("note")).slice(0, 1000);
      transactions.push({
        id: `xlsx-${number}`,
        date,
        description,
        amountCents,
        kind,
        installment: installment || undefined,
        page: 1,
        sourceLine: `${sheet.name}, linha ${number} · ${date} · ${description} · ${(amountCents / 100).toFixed(2)}`,
        detail: "Importado de planilha Excel.",
        excelClassification: nature || costCenter || category || note ? { nature, costCenter, category, note } : undefined,
      });
      itemCount++;
    } catch (error) {
      throw new Error(
        `Aba “${sheet.name}”, linha ${number}: ${error instanceof Error ? error.message : "confira os dados."}`,
      );
    }
  }
  sheet.eachRow(readRow);
  if (!itemCount)
    throw new Error("A planilha não contém movimentações abaixo dos títulos.");
  if (groups.size > 1 && groups.has(""))
    throw new Error("Identifique o cartão em cada linha da planilha para separar as faturas com segurança.");
  return Promise.all([...groups.entries()].map(async ([key, { reference, transactions, banks, cards, dueDates }]) => {
    const maskedCards = [...cards].filter((card) => card.includes("X"));
    const lastDigits = new Set([...cards].map((card) => card.slice(-4)));
    if (
      banks.size > 1 ||
      maskedCards.length > 1 ||
      lastDigits.size > 1 ||
      dueDates.size > 1
    )
      throw new Error(
        "A planilha contém mais de um banco, cartão ou vencimento. Envie um arquivo por cartão e fatura.",
      );
    const [bankName = ""] = banks.values();
    const knownBank = reference?.bank || statementBanks.find((bank) =>
      [bank.code, normalize(bank.name)].includes(normalize(bankName)),
    );
    const [cardLast4 = ""] = lastDigits;
    const suggestedDates = summaryDates.get(key);
    const [dueDate = suggestedDates?.size === 1 ? [...suggestedDates][0] : ""] = dueDates;
    const total = transactions
      .filter((t) => t.kind !== "payment" && t.kind !== "future")
      .reduce((sum, t) => sum + t.amountCents, 0);
    const groupHash = groups.size > 1 ? await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([fingerprint, key]))) : null;
    const statement: CardStatement = {
      fingerprint: groupHash ? [...new Uint8Array(groupHash)].map(b => b.toString(16).padStart(2, "0")).join("") : fingerprint,
      fileName,
      pageCount: 1,
      dueDate,
      cardLast4,
      maskedCardNumber: maskedCards[0],
      bankCode: knownBank?.code || normalize(bankName).replace(/ /g, "-"),
      bankName: knownBank?.name || bankName,
      cardLabel: reference?.label,
      excelCardReference: reference?.key,
      transactions,
      computedCurrentCents: total,
      currentTotalCents: total,
      invoiceTotalCents: null,
      previousBalanceCents: null,
      paymentsTotalCents: null,
      warnings: [],
      readingMethod: "assisted",
      sourceType: "xlsx",
      reviewedExtraction: false,
    };
    return {
      statement,
      extractedText: transactions.map((t) => t.sourceLine).join("\n"),
    };
  }));
}
