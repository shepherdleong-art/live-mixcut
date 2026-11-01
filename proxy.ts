import { NextRequest, NextResponse } from 'next/server';
import { isSameOriginRequest } from './lib/same-origin-request.ts';

/**
 * Browser mutations must come from this loopback service. Local tools may
 * omit Origin; they keep working through the existing command-line contracts.
 */
export function proxy(request: NextRequest): NextResponse {
  const method = request.method.toUpperCase();
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && !isSameOriginRequest(request)) {
    return NextResponse.json(
      { error: 'cross_origin_request_denied', message: '不允许跨站修改本地工作台' },
      { status: 403, headers: { 'Cache-Control': 'no-store' } },
    );
  }
  return NextResponse.next();
}

export const config = {
  matcher: '/api/:path*',
};
