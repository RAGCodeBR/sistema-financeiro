import { supabase } from "./supabase";
import { isNetworkFailure, networkUploadMessage } from "./files";
import { storeEntryAttachment } from "./entryAttachment";
import { SettlementConflict } from "./settlements";

const uuid = (value: unknown) => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

type RemoteError = {
  code?: string;
  message?: string;
  details?: string;
};

function writeError(error: RemoteError) {
  if (error.code === "PGRST116")
    return new Error("Este registro mudou ou não está mais disponível. Atualize a página e confira os dados.");
  if ((error.code === "PGRST204" || error.code === "42703") && error.message?.includes("settlement"))
    return new Error("As baixas parciais ainda não estão habilitadas neste banco. Nenhum valor foi alterado.");
  if (error.code === "23505")
    return new Error(
      "Já existe uma categoria com este nome, tipo e centro de custo.",
    );
  if (error.code === "42501")
    return new Error(
      "Sua sessão não possui permissão para salvar este centro de custo. Saia e entre novamente; se persistir, peça ao Master para conferir seu acesso.",
    );
  if (error.code === "23514")
    return new Error("Os dados informados não são aceitos pelo banco.");
  return new Error(
    error.message || error.details || "Não foi possível salvar no banco.",
  );
}

/**
 * The app can stay open for hours. Refresh immediately before a mutation so
 * RLS always evaluates the active login instead of a token restored by the
 * browser from an older session.
 */
async function withFreshSession<T>(write: () => PromiseLike<{ data: T; error: any }>, mapError = writeError) {
  const { data: refreshed, error: refreshError } = await supabase.auth.refreshSession();
  if (refreshError || !refreshed.session)
    throw new Error("Sua sessão expirou. Entre novamente para salvar os dados.");

  let result = await write();
  // A first denied request can happen when a tab has just changed accounts.
  // Retrying after the explicit refresh is safe: upserts use the same ID.
  if (result.error?.code === "42501") {
    const { data, error } = await supabase.auth.refreshSession();
    if (!error && data.session) result = await write();
  }
  if (result.error) throw mapError(result.error);
  return result.data;
}

function entryRow(entry: any) {
  if (entry.source || entry.payment) throw new Error("Selecione o lançamento original para salvar.");
  return {
    id: entry.id,
    series_id: uuid(entry.seriesId) ? entry.seriesId : null,
    kind: entry.kind,
    unit: entry.unit,
    account: entry.account,
    category: entry.category,
    description: entry.description,
    beneficiary: entry.beneficiary || "",
    // Do not send the new column to an older database before its migration is
    // applied. An explicit null is still sent when a contact is unlinked.
    ...(entry.counterpartyId !== undefined
      ? { counterparty_id: uuid(entry.counterpartyId) ? entry.counterpartyId : null }
      : {}),
    pix: entry.pix || "",
    amount: entry.amount,
    date: entry.date,
    status: entry.status,
    recurrence: entry.recurrence,
    installments: entry.installments || 1,
    installment: entry.installment || null,
    notes: entry.notes || "",
    // Only sent when present, so entry saving keeps working on a database
    // whose attachments migration has not been applied yet.
    ...(entry.attachments !== undefined ? { attachments: entry.attachments } : {}),
    ...(entry.juros !== undefined ? { juros: entry.juros } : {}),
    ...(entry.paidDate !== undefined ? { paid_date: entry.paidDate || null } : {}),
    ...(entry.discount !== undefined ? { discount: entry.discount } : {}),
    ...(entry.bankId !== undefined ? { bank_id: uuid(entry.bankId) ? entry.bankId : null } : {}),
  };
}

const attachmentsBucket = "attachments";

/**
 * Envia um arquivo ao Storage. Uma falha de rede ("Failed to fetch") é tentada
 * mais uma vez e, se persistir, vira uma mensagem clara em português.
 */
