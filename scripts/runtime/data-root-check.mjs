#!/usr/bin/env node
// 启动前检查数据根能不能用。
//
// 桌面入口双击后，如果数据根不可用（最常见：数据根链接到移动硬盘，盘没插），
// 服务会在 getDb() 处带着一整屏堆栈崩掉，桌面端只表现为健康检查超时，
// 用户看到的就是「点了没反应」。这里在启动前用一句话说清楚。
//
// 退出码：0=可用（或首次使用，会按需创建）；1=不可用，理由已打印到 stderr。
// 判定逻辑只维护在 lib/data-root.ts，这里只负责读进程环境并输出。

// 直接传 URL 给 import()：项目路径含中文，手工拼 pathname 会被二次编码。
const { dataRoot, dataRootUnavailableReason } = await import(
  new URL('../../lib/data-root.ts', import.meta.url).href
);

const reason = dataRootUnavailableReason();
if (reason) {
  process.stderr.write(`${reason}\n`);
  process.exit(1);
}
process.stdout.write(`${dataRoot()}\n`);
