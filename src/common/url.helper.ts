/**
 * Resolve the public base URL of the application.
 * Priority:
 * 1. Environment variable (`APP_URL`, `BASE_URL`, or `DOMAIN_URL`)
 * 2. Request proxy/host headers (`x-forwarded-proto` + `x-forwarded-host`, or `protocol` + `host`)
 * 3. Fallback `http://localhost:<PORT || 4000>`
 */
export function resolveBaseUrl(
  req?: { protocol?: string; headers?: Record<string, any>; host?: string } | null,
): string {
  const envUrl = (process.env.APP_URL || process.env.BASE_URL || process.env.DOMAIN_URL || '').trim().replace(/\/+$/, '');
  if (envUrl && envUrl !== 'http:' && envUrl !== 'https:') {
    if (/^https?:\/\//i.test(envUrl)) return envUrl;
    return `https://${envUrl}`;
  }

  if (req) {
    const forwardedProto = String(req.headers?.['x-forwarded-proto'] || '').split(',')[0].trim();
    const proto = forwardedProto || req.protocol || 'http';
    const forwardedHost = String(req.headers?.['x-forwarded-host'] || '').split(',')[0].trim();
    const host = forwardedHost || req.headers?.host || req.host || '';
    if (host) {
      return `${proto}://${host}`;
    }
  }

  const port = process.env.PORT || '4000';
  return `http://localhost:${port}`;
}
