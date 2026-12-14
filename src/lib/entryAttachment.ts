/** Each upload gets a new object, including retries. Never overwrite a previous PDF. */
export async function storeEntryAttachment(
  folder: string, file: File,
  insert: (path: string, file: File, options: { upsert: false; contentType?: string }) => Promise<{ error: { message: string } | null }>,
): Promise<string> {
  const safe = file.name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^\w.-]+/g, "_");
  const path = `${folder}/${crypto.randomUUID()}/${Date.now()}-${safe}`;
  const { error } = await insert(path, file, {
    upsert: false, contentType: file.type || (/\.pdf$/i.test(safe) ? "application/pdf" : undefined),
  });
  if (error) throw new Error(error.message);
  return path;
}
