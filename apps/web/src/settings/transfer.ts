import type { UrlKeepClient } from "@url-keep/api-client";
import { transferRecordSchema } from "@url-keep/shared";

export async function importLibrary(
  client: UrlKeepClient,
  file: File,
  progress: (message: string) => void,
) {
  const reader = file.stream().pipeThrough(new TextDecoderStream()).getReader();
  let created = 0,
    skipped = 0,
    buffer = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += value ?? "\n";
      const lines = buffer.split("\n");
      buffer = lines.pop()!;
      if (buffer.length > 5242880) throw new Error("Import record is too large.");
      for (const line of lines) {
        if (!line.trim()) continue;
        let row;
        try {
          row = transferRecordSchema.parse(JSON.parse(line));
        } catch {
          throw new Error(`Invalid URL Keep record ${created + skipped + 1}. Check your export file.`);
        }
        if ((await client.importRecord(row)).created) created++;
        else skipped++;
        progress(`imported ${created} · skipped ${skipped} duplicates`);
      }
      if (done) break;
    }
  } finally {
    await reader.cancel();
  }
  return `imported ${created} · skipped ${skipped} duplicates`;
}
