import { NextResponse } from "next/server";
import { json, requireRole } from "@/lib/auth";
import { HttpError, handle, readBody, text } from "@/lib/http";

// Only Google's own domains are fetched: short links (maps.app.goo.gl, goo.gl/maps) and google.<tld>/maps pages.
const GOOGLE_HOST = /^(maps\.app\.goo\.gl|goo\.gl|(www\.|maps\.)?google\.[a-z]{2,3}(\.[a-z]{2})?)$/i;
const BROWSER_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36",
  "Accept-Language": "en-IN,en;q=0.9",
};

const COORD_PATTERNS = [
  /!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/, // the pin itself (more exact than the map centre)
  /@(-?\d+\.\d+),(-?\d+\.\d+)/,
  /[?&](?:q|ll|query|center|destination|daddr)=(?:loc:)?(-?\d+\.\d+)(?:,|%2C)\s*(-?\d+\.\d+)/i,
  /\/maps\/(?:place|search|dir)\/(-?\d+\.\d+)(?:,|%2C)\+?(-?\d+\.\d+)/i,
];
// Inside a Google Maps page the place appears as [null,null,lat,lng] or in a static-map "center=lat%2Clng".
const HTML_PATTERNS = [...COORD_PATTERNS, /center=(-?\d+\.\d+)%2C(-?\d+\.\d+)/, /\[null,null,(-?\d+\.\d+),(-?\d+\.\d+)\]/];

const safeDecode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };

const valid = (c: { lat: number; lng: number }) => Number.isFinite(c.lat) && Number.isFinite(c.lng) && Math.abs(c.lat) <= 90 && Math.abs(c.lng) <= 180 && !(c.lat === 0 && c.lng === 0);

function extractLatLng(textToSearch: string, patterns = COORD_PATTERNS): { lat: number; lng: number } | null {
  for (const re of patterns) {
    const m = textToSearch.match(re);
    if (m) {
      const c = { lat: Number(m[1]), lng: Number(m[2]) };
      if (valid(c)) return c;
    }
  }
  return null;
}

/** Google's "share" links put the pin's label in the /place/<name>/ path segment, if the link came from a named place. */
function extractPlaceName(url: string): string | undefined {
  const m = url.match(/\/maps\/place\/([^/@?]+)/);
  if (!m) return undefined;
  const name = safeDecode(m[1].replace(/\+/g, " ")).trim();
  return name && !/^-?\d+\.\d+,\s*-?\d+\.\d+$/.test(name) ? name : undefined;
}

/** The searched text of ?q=/?query= links, used when no coordinates are in the link. */
function extractQuery(url: URL): string | undefined {
  const q = url.searchParams.get("q") ?? url.searchParams.get("query") ?? url.searchParams.get("destination");
  return q && !/^-?\d+\.\d+,\s*-?\d+\.\d+$/.test(q.trim()) ? q.trim() : undefined;
}

/** Google sometimes sends server requests to a cookie-consent page; the real maps URL is in its "continue" parameter. */
function unwrapConsent(url: string): string {
  try {
    const u = new URL(url);
    if (u.hostname.startsWith("consent.")) return u.searchParams.get("continue") ?? url;
  } catch {}
  return url;
}

interface Address { line1?: string; city?: string; state?: string; pincode?: string }

const NOMINATIM_HEADERS = { "User-Agent": "distributor-app/1.0 (internal sales tool)" };