async function uploadFile(bucket: string, path: string, file: File) {
  for (let attempt = 1; ; attempt += 1) {
    let message: string | undefined;
    try {
      const { error } = await supabase.storage
        .from(bucket)
        .upload(path, file, { upsert: true, contentType: file.type || undefined });
      if (!error) return path;
      message = error.message;
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    if (isNetworkFailure(message) && attempt < 2) {
      await new Promise((resolve) => setTimeout(resolve, 800));
      continue;
    }
    throw new Error(isNetworkFailure(message) ? networkUploadMessage : message || "Não foi possível enviar o arquivo.");
  }
}

export async function uploadEntryAttachment(folder: string, file: File) {
  const storage = supabase.storage.from(attachmentsBucket);
  for (let attempt = 0; ; attempt++) {
    try {
      const { data, error } = await supabase.auth.getSession();
      if (error || !data.session) throw new Error("Sessão expirada. Entre novamente para anexar o arquivo.");
      return await storeEntryAttachment(folder, file, (path, body, options) => storage.upload(path, body, options));
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause);
      if (isNetworkFailure(detail) && !attempt) continue;
      const reason = /row.level security|unauthori[sz]ed|access denied/i.test(detail)
        ? "O armazenamento recusou o envio com o acesso atual."
        : isNetworkFailure(detail) ? "Verifique a conexão e tente novamente." : detail;
      throw new Error(`Não foi possível anexar "${file.name}". ${reason} O lançamento não foi salvo.`);
    }
  }
}

export async function signedAttachmentUrl(path: string) {
  const { data, error } = await supabase.storage
    .from(attachmentsBucket)
    .createSignedUrl(path, 600);
  if (error || !data?.signedUrl)
    throw new Error(error?.message || "Não foi possível abrir o arquivo.");
  return data.signedUrl;
}

export async function removeEntryAttachments(paths: string[]) {
  if (!paths.length) return;
  await supabase.storage.from(attachmentsBucket).remove(paths);
}

export async function saveRemoteEntries(entries: any[]) {
  const valid = entries.filter((row) => uuid(row.id));
  if (!valid.length) return;
  await withFreshSession(() =>
    supabase.from("entries").upsert(valid.map(entryRow)),
  );
}

export async function insertPartiallyPaidEntry(entry: any) {
  if (!uuid(entry.id) || !entry.settlements?.length || entry.seriesId)
    throw new Error("Baixa inicial inválida.");
  await withFreshSession(() => supabase.from("entries").insert({
    ...entryRow(entry), settlements: entry.settlements, settlement_version: entry.settlement_version,
  }));
}

/** Compare-and-set: duas abas não podem quitar o mesmo saldo em paralelo. */
export async function updateRemoteEntry(original: any, updated: any, paymentOnly = false) {
  if (!uuid(original.id) || original.id !== updated.id) throw new Error("Lançamento inválido.");
  const row = entryRow(updated);
  const changed = updated.settlement_version !== original.settlement_version;
  const fields = paymentOnly
    ? { status: row.status, paid_date: row.paid_date, juros: row.juros, discount: row.discount, bank_id: row.bank_id }
    : row;
  await withFreshSession(() => {
    let query = supabase.from("entries").update({
      ...fields, ...(changed ? { settlements: updated.settlements, settlement_version: updated.settlement_version } : {}),
    }).eq("id", original.id).eq("status", original.status).eq("kind", original.kind)
      .eq("unit", original.unit).eq("amount", original.amount).eq("date", original.date);
    if (changed || original.settlement_version != null)
      query = query.eq("settlement_version", original.settlement_version ?? 0);
    return query.select("id").single();
  }, error => {
    if (error.code === "PGRST116" || /histórico de baixas mudou|histórico não corresponde|versão do lançamento mudou|lançamento já foi quitado/i.test(error.message ?? ""))
      return new SettlementConflict();
    return writeError(error);
  });
}

export async function saveRemoteCategory(category: any) {
  if (!uuid(category.id)) return;
  await withFreshSession(() => supabase.from("categories").upsert(category));
}

export async function createRemoteCostCenter(name: string, initials: string, color: string) {
  return withFreshSession(() =>
    supabase.from("cost_centers")
      .insert({ name, initials, color })
      .select("name, initials, color")
      .single(),
  );
}

export async function updateRemoteCostCenter(
  name: string,
  patch: { initials: string; color: string },
) {
  return withFreshSession(() =>
    supabase.from("cost_centers")
      .update(patch)
      .eq("name", name)
      .select("name, initials, color")
      .single(),
  );
}

export async function deleteRemoteCostCenter(name: string) {
  return withFreshSession(() =>
    supabase.from("cost_centers").delete().eq("name", name),
  );
}

export async function saveRemoteCounterparty(counterparty: any) {
  if (!uuid(counterparty.id)) throw new Error("Cadastro inválido.");
  return withFreshSession(() =>
    supabase.from("counterparties").upsert({
      id: counterparty.id,
      kind: counterparty.kind,
      unit: counterparty.unit,
      name: counterparty.name,
      provides: counterparty.provides || "",
      archived: counterparty.archived || false,
    }).select("id, kind, unit, name, provides, archived").single(),
  );
}

