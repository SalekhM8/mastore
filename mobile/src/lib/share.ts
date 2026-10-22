import { File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import { Platform } from "react-native";
import { apiText } from "./api";

/**
 * The data export (Account): the CSV from the app API, saved to the app's own cache and handed to the
 * phone's share sheet (save to Files, email it, open it in Sheets). Nothing leaves the phone otherwise.
 */
export async function shareExport(file: "products" | "listings" | "sales"): Promise<void> {
  // A byte-order mark, so spreadsheet apps read £ and accented titles as UTF-8.
  const csv = `\uFEFF${await apiText(`account/export?file=${file}`)}`;
  const name = `mastore-${file}-${new Date().toISOString().slice(0, 10)}.csv`;
  if (Platform.OS === "web") {
    // The browser preview has no share sheet: a download stands in.
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    a.download = name;
    a.click();
    return;
  }
  const f = new File(Paths.cache, name);
  if (f.exists) f.delete();
  f.create();
  f.write(csv);
  try {
    await Sharing.shareAsync(f.uri, {
      mimeType: "text/csv",
      UTI: "public.comma-separated-values-text",
      dialogTitle: name,
    });
  } finally {
    // Business data doesn't linger in the app's cache once shared.
    if (f.exists) f.delete();
  }
}
