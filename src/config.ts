import { hostname as osHostname } from 'os';

import { InvalidConfigValueError } from './errors';

export enum LogLevel {
  DEBUG = 'DEBUG',
  INFO = 'INFO',
  WARN = 'WARN',
  ERROR = 'ERROR',
  FATAL = 'FATAL',
  PANIC = 'PANIC',
}

/** What the HTTP middlewares record as the caller's address. */
export enum ClientIpMode {
  // Keeps the network the caller comes from and drops the host part: enough to
  // recognise a scanner, not enough to single out a person.
  ANONYMIZED = 'anonymized',
  FULL = 'full',
  OFF = 'off',
}

export interface TracesSamplingConfig {
  // -1 = auto (100 % in dev, 20 % in prod); 0.0–1.0 for an explicit rate
  percentage: number;
  alwaysSampleErrors: boolean;
  alwaysSampleRoutes: string[];
  neverSampleRoutes: string[];
}

export interface LogsSamplingConfig {
  levels: LogLevel[];
  minHttpStatus: number;
  captureOnTraceError: boolean;
  alwaysCaptureRoutes: string[];
  neverCaptureRoutes: string[];
}

export interface SamplingConfig {
  traces: TracesSamplingConfig;
  logs: LogsSamplingConfig;
}

export interface Config {
  endpoint: string;
  // Derived from http:// scheme or localhost; disables TLS verification.
  insecure: boolean;
  service: string;
  token?: string;
  // Export protocol: 'http' (default) or 'grpc'
  protocol: string;
  sampling: SamplingConfig;
  // Timeout in milliseconds for OTLP exports (default: 5000)
  timeout: number;
  // Host this service runs on, labelling every export so a CPU or memory anomaly
  // on a host correlates with the traffic of the services running on it. Defaults
  // to os.hostname() — inside a container that is the container ID, so set
  // MIDDLE_MONITOR_HOSTNAME to the host as Middle-Monitor names it, otherwise
  // nothing joins the two sides.
  hostname?: string;
  // Stops the HTTP middlewares from submitting 5xx responses to the Errors view.
  // Set it when the application already reports its own errors, otherwise every
  // failure is recorded twice: once with the real cause, once with whatever the
  // response body carries. Panics/uncaught errors are still reported.
  disableHttpErrorReporting?: boolean;
  // What the HTTP middlewares record as the caller's address on each request log.
  // An IP address is personal data: the default keeps the network (203.0.113.0)
  // and drops the host part, which still tells a scanner apart from real traffic.
  // Set FULL only with a documented legal basis, OFF to record nothing.
  clientIp: ClientIpMode;
}

export function defaultSamplingConfig(): SamplingConfig {
  const percentage = 0.1;
  return {
    traces: {
      percentage,
      alwaysSampleErrors: true,
      alwaysSampleRoutes: [],
      neverSampleRoutes: ['/health', '/metrics', '/ready', '/healthz', '/readyz'],
    },
    logs: {
      levels: [LogLevel.ERROR, LogLevel.FATAL, LogLevel.PANIC],
      minHttpStatus: 500,
      captureOnTraceError: true,
      alwaysCaptureRoutes: [],
      neverCaptureRoutes: ['/health', '/metrics', '/ready', '/healthz', '/readyz'],
    },
  };
}

export function newConfig(
  endpoint: string,
  service: string,
  token?: string,
): Config {
  const ep = (endpoint || 'https://api.middlemonitor.io').replace(/\/$/, '');
  return {
    endpoint: ep,
    insecure: ep.startsWith('http://'),
    service,
    token,
    protocol: 'http',
    sampling: defaultSamplingConfig(),
    timeout: 5000,
    hostname: defaultHostname(),
    clientIp: ClientIpMode.ANONYMIZED,
  };
}

/**
 * Host label for exports: MIDDLE_MONITOR_HOSTNAME when the deployment sets it,
 * the OS hostname otherwise. Resolved here rather than in configFromEnv alone so
 * initWithConfig, which never reads the environment, still labels its exports
 * with the right host. Empty when unresolvable, so the attribute is left out
 * rather than sent blank — an empty host matches nothing.
 */
export function defaultHostname(): string {
  const fromEnv = (process.env.MIDDLE_MONITOR_HOSTNAME || '').trim();
  if (fromEnv) return fromEnv;
  return osHostname() || '';
}

