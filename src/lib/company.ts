/** Fixed company details printed on every invoice. Do not make these configurable per invoice. */
export const COMPANY = {
  name: "DEV Sales Agency",
  signatoryName: "DEV SALES AGENCY",
  addressLines: ["B-2 Paradies Park Naroda Dahegam Road, Nr.", "Sunrise Duplex, Naroda, Ahmedabad"],
  gstin: "24AYAPP7085N1ZV",
  stateCode: "24",
  invoicePrefix: "DEV",
  terms: [
    "1.Goods once sold can not be taken back.",
    "2.Subject to ahmedabad juridiction",
    "3.CHEQUE RETURN CHARGE AT RS. 200/-",
  ],
} as const;

/** GST state code and short code for each state / UT, used for IGST and the customer address block. */
const STATES: { name: string; code: string; abbr: string }[] = [
  { name: "jammu and kashmir", code: "01", abbr: "JK" }, { name: "himachal pradesh", code: "02", abbr: "HP" },
  { name: "punjab", code: "03", abbr: "PB" }, { name: "chandigarh", code: "04", abbr: "CH" },
  { name: "uttarakhand", code: "05", abbr: "UK" }, { name: "haryana", code: "06", abbr: "HR" },
  { name: "delhi", code: "07", abbr: "DL" }, { name: "rajasthan", code: "08", abbr: "RJ" },
  { name: "uttar pradesh", code: "09", abbr: "UP" }, { name: "bihar", code: "10", abbr: "BR" },
  { name: "sikkim", code: "11", abbr: "SK" }, { name: "arunachal pradesh", code: "12", abbr: "AR" },
  { name: "nagaland", code: "13", abbr: "NL" }, { name: "manipur", code: "14", abbr: "MN" },
  { name: "mizoram", code: "15", abbr: "MZ" }, { name: "tripura", code: "16", abbr: "TR" },
  { name: "meghalaya", code: "17", abbr: "ML" }, { name: "assam", code: "18", abbr: "AS" },
  { name: "west bengal", code: "19", abbr: "WB" }, { name: "jharkhand", code: "20", abbr: "JH" },
  { name: "odisha", code: "21", abbr: "OD" }, { name: "chhattisgarh", code: "22", abbr: "CG" },
  { name: "madhya pradesh", code: "23", abbr: "MP" }, { name: "gujarat", code: "24", abbr: "GJ" },
  { name: "dadra and nagar haveli and daman and diu", code: "26", abbr: "DD" },
  { name: "maharashtra", code: "27", abbr: "MH" }, { name: "karnataka", code: "29", abbr: "KA" },
  { name: "goa", code: "30", abbr: "GA" }, { name: "lakshadweep", code: "31", abbr: "LD" },
  { name: "kerala", code: "32", abbr: "KL" }, { name: "tamil nadu", code: "33", abbr: "TN" },
  { name: "puducherry", code: "34", abbr: "PY" }, { name: "andaman and nicobar islands", code: "35", abbr: "AN" },
  { name: "telangana", code: "36", abbr: "TS" }, { name: "andhra pradesh", code: "37", abbr: "AP" },
  { name: "ladakh", code: "38", abbr: "LA" },
];

const norm = (s: string) => s.toLowerCase().replace(/&/g, "and").replace(/[^a-z ]/g, " ").replace(/\s+/g, " ").trim();

export function findState(name: string | null | undefined) {
  const n = norm(name ?? "");
  if (!n) return null;
  return STATES.find((s) => s.name === n || s.abbr.toLowerCase() === n) ?? null;
}

/** Customer's GST state code: from the GSTIN when present, otherwise from the state name. */
export function customerStateCode(gstNumber: string | null | undefined, state: string | null | undefined): string | null {
  const m = /^(\d{2})/.exec((gstNumber ?? "").trim());
  return m ? m[1] : (findState(state)?.code ?? null);
}

/** IGST applies when the customer is in another state. Unknown state is treated as same-state (CGST + SGST). */
export function isInterState(gstNumber: string | null | undefined, state: string | null | undefined): boolean {
  const code = customerStateCode(gstNumber, state);
  return code !== null && code !== COMPANY.stateCode;
}

const ONES = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve",
  "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

function below1000(n: number): string {
  const parts: string[] = [];
  if (n >= 100) {
    parts.push(`${ONES[Math.floor(n / 100)]} Hundred`);
    n %= 100;
  }
  if (n >= 20) parts.push(TENS[Math.floor(n / 10)] + (n % 10 ? ` ${ONES[n % 10]}` : ""));
  else if (n > 0) parts.push(ONES[n]);
  return parts.join(" And ");
}

/** "One Hundred And Twenty Rupees Only", using the Indian crore / lakh / thousand grouping. */
export function amountInWords(amount: number): string {
  const total = Math.round(amount * 100);
  let rupees = Math.floor(total / 100);
  const paise = total % 100;
  const groups: [number, string][] = [[10000000, "Crore"], [100000, "Lakh"], [1000, "Thousand"]];
  const parts: string[] = [];
  for (const [size, label] of groups) {
    if (rupees >= size) {
      parts.push(`${below1000(Math.floor(rupees / size))} ${label}`);
      rupees %= size;
    }
  }
  if (rupees > 0) parts.push(below1000(rupees));
  const words = parts.length ? parts.join(" ") : "Zero";
  return paise ? `${words} Rupees And ${below1000(paise)} Paise Only` : `${words} Rupees Only`;
}
