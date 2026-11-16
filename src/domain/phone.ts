/**
 * A phone number as typed, turned into the international form (+447700900123) or null when it is
 * not a number someone could be reached on. UK numbers may be typed the usual way (07700 900123);
 * a number from anywhere else needs its country code. Pure.
 */
export function contactPhone(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const raw = input.trim();
  // Spaces, dashes, dots and brackets are how people write numbers; anything else is not a number.
  if (!/^\+?[\d\s().-]+$/.test(raw)) return null;
  let digits = raw.replace(/\D/g, "");
  if (raw.startsWith("+")) digits = `+${digits}`;
  else if (digits.startsWith("00")) digits = `+${digits.slice(2)}`;
  else if (digits.startsWith("0")) digits = `+44${digits.slice(1)}`;
  else if (digits.startsWith("44")) digits = `+${digits}`;
  else return null;
  // "+44 (0)7700..." is a common way to write a UK number: the bracketed 0 is not dialled.
  digits = digits.replace(/^\+440/, "+44");
  const national = digits.slice(1);
  if (digits.startsWith("+44")) return /^\+44[1-9]\d{8,9}$/.test(digits) ? digits : null;
  return /^[1-9]\d{7,14}$/.test(national) ? digits : null;
}
