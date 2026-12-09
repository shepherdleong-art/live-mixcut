/**
 * 架构收敛：旧语义批次任务与两代受控缓存代理退出运行。
 * 保留任务/尝试历史行，但取消仍可被调度器领取的旧任务；删除只服务旧执行器
 * 的请求/缓存表和语义矩阵表，避免升级后的数据根继续背负死表。
 */
export const LIVE_MIXCUT_SCHEMA_V24_SQL = `
UPDATE live_mixcut_tasks
SET status = CASE WHEN status IN ('queued', 'failed') THEN 'cancelled' ELSE status END,
    expectedState = 'stopped'
WHERE workType IN ('semantic_score', 'proxy_generate')
  AND status IN ('queued', 'running', 'failed');

DROP TABLE IF EXISTS live_mixcut_proxy_requests;
DROP TABLE IF EXISTS live_mixcut_proxy_cache_items;
DROP TABLE IF EXISTS live_mixcut_semantic_matrices;
`;

