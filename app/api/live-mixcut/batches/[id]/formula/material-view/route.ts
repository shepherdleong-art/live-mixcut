import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { assertFormulaApiReady } from '@/lib/live-mixcut/formula/runtime-readiness';
import { readFormulaMaterialView } from '@/lib/live-mixcut/formula/material-view';
import { assertFormulaBatch } from '@/lib/live-mixcut/formula/collection-store';
import { verifyAssetSources } from '@/lib/live-mixcut/media-catalog';
import { BatchDomainError } from '@/lib/live-mixcut/errors';
import { sanitizeMessage } from '@/lib/log-sanitize';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '../../../response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 统一素材资料视图（票 02）：
 * 按素材身份去重、保留全部来源与旧编号别名、兼容旧资料字段的只读入口。
 * 旧消费方仍走 materials 与 material-notes 两个入口，行为不变。
 *
 * 读取前用来源核验快速路径刷新健康状态：身份未变只 stat，不重复整文件
 * 哈希；原片离线/变化时界面才能显示明确提示和重新定位入口。
 */
export async function GET(request: NextRequest, route: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await route.params;
    const projectId = request.nextUrl.searchParams.get('projectId');
    if (!projectId) throw new BatchDomainError('invalid_input', '缺少项目');
    await assertFormulaApiReady();
    const db = getDb();
    assertFormulaBatch(db, projectId, id);
    const bindings = db.prepare(`SELECT DISTINCT b.assetId FROM live_mixcut_formula_asset_bindings b
      JOIN live_mixcut_formula_collections c ON c.id=b.collectionId
      JOIN live_mixcut_assets a ON a.id=b.assetId AND a.projectId=c.projectId
      WHERE c.projectId=? AND c.batchId=?`)
      .all(projectId, id) as Array<{ assetId: string }>;
    await Promise.all(bindings.map(({ assetId }) => verifyAssetSources(db, assetId).catch(error => {
        // 明确降级：单个来源核验失败只影响健康提示，不阻断整页资料读取。
        // 日志只留脱敏原因和素材身份，不记录原片路径。
        const reason = sanitizeMessage(error instanceof Error ? error.message : String(error))
          .replace(/\s+/g, ' ').trim().slice(0, 200);
        console.warn(`[material-view] 来源核验失败，已跳过该来源（assetId=${assetId}）：${reason || '未知原因'}`);
      })));
    return NextResponse.json(readFormulaMaterialView(db, projectId, id), { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) { return batchRouteErrorResponse(error, 'formula_material_view_read_failed', '无法读取素材资料'); }
}
