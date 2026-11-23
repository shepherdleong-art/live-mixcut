/**
 * 平台标注：把素材文件名里的写法换算成写文案和配镜用的平台。
 *
 * 文件名第 4 段（按 `_` 切分，从 0 数）是平台标注，多个平台用「-」连接。
 * 「抖快」算抖音；「淘宝信息流」「小红书」「详情页」照原名；
 * 「全平台」或没写表示不限（空数组）。认不出的写法忽略，不报错。
 */

export type ViralPlatform = '淘宝信息流' | '抖音' | '小红书' | '详情页';

/** 固定顺序：界面上按这个顺序显示，不随文件名里的写法变。 */
export const VIRAL_PLATFORMS: readonly ViralPlatform[] = ['淘宝信息流', '抖音', '小红书', '详情页'];

export function isDouyinTemplateCode(code: string | undefined): boolean {
  return /^DJ\d+$/i.test((code ?? '').normalize('NFKC').trim());
}

/**
 * 写文案时每个平台的默认目标时长（秒）：淘宝信息流、抖音约 15 秒，
 * 小红书、详情页约 30 秒；用户可以在写脚本设置里改。
 * 只表示目标时长，不是配音时长；配音估算按每秒 4.1 字（03 的常量）。
 */
export const VIRAL_DEFAULT_DURATIONS: Readonly<Record<ViralPlatform, number>> = {
  淘宝信息流: 15,
  抖音: 15,
  小红书: 30,
  详情页: 30,
};


const PLATFORM_ALIASES: Readonly<Record<string, ViralPlatform>> = {
  抖快: '抖音',
  抖音: '抖音',
  淘宝信息流: '淘宝信息流',
  小红书: '小红书',
  详情页: '详情页',
};

/** 文件名里的平台段换算成平台列表；空数组表示不限。 */
export function normalizeViralPlatforms(raw: string | null | undefined): ViralPlatform[] {
  const text = String(raw ?? '').normalize('NFKC').trim();
  if (!text || text.includes('全平台')) return [];
  const found = new Set<ViralPlatform>();
  for (const token of text.split(/[-－—]/)) {
    const matched = PLATFORM_ALIASES[token.trim()];
    if (matched) found.add(matched);
  }
  return VIRAL_PLATFORMS.filter(platform => found.has(platform));
}

export function isViralPlatform(value: unknown): value is ViralPlatform {
  return typeof value === 'string' && (VIRAL_PLATFORMS as readonly string[]).includes(value);
}

/** 这一段素材能不能用在这个平台：没标平台（不限）或标了这个平台。 */
export function isViralPlatformUsable(platforms: readonly ViralPlatform[], platform: ViralPlatform): boolean {
  return platforms.length === 0 || platforms.includes(platform);
}
