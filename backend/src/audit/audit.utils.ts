import type { Request } from 'express';

export function getRequestMetadata(req: Request): { ipAddress: string | null; userAgent: string | null } {
  const forwarded = req.headers['x-forwarded-for'];
  const ipAddress = Array.isArray(forwarded)
    ? forwarded[0]?.split(',')[0]?.trim()
    : typeof forwarded === 'string'
      ? forwarded.split(',')[0]?.trim()
      : req.ip ?? null;
  const userAgent = req.get('user-agent') ?? null;

  return {
    ipAddress: ipAddress || null,
    userAgent,
  };
}
