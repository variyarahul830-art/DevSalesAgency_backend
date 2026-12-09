/**
 * Normalises a phone number to the WhatsApp format: country code + number, digits only
 * (e.g. "98250 11111" -> "919825011111"). Returns null if it cannot be a valid number.
 */
export function normalizePhone(input: string, defaultCountryCode = process.env.DEFAULT_COUNTRY_CODE || "91"): string | null {
  let digits = input.replace(/[^\d+]/g, "");
  if (digits.startsWith("+")) digits = digits.slice(1);
  else if (digits.startsWith("00")) digits = digits.slice(2);
  else {
    digits = digits.replace(/^0+/, "");
    if (digits.length === 10) digits = defaultCountryCode + digits;
  }
  if (!/^\d{11,15}$/.test(digits)) return null;
  // Indian mobiles are 91 + 10 digits starting 6-9.
  if (digits.startsWith("91") && !/^91[6-9]\d{9}$/.test(digits)) return null;
  return digits;
}
