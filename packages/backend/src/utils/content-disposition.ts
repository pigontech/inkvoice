/**
 * The header that says whether a file is shown or saved, and under which name:
 * in plain letters, and as it is for every browser that reads the second form.
 * `encodeURIComponent()` leaves four signs as they are that this form doesn't
 * allow. Chrome gives up at the third apostrophe of the header, and saved
 * "Photo de l'été.jpg" as "Photo de l'_t_.jpg".
 */
export function contentDisposition(kind: "attachment" | "inline", fileName: string): string {
  const plain = fileName.replace(/[^\x20-\x7e]|["\\]/g, "_");
  const encoded = encodeURIComponent(fileName).replace(
    /['()*]/g,
    (sign) => `%${sign.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${kind}; filename="${plain}"; filename*=UTF-8''${encoded}`;
}
