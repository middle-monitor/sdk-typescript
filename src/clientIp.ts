import { isIP } from 'net';

import { ClientIpMode, type Config } from './config';

/**
 * Read in order, before falling back to the socket address. Behind a proxy
 * (Caddy, nginx, Cloudflare) the socket only ever shows the proxy.
 */
const FORWARDED_HEADERS = ['cf-connecting-ip', 'true-client-ip', 'x-forwarded-for', 'x-real-ip'];

const V4_MAPPED = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i;

type Headers = Record<string, string | string[] | undefined>;

/**
 * Returns the caller address to record for this request, already reduced to what
 * cfg.clientIp allows. Empty means nothing is recorded — an unparseable address
 * is dropped rather than stored raw.
 */
export function resolveClientIp(cfg: Config, headers: Headers, socketAddress?: string): string {
  if (cfg.clientIp === ClientIpMode.OFF) return '';

  let raw = forwardedClientIp(headers) || (socketAddress || '').trim();
  raw = raw.replace(/^\[|\]$/g, '');

  const mapped = V4_MAPPED.exec(raw);
  if (mapped) raw = mapped[1];

  const version = isIP(raw);
  if (version === 0) return '';
  if (cfg.clientIp === ClientIpMode.FULL) return raw;
  return version === 4 ? anonymizeIpv4(raw) : anonymizeIpv6(raw);
}

/** Returns the first address a proxy put in the request, or ''. */
function forwardedClientIp(headers: Headers): string {
  for (const name of FORWARDED_HEADERS) {
    const value = headers[name];
    const raw = (Array.isArray(value) ? value[0] : value || '').trim();
    if (!raw) continue;
    // x-forwarded-for is a chain: the client is the leftmost entry.
    const first = raw.split(',')[0].trim();
    if (first) return first;
  }
  return '';
}

/** Zeroes the last octet: the network is kept, the host part is not. */
function anonymizeIpv4(ip: string): string {
  const parts = ip.split('.');
  parts[3] = '0';
  return parts.join('.');
}

/** Keeps the /48 a subscriber is assigned and zeroes the last 80 bits. */
function anonymizeIpv6(ip: string): string {
  let groups: string[];
  if (ip.includes('::')) {
    const [head, tail = ''] = ip.split('::');
    const headGroups = head ? head.split(':') : [];
    const tailGroups = tail ? tail.split(':') : [];
    const missing = 8 - headGroups.length - tailGroups.length;
    groups = [...headGroups, ...new Array(missing).fill('0'), ...tailGroups];
  } else {
    groups = ip.split(':');
  }

  const kept = groups.slice(0, 3).map((g) => parseInt(g || '0', 16).toString(16));
  while (kept.length > 0 && kept[kept.length - 1] === '0') kept.pop();
  return kept.join(':') + '::';
}
