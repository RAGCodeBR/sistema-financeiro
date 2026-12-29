import assert from "node:assert/strict";
import { test } from "node:test";
import ExcelJS from "exceljs";
import { readStatementExcel } from "../src/lib/readStatementExcel.ts";
import { validateAssistedStatement } from "../src/lib/genericStatement.ts";
import { buildStatementImportPlan, statementCardKey } from "../src/lib/cardImport.ts";

const fingerprint = "b".repeat(64);
async function read(workbook) {
  const bytes = await workbook.xlsx.writeBuffer();
  const [document] = await readStatementExcel(bytes, "movimentacoes.xlsx", fingerprint);
  return document;
}

test("Excel transactions enter the card review with correct dates, cents and charges", async () => {
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet("Resumo").addRow(["Total da fatura", 123]);
  const sheet = workbook.addWorksheet("Movimentações");
  sheet.addRow(["Fatura mensal"]);
  sheet.addRow([
    "Data da compra",
    "Estabelecimento",
    "Valor (R$)",
    "Tipo",
    "Final do cartão",
    "Banco",
    "Vencimento",
    "Parcela",
  ]);
  sheet.addRow([
    new Date("2026-11-20T00:00:00Z"),
    "Compra de material",
    120.35,
    "",
    "0042",
    "Nubank",
    "15/12/2026",
    "01/02",
  ]);
  sheet.addRow([
    "21/11/2026",
    "Estorno",
    "R$ (20,35)",
    "",
    "****0042",
    "Nubank",
    "15/12/2026",
  ]);
  sheet.addRow(["2026-11-22", "Pagamento", 100, "Pagamento da fatura"]);
  sheet.addRow([
    "2026-11-23",
    "Próxima parcela",
    { formula: "10+20", result: 30 },
    "Parcela futura",
  ]);
  sheet.addRow([null, "Total", { formula: "SUM(C3:C6)" }]);
  const { statement, extractedText } = await read(workbook);

  assert.equal(statement.sourceType, "xlsx");
  assert.equal(statement.reviewedExtraction, false);
  assert.equal(statement.bankCode, "nubank");
  assert.equal(statement.cardLast4, "0042");
  assert.equal(statement.dueDate, "2026-12-15");
  assert.equal(statement.currentTotalCents, 10000);
  assert.equal(statement.invoiceTotalCents, null);
  assert.match(extractedText, /Movimentações, linha 3/);
  assert.deepEqual(
    statement.transactions.map(({ date, amountCents, kind }) => [
      date,
      amountCents,
      kind,
    ]),
    [
      ["2026-11-20", 12035, "purchase"],
      ["2026-11-21", -2035, "credit"],
      ["2026-11-22", -10000, "payment"],
      ["2026-11-23", 3000, "future"],
    ],
  );

  const confirmed = validateAssistedStatement({
    ...statement,
    reviewedExtraction: true,
  });
  const pending = buildStatementImportPlan(confirmed, {}, []);
  assert.equal(pending.newEntries.length, 0);
  const decision = {
    status: "classified",
    nature: "PJ",
    costCenter: "Consultoria",
    category: "Material",
    note: "",
  };
  const classified = buildStatementImportPlan(
    confirmed,
    {
      [confirmed.transactions[0].id]: decision,
      [confirmed.transactions[1].id]: decision,
    },
    [],
  );
  assert.equal(classified.newEntries[0].decision.costCenter, "Consultoria");
  assert.equal(classified.newEntries[0].netCents, 10000);
  assert.equal(classified.payment.state, "unknown");
});

test("bank exports with Date, Title and Amount allow filling in missing card details", async () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Extrato");
  sheet.addRows([
    ["Date", "Title", "Amount"],
    ["2026-11-18", "Loja", "1.900,5"],
  ]);
  const { statement } = await read(workbook);
  assert.equal(statement.transactions[0].amountCents, 190050);
  assert.equal(statement.cardLast4, "");
  assert.equal(statement.dueDate, "");
  assert.equal(statement.bankCode, "");
  assert.doesNotThrow(() =>
    validateAssistedStatement({
      ...statement,
      bankCode: "nubank",
      cardLast4: "0042",
      dueDate: "2026-12-15",
      reviewedExtraction: true,
    }),
  );
});

