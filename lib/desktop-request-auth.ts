import { timingSafeEqual } from 'node:crypto';
import type { NextRequest } from 'next/server';

/**
 * 桌面主进程与回环服务之间的共享鉴权。
 *
 * 只有桌面壳启动的服务（CREATIVE_STUDIO_DESKTOP=1）同时携带与主进程一致的
 * 随机密钥时才放行。key 不存在、为空、长度不同或内容不同一律拒绝；比较用
 * timingSafeEqual，避免按字节提前返回泄露密钥长度或内容。
 *
 * 渲染进程拿不到这个密钥，因此公开网页永远无法调用只属于主进程的接口。
 */
export function isDesktopRequestAuthorized(request: NextRequest): boolean {
  if (process.env.CREATIVE_STUDIO_DESKTOP !== '1') return false;
  const provided = request.headers.get('x-creative-studio-desktop-secret');
  const expected = process.env.CREATIVE_STUDIO_DESKTOP_SECRET;
  if (!provided || !expected) return false;
  const providedBytes = Buffer.from(provided, 'utf8');
  const expectedBytes = Buffer.from(expected, 'utf8');
  return providedBytes.length === expectedBytes.length
    && timingSafeEqual(providedBytes, expectedBytes);
}

/** 桌面回环接口统一不缓存：鉴权结果和素材状态都随本机文件变化。 */
export const DESKTOP_NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const;
