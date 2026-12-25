/**
 * For comparing what people and programs write: small letters without accents,
 * and "ı" and "İ" as "i", because "TÜRKİYE" and "KIBRIS" are capitals too.
 */
export const plainLetters = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replaceAll("ı", "i");
