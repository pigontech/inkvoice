import { resolve4, resolve6 } from "node:dns/promises";

/** Resolves a hostname to the addresses a connection to it could reach.
 *  Injectable so a deployment can point at its own resolver, and so tests can
 *  exercise the private-range rules without depending on live DNS. */
export type AddressResolver = (hostname: string) => Promise<string[]>;

async function systemResolver(hostname: string): Promise<string[]> {
  const [v4, v6] = await Promise.all([
    resolve4(hostname).catch(() => [] as string[]),
    resolve6(hostname).catch(() => [] as string[]),
  ]);
  return [...v4, ...v6];
}

let addressResolver: AddressResolver = systemResolver;

/** Pass null to restore the system resolver. */
export function setAddressResolver(fn: AddressResolver | null): void {
  addressResolver = fn ?? systemResolver;
}

export interface ValidateUrlOptions {
  /**
   * When DNS cannot resolve the host, allow it anyway. Pass false for any URL
   * this server goes on to fetch (safeFetch does): a name this resolver cannot
   * see, such as an /etc/hosts entry, may still connect somewhere internal.
   */
  allowUnresolvable?: boolean;
}

/**
 * Validate a URL for safe fetching — rejects non-HTTPS and private/internal
 * IPs. Resolves with the addresses that were checked (the literal itself for
 * an IP host, none for an unresolvable host that `allowUnresolvable` let
 * through), so a caller can connect to exactly those and not look the name up
 * a second time (safeFetch does).
 */
export async function validateUrl(url: string, opts: ValidateUrlOptions = {}): Promise<string[]> {
  const { allowUnresolvable = true } = opts;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("Invalid URL");
  }

  if (parsed.protocol !== "https:") {
    throw new Error("Only HTTPS URLs are allowed");
  }

  const hostname = parsed.hostname;

  // Block obvious localhost / loopback
  if (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname === "127.0.0.1" ||
    hostname === "[::1]" ||
    hostname === "0.0.0.0"
  ) {
    throw new Error("URLs pointing to localhost are not allowed");
  }

  // A bare IP literal never reaches DNS, so check it directly. URL keeps IPv6
  // literals in brackets; strip them before parsing.
  const literal = hostname.startsWith("[") ? hostname.slice(1, -1) : hostname;
  if (isIpLiteral(literal)) {
    if (isPrivateIp(literal)) {
      throw new Error("URLs pointing to private/internal networks are not allowed");
    }
    return [literal];
  }

  // Resolve DNS and check for private IP ranges
  const allIps = await addressResolver(hostname).catch(() => [] as string[]);

  if (allIps.length === 0) {
    if (allowUnresolvable) return [];
    throw new Error("URL host could not be resolved");
  }

  for (const ip of allIps) {
    if (isPrivateIp(ip)) {
      throw new Error("URLs pointing to private/internal networks are not allowed");
    }
  }
  return allIps;
}

function isIpLiteral(host: string): boolean {
  if (host.includes(":")) return true;
  const parts = host.split(".");
  return parts.length === 4 && parts.every((p) => p !== "" && /^\d+$/.test(p) && Number(p) <= 255);
}

type AddressClass = "public" | "local" | "reserved";

/** Parse a dotted-quad IPv4 address into its four octets. */
function parseIpv4(ip: string): number[] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const octets = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : Number.NaN));
  return octets.every((o) => o >= 0 && o <= 255) ? octets : null;
}

/** Parse an IPv6 address (with `::` and an optional dotted IPv4 tail) into
 *  eight 16-bit groups. */
function parseIpv6(ip: string): number[] | null {
  let text = ip.toLowerCase();
  const zone = text.indexOf("%");
  if (zone !== -1) text = text.slice(0, zone);

  // A dotted IPv4 tail (::ffff:10.0.0.5) stands for the last two groups.
  const tail = text.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (tail) {
    const v4 = parseIpv4(tail[2]);
    if (!v4) return null;
    text = `${tail[1]}${((v4[0] << 8) | v4[1]).toString(16)}:${((v4[2] << 8) | v4[3]).toString(16)}`;
  }

  const halves = text.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null;
  const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill("0"), ...rest];
  if (groups.length !== 8 || !groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.map((g) => Number.parseInt(g, 16));
}