test("a partial row or a second transaction tab cannot be silently imported", async () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Compras");
  sheet.addRows([
    ["Data", "Descrição", "Valor"],
    ["20/11/2026", "Loja", 20],
    ["21/11/2026", "Sem valor", { formula: "10+20" }],
  ]);
  await assert.rejects(() => read(workbook), /aba “Compras”, linha 3/i);
  workbook.addWorksheet("Cópia").addRows([
    ["Data", "Descrição", "Valor"],
    ["20/11/2026", "Loja", 20],
  ]);
  await assert.rejects(() => read(workbook), /mais de uma aba/);
});

test("card classification workbooks separate cards and use summary centers only as suggestions", async () => {
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet("Classificar").addRows([
    ["Nome na fatura", "Valor", "PF ou PJ", "Sugestão", "Data", "Cartão", "Centro", "Categoria", "Parcela", "Observação"],
    ["Compra de material", 32, "PJ", "PF", "04/12/2026", "Itaú final 0001", "", "Materiais", "2 de 12", "Conferir"],
    ["Compra pessoal", 20, "PF", "PJ", "04/12/2026", "Nubank PF", "", "Alimentação"],
    ["Compra da empresa", 40, "PJ", "PF", "05/12/2026", "Nubank PJ", "Marketing", "Software"],
  ]);
  workbook.addWorksheet("Resumo").addRows([
    ["Situação das faturas"],
    ["Cartão", "Valor da fatura", "Vencimento", "Situação"],
    ["Itaú final 0001", 32, "15/12/2026", "Paga"],
    ["Nubank PF", 20, "28/12/2026", "Paga"],
    ["Nubank PJ", 40, "28/12/2026", "Vencida"],
  ]);
  workbook.addWorksheet("Lançar no Fincore").addRows([
    ["Descrição", "Total (R$)", "Tipo", "Centro", "O que fazer"],
    ["Fatura Itaú final 0001 - parte da empresa", 32, "Despesa", "Consultoria", "Novo"],
    ["Fatura Nubank PF - parte pessoal", 20, "Despesa", "Pessoa Física", "Novo"],
    ["Fatura Nubank PJ - parte da empresa", 40, "Despesa", "Consultoria", "Novo"],
    ["Outra despesa", 200, "Despesa", "Consultoria", "Dar baixa"],
  ]);
  const bytes = await workbook.xlsx.writeBuffer();
  const documents = await readStatementExcel(bytes, "classificacao.xlsx", fingerprint);
  const statements = documents.map(({ statement }) => validateAssistedStatement({
    ...statement,
    reviewedExtraction: true,
  }));
  assert.equal(new Set(statements.map(s => s.fingerprint)).size, 3);
  assert.equal(new Set(statements.map(statementCardKey)).size, 3);
  assert.deepEqual(statements.map(s => s.cardLast4), ["0001", "", ""]);
  assert.deepEqual(statements.map(s => s.dueDate), ["2026-12-15", "2026-12-28", "2026-12-28"]);
  assert.deepEqual(statements.map(s => s.transactions[0].excelClassification), [
    { nature: "PJ", costCenter: "Consultoria", category: "Materiais", note: "Conferir" },
    { nature: "PF", costCenter: "Pessoa Física", category: "Alimentação", note: "" },
    { nature: "PJ", costCenter: "Marketing", category: "Software", note: "" },
  ]);
  assert.equal(statements[0].transactions[0].installment, "02/12");
  assert.equal(buildStatementImportPlan(statements[0], {}, []).payment.state, "unknown");
  const draft = buildStatementImportPlan(statements[1], {}, []);
  assert.match(draft.blockers.join(" "), /final do cartão/);
  assert.equal(draft.newEntries.length, 0);
});