function toAddress(a: Record<string, string> | undefined): Address | undefined {
  if (!a) return undefined;
  // OSM India often tags a city locality (e.g. Navrangpura, Ahmedabad) as a "village" and leaves "city" empty,
  // so the district (state_district) is the better "city", and the locality goes into the address line.
  const city = a.city || a.town || a.state_district || a.village || a.municipality || a.county;
  const parts = [
    a.amenity || a.shop || a.office || a.building,
    [a.house_number, a.road].filter(Boolean).join(" "),
    a.neighbourhood || a.residential || a.quarter,
    a.suburb || a.hamlet,
    a.village || a.city_district || a.town,
  ];
  // Drop empties and repeats (case-insensitive), and never repeat the city in the line.
  const seen = new Set<string>([String(city ?? "").toLowerCase()]);
  const line = parts.filter((x): x is string => {
    const k = (x ?? "").trim().toLowerCase();
    if (!k || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const pin = a.postcode?.replace(/\s+/g, "");
  return {
    line1: line.join(", ") || undefined,
    city,
    state: a.state,
    pincode: pin && /^\d{6}$/.test(pin) ? pin : undefined,
  };
}

async function nominatimReverse(lat: number, lng: number, zoom: number): Promise<Record<string, string> | undefined> {
  const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}&zoom=${zoom}&addressdetails=1&accept-language=en`;
  const res = await fetch(url, { headers: NOMINATIM_HEADERS, signal: AbortSignal.timeout(6000) }).catch(() => null);
  if (!res?.ok) return undefined;
  const data = await res.json().catch(() => null) as { address?: Record<string, string> } | null;
  return data?.address;
}

/**
 * Free reverse geocoding via OSM Nominatim (same provider as the map tiles); a custom User-Agent is required by its usage policy.
 * Many Indian places have no pincode on the exact spot, so if it is missing we ask again for the wider area.
 */
async function reverseGeocode(lat: number, lng: number): Promise<Address | undefined> {
  const exact = await nominatimReverse(lat, lng, 18);
  const address = toAddress(exact);
  if (address && !address.pincode) {
    for (const zoom of [16, 14]) {
      const wider = toAddress(await nominatimReverse(lat, lng, zoom));
      if (wider?.pincode) { address.pincode = wider.pincode; break; }
    }
  }
  return address;
}

/** For links that only carry a searched name/address: look it up on Nominatim. */
async function forwardGeocode(query: string): Promise<{ lat: number; lng: number } | null> {
  const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=in&q=${encodeURIComponent(query)}`;
  const res = await fetch(url, { headers: NOMINATIM_HEADERS, signal: AbortSignal.timeout(6000) }).catch(() => null);
  if (!res?.ok) return null;
  const rows = await res.json().catch(() => null) as { lat: string; lon: string }[] | null;
  const c = rows?.[0] ? { lat: Number(rows[0].lat), lng: Number(rows[0].lon) } : null;
  return c && valid(c) ? c : null;
}

interface TextAddress { name: string; line1?: string; city?: string; state?: string; pincode?: string; parts: string[] }

/** "Hotel X, 4th Floor, CG Rd, Ahmedabad, Gujarat 380006" -> name, address line, city, state, pincode. */
function parseGoogleAddress(full: string): TextAddress | null {
  const segs = full.split(",").map((x) => x.trim()).filter(Boolean);
  if (segs.at(-1)?.toLowerCase() === "india") segs.pop();
  const last = segs.at(-1) ?? "";
  const m = last.match(/^([A-Za-z .&-]+?)\s+(\d{3}\s?\d{3})$/);
  if (!m || segs.length < 3) return null;
  const state = m[1].trim();
  const pincode = m[2].replace(/\s/g, "");
  const city = segs.at(-2);
  const parts = segs.slice(1, -2);
  return { name: segs[0], line1: parts.join(", ") || undefined, city, state, pincode, parts };
}

/** Most exact first: the place by name, then each road/area part of the address, then the pincode area. */
function geocodeQueries(a: TextAddress): string[] {
  const tail = [a.city, a.pincode].filter(Boolean).join(", ");
  const roadLike = /\b(road|rd|marg|street|st|highway|hwy|cross|circle|cir|chowk|nagar|society|colony|park|market|bazaar|gam|village|vas|pol)\b/i;
  const noise = /^(near|opp|opposite|above|below|behind|beside|shop|floor|\d+(st|nd|rd|th) floor|[a-z]?\d+[/-]?[a-z0-9/-]*$)/i;
  const useful = a.parts.filter((p) => !noise.test(p));
  const ordered = [...useful.filter((p) => roadLike.test(p)), ...useful.filter((p) => !roadLike.test(p))];
  const q = [`${a.name}, ${a.city ?? ""}`, ...ordered.map((p) => `${p}, ${tail}`)];
  const unique = Array.from(new Set(q)).slice(0, 4);
  if (a.pincode) unique.push(`${a.pincode}, ${a.city ?? ""}, India`);
  return unique;
}

/**
 * Resolves a Google Maps link (short or full, or the whole text copied from Google Maps' Share button)
 * to coordinates, a place name and an address for autofilling the customer form.
 */
export const POST = handle(async (req) => {
  const auth = requireRole(req, "admin", "salesperson");
  if (auth instanceof NextResponse) return auth;

  const body = await readBody(req);
  const pasted = text(body.url, "url", { max: 2000 })!;
  // The Share button copies "Shop name\nhttps://maps.app.goo.gl/..."; take the first link in the text.
  const link = pasted.match(/https?:\/\/\S+/i)?.[0]?.replace(/[)\].,]+$/, "") ?? pasted.trim();

  let parsed: URL;
  try {
    parsed = new URL(link.replace(/^http:/i, "https:"));
  } catch {
    // Plain "lat, lng" pasted instead of a link.
    const c = extractLatLng(`@${pasted.replace(/\s+/g, "")}`);
    if (!c) throw new HttpError(400, "Paste a Google Maps link (Share > Copy link)");
    return json({ ...c, address: await reverseGeocode(c.lat, c.lng) });
  }
  if (!GOOGLE_HOST.test(parsed.hostname) || (parsed.hostname.toLowerCase() === "goo.gl" && !parsed.pathname.startsWith("/maps"))) {
    throw new HttpError(400, "Only Google Maps links are supported");
  }

  // 1) Coordinates already in the pasted link: no need to ask Google.
  let finalUrl = parsed.toString();
  let coords = extractLatLng(safeDecode(finalUrl));
  let html = "";
  if (!coords) {
    // 2) Follow the short link to the full maps URL, then look in that URL and, if needed, the page.
    // Redirects are followed by hand: Next.js's fetch can lose the final URL (res.url comes back empty),
    // and the coordinates are usually right there in Google's Location header.
    const deadline = Date.now() + 10_000;
    for (let hop = 0; hop < 6 && !coords; hop++) {
      const res = await fetch(finalUrl, {
        redirect: "manual", cache: "no-store", headers: BROWSER_HEADERS,
        signal: AbortSignal.timeout(Math.max(1000, deadline - Date.now())),
      }).catch(() => null);
      if (!res) break;
      const location = res.headers.get("location");
      if (res.status >= 300 && res.status < 400 && location) {
        finalUrl = unwrapConsent(new URL(location, finalUrl).toString());
        coords = extractLatLng(safeDecode(finalUrl));
        continue;
      }
      if (res.ok) {
        html = (await res.text().catch(() => "")).slice(0, 2_000_000);
        coords = extractLatLng(html, HTML_PATTERNS);
      }
      break;
    }
    if (!coords) console.warn("maps/resolve: no coordinates found", { link: parsed.toString(), finalUrl: finalUrl.slice(0, 300), htmlBytes: html.length });
  }

  let finalParsed: URL | null = null;
  try { finalParsed = new URL(finalUrl); } catch {}
  const rawName = extractPlaceName(finalUrl) ?? (finalParsed ? extractQuery(finalParsed) : undefined);
  // Links shared from the Google Maps app carry "Shop, street, area, City, State 380006" but no coordinates.
  const textAddress = rawName ? parseGoogleAddress(rawName) : null;
  const placeName = textAddress?.name ?? rawName?.split(",")[0]?.trim();

  // 3) Only a name/address in the link: find it on the map from that text (pin is approximate).
  let approximate = false;
  if (!coords) {
    const queries = textAddress ? geocodeQueries(textAddress) : rawName ? [rawName] : [];
    for (const [i, q] of queries.entries()) {
      if (i > 0) await new Promise((r) => setTimeout(r, 1000)); // Nominatim allows 1 request a second
      coords = await forwardGeocode(q);
      if (coords) break;
    }
    approximate = !!coords;
  }
  if (!coords) {
    throw new HttpError(422, "Couldn't find a location in that link. Set the pin on the map or tap \"Use my current location\".");
  }

  // Google's own address text is better than OpenStreetMap's; use OSM only for what Google's text lacks.
  const osm = await reverseGeocode(coords.lat, coords.lng);
  const address = {
    line1: textAddress?.line1 || osm?.line1,
    city: textAddress?.city || osm?.city,
    state: textAddress?.state || osm?.state,
    pincode: textAddress?.pincode || osm?.pincode,
  };
  return json({ ...coords, placeName, address, approximate });
});