function classifyIpv4(o: number[]): AddressClass {
  const [a, b, c] = o;
  // Where a reverse proxy in front of this app would connect from.
  if (a === 127) return "local"; // loopback
  if (a === 10) return "local"; // private use
  if (a === 172 && b >= 16 && b <= 31) return "local";
  if (a === 192 && b === 168) return "local";
  if (a === 169 && b === 254) return "local"; // link-local, so cloud metadata
  if (a === 100 && b >= 64 && b <= 127) return "local"; // carrier-grade NAT
  // Not reachable on the public internet, so never a webhook target.
  if (a === 0) return "reserved"; // "this network"
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return "reserved"; // IETF, TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return "reserved"; // 6to4 relay anycast
  if (a === 198 && (b === 18 || b === 19)) return "reserved"; // benchmarking
  if (a === 198 && b === 51 && c === 100) return "reserved"; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return "reserved"; // TEST-NET-3
  if (a >= 224) return "reserved"; // multicast, 240/4 and broadcast
  return "public";
}

function classifyIpv6(g: number[]): AddressClass {
  const v4 = (hi: number, lo: number) => classifyIpv4([hi >> 8, hi & 255, lo >> 8, lo & 255]);
  const zeros = (from: number, to: number) => g.slice(from, to).every((x) => x === 0);

  if (zeros(0, 8)) return "reserved"; // ::
  if (zeros(0, 7) && g[7] === 1) return "local"; // ::1
  // ::ffff:a.b.c.d reaches a.b.c.d, so the IPv4 rules decide. WHATWG URL
  // parsing writes the tail in hex (::ffff:a00:5); both spellings parse here.
  if (zeros(0, 5) && g[5] === 0xffff) return v4(g[6], g[7]);
  if (zeros(0, 6)) return v4(g[6], g[7]); // deprecated IPv4-compatible ::a.b.c.d
  // NAT64 (64:ff9b::/96) and 6to4 (2002::/16) carry an IPv4 address that a
  // translator on the path will connect to.
  if (g[0] === 0x64 && g[1] === 0xff9b && zeros(2, 6)) return v4(g[6], g[7]);
  if (g[0] === 0x64 && g[1] === 0xff9b && g[2] === 1) return "reserved"; // local-use NAT64
  if (g[0] === 0x2002) return v4(g[1], g[2]);
  if (g[0] === 0x2001 && g[1] < 0x200) return "reserved"; // IETF block: Teredo, benchmarking, ORCHID
  if (g[0] === 0x2001 && g[1] === 0xdb8) return "reserved"; // documentation
  if (g[0] === 0x100 && zeros(1, 4)) return "reserved"; // discard-only
  if ((g[0] & 0xfe00) === 0xfc00) return "local"; // unique local fc00::/7
  if ((g[0] & 0xffc0) === 0xfe80) return "local"; // link-local fe80::/10
  if ((g[0] & 0xffc0) === 0xfec0) return "reserved"; // deprecated site-local
  if ((g[0] & 0xff00) === 0xff00) return "reserved"; // multicast
  if (g[0] === 0) return "reserved"; // the rest of ::/8
  return "public";
}

function classifyIp(ip: string): AddressClass {
  if (ip.includes(":")) {
    const groups = parseIpv6(ip);
    return groups ? classifyIpv6(groups) : "reserved";
  }
  const octets = parseIpv4(ip);
  return octets ? classifyIpv4(octets) : "reserved";
}

/** True for anything that is not a public unicast address. Unparseable input
 *  counts as private, so a malformed answer can never be fetched. */
export function isPrivateIp(ip: string): boolean {
  return classifyIp(ip) !== "public";
}

/** True for loopback, private-use, carrier-grade NAT, link-local and unique
 *  local addresses: the places a reverse proxy in front of this app connects
 *  from. Used to decide whether to believe X-Forwarded-For. */
export function isLocalNetworkAddress(ip: string): boolean {
  return classifyIp(ip) === "local";
}
