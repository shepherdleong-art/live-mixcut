/**
 * 实拍混剪所有辅助 AI 步骤共用的一个模型（工单 13）。
 *
 * 分析素材、识别表头、提卖点、对照、写文案、配镜、改文案都用这里选的模型，不再每一步各选一次。
 * 列表只放启用、已配置、支持视觉理解的理解模型：分析素材和提卖点要看图，能看图的模型也能做文字的活。
 *
 * 选择存在数据目录的 `data/live-mixcut-preferences.json`：
 * - 不存浏览器：桌面应用每次启动换一个端口，浏览器存储跟着换，重启就忘了；
 * - 不加数据库迁移：迁移是单向的，退回旧构建会被当成「数据库来自更新版本」，实拍混剪就打不开了。
 *   旧构建不认识这个文件，直接忽略。
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { dataRoot } from '../data-root.ts';
import { listVideoContentModels } from '../media-core/adapters/video-analysis.ts';
import { BatchDomainError } from './errors.ts';

export interface LiveMixcutAiModelOption { id: string; name: string; model: string }

export interface LiveMixcutAiModelView {
  /** 能选的模型：启用、已配置、支持视觉理解。 */
  models: LiveMixcutAiModelOption[];
  /** 选中的模型；没选过，或者选过的模型已经停用、删除、不再支持看图时为 null。 */
  selected: LiveMixcutAiModelOption | null;
}

interface LiveMixcutPreferences { aiProviderId?: string }

export const LIVE_MIXCUT_PREFERENCES_FILE = 'live-mixcut-preferences.json';

function preferencesPath(): string {
  return path.join(dataRoot(), 'data', LIVE_MIXCUT_PREFERENCES_FILE);
}

/** 文件不存在、读不了、内容不是对象，都当没有偏好。 */
function readPreferences(file: string): LiveMixcutPreferences {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as LiveMixcutPreferences : {};
  } catch {
    return {};
  }
}

/** 先写临时文件再改名：写到一半断电也不会留下半个 JSON。 */
function writePreferences(file: string, value: LiveMixcutPreferences): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

/** 读当前能选的模型和选中的模型；不调用模型。 */
export async function readLiveMixcutAiModel(): Promise<LiveMixcutAiModelView> {
  const models = await listVideoContentModels();
  const storedId = readPreferences(preferencesPath()).aiProviderId;
  return { models, selected: models.find(model => model.id === storedId) ?? null };
}

/** 保存选择；只接受列表里有的模型。 */
export async function saveLiveMixcutAiModel(providerId: string): Promise<LiveMixcutAiModelView> {
  const models = await listVideoContentModels();
  const selected = models.find(model => model.id === providerId);
  if (!selected) {
    throw new BatchDomainError('invalid_input', '这个模型不能选：请选一个已启用、已配置、支持视觉理解的模型');
  }
  const file = preferencesPath();
  writePreferences(file, { ...readPreferences(file), aiProviderId: selected.id });
  return { models, selected };
}