export async function setRemoteCounterpartyArchived(id: string, archived: boolean) {
  if (!uuid(id)) throw new Error("Cadastro inválido.");
  return withFreshSession(() =>
    supabase.from("counterparties")
      .update({ archived })
      .eq("id", id)
      .select("id, kind, unit, name, provides, archived")
      .single(),
  );
}

export async function deleteRemoteEntries(ids: string[]) {
  const valid = ids.filter(uuid);
  if (!valid.length) return;
  await withFreshSession(() => supabase.from("entries").delete().in("id", valid));
}

export async function deleteRemoteEntrySeries(seriesId: string) {
  if (!uuid(seriesId)) return;
  // A recurring series can contain hundreds of records. Deleting by series_id
  // avoids an oversized URL made from one id per installment.
  await withFreshSession(() =>
    supabase.from("entries").delete().eq("series_id", seriesId),
  );
}

export async function stopRemoteEntrySeries(entryId: string, date: string): Promise<string[]> {
  return await withFreshSession(() =>
    supabase.rpc("stop_entry_series", { p_entry_id: entryId, p_expected_date: date }),
  ) as string[];
}

export async function deleteRemoteCategory(categoryId: string) {
  if (!uuid(categoryId)) return;
  await withFreshSession(() =>
    supabase.from("categories").delete().eq("id", categoryId),
  );
}

// ---------- Notas da equipe ----------

export type TeamMember = {
  id: string;
  name: string;
  service: string;
  document: string;
  email: string;
  expected_amount: number | null;
  due_day: number;
  active: boolean;
  /** Mês (YYYY-MM) a partir do qual o colaborador deixa de enviar nota. */
  inactive_from?: string | null;
  category_id?: string | null;
  created_at?: string;
};

export type TeamInvoice = {
  id: string;
  member_id: string;
  /** Mês em que a nota aparece e conta como enviada (YYYY-MM). */
  reference_month: string;
  /** Mês do serviço prestado (YYYY-MM), só informativo. */
  competence: string;
  invoice_number: string;
  amount: number | null;
  issue_date: string | null;
  files: string[];
  notes: string;
  created_at?: string;
};

export async function saveTeamMember(member: Omit<TeamMember, "created_at">) {
  if (!uuid(member.id)) throw new Error("Cadastro inválido.");
  return withFreshSession(() =>
    supabase.from("team_members").upsert(member).select("*").single(),
  ) as Promise<TeamMember>;
}

export async function deleteTeamMember(id: string) {
  await withFreshSession(() => supabase.from("team_members").delete().eq("id", id));
}

export async function saveTeamInvoice(invoice: Omit<TeamInvoice, "created_at">) {
  if (!uuid(invoice.id)) throw new Error("Nota inválida.");
  return withFreshSession(() =>
    supabase.from("team_invoices").upsert(invoice).select("*").single(),
  ) as Promise<TeamInvoice>;
}

export async function deleteTeamInvoice(id: string) {
  await withFreshSession(() => supabase.from("team_invoices").delete().eq("id", id));
}

export type TeamCategory = { id: string; name: string; created_at?: string };

export async function saveTeamCategory(category: { id: string; name: string }) {
  if (!uuid(category.id)) throw new Error("Categoria inválida.");
  return withFreshSession(() =>
    supabase.from("team_categories").upsert(category).select("*").single(),
  ) as Promise<TeamCategory>;
}

export async function deleteTeamCategory(id: string) {
  await withFreshSession(() => supabase.from("team_categories").delete().eq("id", id));
}

const teamNotesBucket = "team-notes";

export async function uploadTeamNoteFile(path: string, file: File) {
  return uploadFile(teamNotesBucket, path, file);
}

export async function teamNoteFileUrl(path: string, downloadName?: string) {
  const { data, error } = await supabase.storage
    .from(teamNotesBucket)
    .createSignedUrl(path, 600, downloadName ? { download: downloadName } : undefined);
  if (error || !data?.signedUrl)
    throw new Error(error?.message || "Não foi possível abrir o arquivo.");
  return data.signedUrl;
}

export async function removeTeamNoteFiles(paths: string[]) {
  if (!paths.length) return;
  await supabase.storage.from(teamNotesBucket).remove(paths);
}

// ---------- Bancos ----------

export type Bank = { id: string; name: string; created_at?: string };

export async function saveBank(bank: { id: string; name: string }) {
  if (!uuid(bank.id)) throw new Error("Banco inválido.");
  return withFreshSession(() =>
    supabase.from("banks").upsert(bank).select("*").single(),
  ) as Promise<Bank>;
}

export async function deleteBank(id: string) {
  await withFreshSession(() => supabase.from("banks").delete().eq("id", id));
}