export function configFromEnv(): Config {
  const endpoint =
    process.env.MIDDLE_MONITOR_API_URL ||
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT ||
    'https://api.middlemonitor.io';

  const service =
    process.env.MIDDLE_MONITOR_SERVICE ||
    process.env.OTEL_SERVICE_NAME ||
    'unknown';

  let token = process.env.MIDDLE_MONITOR_TOKEN;
  if (!token) {
    const headersStr = process.env.OTEL_EXPORTER_OTLP_HEADERS || '';
    if (headersStr.includes('=')) {
      for (const part of headersStr.split(',')) {
        const [k, v] = part.trim().split('=', 2);
        if (k?.toLowerCase() === 'authorization' && v) {
          token = v.replace(/^Bearer /, '');
          break;
        }
      }
    }
  }

  const protocol =
    process.env.MIDDLE_MONITOR_PROTOCOL ||
    process.env.OTEL_EXPORTER_OTLP_PROTOCOL ||
    'http';

  const cfg = newConfig(endpoint, service, token);
  cfg.protocol = protocol;

  const disableHttpErrors = process.env.MIDDLE_MONITOR_DISABLE_HTTP_ERROR_REPORTING;
  if (disableHttpErrors !== undefined) {
    cfg.disableHttpErrorReporting = disableHttpErrors.trim() === 'true';
  }

  const clientIpStr = process.env.MIDDLE_MONITOR_CLIENT_IP;
  if (clientIpStr) {
    const mode = clientIpStr.trim().toLowerCase() as ClientIpMode;
    if (!Object.values(ClientIpMode).includes(mode)) {
      throw new InvalidConfigValueError(`MIDDLE_MONITOR_CLIENT_IP must be anonymized, full or off, got ${clientIpStr}`);
    }
    cfg.clientIp = mode;
  }

  const tracesPctStr = process.env.MIDDLE_MONITOR_TRACES_SAMPLING;
  if (tracesPctStr !== undefined) {
    const pct = parseFloat(tracesPctStr);
    if (pct < -1 || pct > 1 || isNaN(pct)) {
      throw new InvalidConfigValueError(`MIDDLE_MONITOR_TRACES_SAMPLING must be between -1 and 1, got ${tracesPctStr}`);
    }
    cfg.sampling.traces.percentage = pct;
  }

  const logsLevelsStr = process.env.MIDDLE_MONITOR_LOGS_LEVELS;
  if (logsLevelsStr) {
    const levels: LogLevel[] = [];
    for (const lvl of logsLevelsStr.split(',')) {
      const upper = lvl.trim().toUpperCase() as LogLevel;
      if (!Object.values(LogLevel).includes(upper)) {
        throw new InvalidConfigValueError(`Invalid log level in MIDDLE_MONITOR_LOGS_LEVELS: ${lvl}`);
      }
      levels.push(upper);
    }
    if (levels.length > 0) {
      cfg.sampling.logs.levels = levels;
    }
  }

  const minStatusStr = process.env.MIDDLE_MONITOR_LOGS_MIN_HTTP_STATUS;
  if (minStatusStr) {
    cfg.sampling.logs.minHttpStatus = parseInt(minStatusStr, 10);
  }

  return cfg;
}

export function shouldSampleTrace(cfg: Config, route: string, hasError: boolean): boolean {
  const traces = cfg.sampling.traces;

  for (const pattern of traces.neverSampleRoutes) {
    if (matchesRoute(route, pattern)) {
      if (traces.alwaysSampleErrors && hasError) return true;
      return false;
    }
  }

  for (const pattern of traces.alwaysSampleRoutes) {
    if (matchesRoute(route, pattern)) return true;
  }

  if (traces.alwaysSampleErrors && hasError) return true;

  let pct = traces.percentage;
  if (pct < 0) {
    pct = defaultSamplingConfig().traces.percentage;
  }

  if (pct >= 1.0) return true;
  if (pct <= 0) return false;
  return Math.random() < pct;
}

export function shouldSampleLog(
  cfg: Config,
  route: string,
  level: LogLevel,
  httpStatus: number,
  traceHasError: boolean,
): boolean {
  const logs = cfg.sampling.logs;

  for (const pattern of logs.neverCaptureRoutes) {
    if (matchesRoute(route, pattern)) {
      if (logs.minHttpStatus > 0 && httpStatus >= logs.minHttpStatus) return true;
      return false;
    }
  }

  for (const pattern of logs.alwaysCaptureRoutes) {
    if (matchesRoute(route, pattern)) return true;
  }

  if (logs.minHttpStatus > 0 && httpStatus >= logs.minHttpStatus) return true;
  if (logs.levels.includes(level)) return true;
  if (logs.captureOnTraceError && traceHasError) return true;

  return false;
}

function matchesRoute(route: string, pattern: string): boolean {
  if (route === pattern) return true;
  if (pattern.includes('*')) {
    const regex = new RegExp('^' + pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$');
    return regex.test(route);
  }
  return false;
}
