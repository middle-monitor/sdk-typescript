import { describe, it, expect } from 'vitest';
import { resolveClientIp } from '../clientIp';
import { ClientIpMode, newConfig } from '../config';

function cfgWith(mode: ClientIpMode) {
  const cfg = newConfig('http://localhost:19999', 'svc', 'tok');
  cfg.clientIp = mode;
  return cfg;
}

describe('resolveClientIp', () => {
  // The whole point of recording the address is telling a scanner apart from real
  // traffic. Behind a proxy the socket only shows the proxy, so reading it alone
  // labels every request with the reverse proxy and the signal is lost.
  it('prefers the proxy headers over the socket address', () => {
    const cfg = cfgWith(ClientIpMode.FULL);
    const cases: Array<[Record<string, string>, string]> = [
      [{ 'cf-connecting-ip': '203.0.113.7', 'x-forwarded-for': '198.51.100.4' }, '203.0.113.7'],
      [{ 'x-forwarded-for': '203.0.113.7, 198.51.100.4, 127.0.0.1' }, '203.0.113.7'],
      [{ 'x-real-ip': '203.0.113.7' }, '203.0.113.7'],
      [{}, '192.0.2.1'],
    ];
    for (const [headers, want] of cases) {
      expect(resolveClientIp(cfg, headers, '192.0.2.1')).toBe(want);
    }
  });

  // Node hands IPv4 sockets over as IPv4-mapped IPv6; without unmapping them the
  // anonymised value would keep the whole address in the last 32 bits.
  it('unmaps IPv4-mapped IPv6 socket addresses', () => {
    expect(resolveClientIp(cfgWith(ClientIpMode.FULL), {}, '::ffff:203.0.113.42')).toBe('203.0.113.42');
    expect(resolveClientIp(cfgWith(ClientIpMode.ANONYMIZED), {}, '::ffff:203.0.113.42')).toBe('203.0.113.0');
  });

  // The default must not store an address that identifies a person: only the
  // network it came from, which is what makes two hits recognisably the same scan.
  it('drops the host part by default', () => {
    const cfg = newConfig('http://localhost:19999', 'svc', 'tok');
    expect(cfg.clientIp).toBe(ClientIpMode.ANONYMIZED);
    expect(resolveClientIp(cfg, { 'x-forwarded-for': '203.0.113.42' })).toBe('203.0.113.0');
    expect(resolveClientIp(cfg, { 'x-forwarded-for': '2001:db8:1234:5678::1' })).toBe('2001:db8:1234::');
    expect(resolveClientIp(cfg, { 'x-forwarded-for': '2001:db8::1' })).toBe('2001:db8::');
  });

  // Off means nothing is recorded — a deployment that turns collection off must
  // not leak the address through the socket fallback.
  it('records nothing when off', () => {
    expect(resolveClientIp(cfgWith(ClientIpMode.OFF), { 'x-forwarded-for': '203.0.113.42' }, '192.0.2.1')).toBe('');
  });

  // A forwarded header is caller-controlled: anything that is not an address is
  // dropped rather than stored, so the attribute never carries injected text.
  it('drops an unparseable address', () => {
    expect(resolveClientIp(cfgWith(ClientIpMode.FULL), { 'x-forwarded-for': 'not-an-ip' })).toBe('');
  });
});
