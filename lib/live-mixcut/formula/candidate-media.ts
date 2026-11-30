import fs from 'node:fs';
import { createHash } from 'node:crypto';
import type Database from 'better-sqlite3';
import { probeVideoMedia, type VideoMediaProbe } from '../../ffmpeg.ts';
import { isDetectedVideoContainerCompatible } from '../../video-file-format.ts';
import { isLinkedFileFingerprint } from '../fingerprint-format.ts';
import {
  listAssetSources, matchesLinkedFileIdentity, resolveSourceFilePath, saveLinkedFileMedia, statIdentityJson, statMatchesIdentityJson,
  type BatchAssetSourceView, type LinkedSourceLocation, type ManagedSourceLocation,
} from '../media-catalog.ts';
import { assertProjectAssetFileIdentity, projectAssetFileIdentity, type ProjectAssetFileIdentity } from '../project-asset-media.ts';

export interface FormulaVerifiedCandidate {
  assetId: string; sourceId: string; contentFingerprint: string; location: ManagedSourceLocation | LinkedSourceLocation;
  fileIdentity: ProjectAssetFileIdentity; media: VideoMediaProbe;
}
export interface FormulaCandidateSource { id: string; location: BatchAssetSourceView['locationJson'] }

/** 完整核验时的整文件 SHA-256；分析测试可注入计数替身，生产默认顺序读盘。 */
export type FormulaCandidateHashFile = (filePath: string, signal: AbortSignal) => Promise<string>;

export interface VerifyFormulaCandidateOptions {
  /**
   * 分析/原声核验的快速路径：来源 healthy 且当前 stat 与 lastVerifiedIdentityJson
   * 完全一致时，跳过两遍整文件 Hash，但仍做 ffprobe 和最终文件身份复核。
   * 身份缺失/不一致/非 healthy 自动退回严格路径。默认严格。
   *
   * 正式生成、人工区间、手动台词等关键动作不得传 fast。
   */
  fast?: boolean;
  /** 覆盖整文件哈希实现；用于测试观察哈希次数，生产不传。 */
  hashFile?: FormulaCandidateHashFile;
}

async function hashFile(filePath: string, signal: AbortSignal): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(filePath, { signal })) hash.update(chunk);
  return `sha256:${hash.digest('hex')}`;
}

/** 统一带 `sha256:` 前缀；测试注入的哈希可以返回裸 hex。 */
function normalizeCandidateFingerprint(value: string): string {
  return value.startsWith('sha256:') ? value : `sha256:${value}`;
}

/** 人工区间确认与后台选片复用同一实际文件核验；传入的只是受控来源身份。 */
export async function verifyFormulaCandidate(db: Database.Database, projectId: string, assetId: string,
  fingerprint: string, frozenSources: FormulaCandidateSource[], signal: AbortSignal,
  options: VerifyFormulaCandidateOptions = {}): Promise<FormulaVerifiedCandidate | null> {
  signal.throwIfAborted();
  const hash = options.hashFile ?? hashFile;
  const current = db.prepare('SELECT contentFingerprint,status,mediaKind FROM live_mixcut_assets WHERE id=? AND projectId=?').get(assetId, projectId) as {
    contentFingerprint: string; status: string; mediaKind: string;
  } | undefined;
  if (!current || current.status !== 'online' || current.mediaKind !== 'video' || current.contentFingerprint !== fingerprint) return null;
  const sources = listAssetSources(db, assetId);
  const linkedFile = isLinkedFileFingerprint(fingerprint);
  for (const frozen of frozenSources) {
    signal.throwIfAborted();
    // 托管副本做一次哈希 + 文件身份复核；外部链接原片保持两遍哈希。
    const kind = frozen.location.kind;
    if (kind !== 'managed' && kind !== 'linked') continue;
    const actual = sources.find(source => source.id === frozen.id && source.sourceKind === kind);
    if (!actual || JSON.stringify(actual.locationJson) !== JSON.stringify(frozen.location)) continue;
    try {
      const filePath = resolveSourceFilePath(frozen.location);
      const stat = fs.lstatSync(filePath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size <= 0) continue;
      const fileIdentity = projectAssetFileIdentity(stat, linkedFile);
      if (linkedFile) {
        if (!matchesLinkedFileIdentity(stat, actual)) continue;
        const media = await probeVideoMedia(filePath, { signal });
        signal.throwIfAborted();
        if (media.errorMessage || !Number.isSafeInteger(media.durationUs) || media.durationUs <= 0
          || media.width <= 0 || media.height <= 0 || !Number.isFinite(media.fps) || media.fps <= 0
          || !isDetectedVideoContainerCompatible(filePath, media.format)) continue;
        assertProjectAssetFileIdentity(filePath, fileIdentity);
        saveLinkedFileMedia(db, assetId, media);
        return { assetId, sourceId: frozen.id, contentFingerprint: fingerprint, location: frozen.location, fileIdentity, media };
      }
      // 分析/原声快速路径：身份完整一致时只探测媒体并复核最终身份，不重复整文件哈希。
      if (options.fast && actual.health === 'healthy'
        && statMatchesIdentityJson(stat, actual.lastVerifiedIdentityJson)) {
        try {
          const media = await probeVideoMedia(filePath, { signal });
          signal.throwIfAborted();
          if (!media.errorMessage && Number.isSafeInteger(media.durationUs) && media.durationUs > 0
            && media.width > 0 && media.height > 0 && Number.isFinite(media.fps) && media.fps > 0) {
            assertProjectAssetFileIdentity(filePath, fileIdentity);
            return { assetId, sourceId: frozen.id, contentFingerprint: fingerprint, location: frozen.location, fileIdentity, media };
          }
        } catch (error) {
          signal.throwIfAborted();
          if (error instanceof Error && /发生变化/.test(error.message)) throw error;
        }
        // 身份缓存不能替媒体探测背书；媒体不可读或探测期间文件变化时退回严格核验。
      }
      const firstHash = await hash(filePath, signal);
      if (normalizeCandidateFingerprint(firstHash) !== fingerprint) continue;
      const media = await probeVideoMedia(filePath, { signal });
      signal.throwIfAborted();
      if (media.errorMessage || !Number.isSafeInteger(media.durationUs) || media.durationUs <= 0
        || media.width <= 0 || media.height <= 0 || !Number.isFinite(media.fps) || media.fps <= 0) continue;
      if (kind === 'linked' && normalizeCandidateFingerprint(await hash(filePath, signal)) !== fingerprint) continue;
      // 托管副本不再第二次全量哈希，改用文件身份复核（大小、时间、设备与 inode）。
      assertProjectAssetFileIdentity(filePath, fileIdentity);
      // 严格核验成功后刷新可复用的身份，下一次分析才能走 stat 快速路径。
      db.prepare('UPDATE live_mixcut_asset_sources SET lastVerifiedIdentityJson = ? WHERE id = ?')
        .run(statIdentityJson(fs.lstatSync(filePath)), frozen.id);
      return { assetId, sourceId: frozen.id, contentFingerprint: fingerprint, location: frozen.location, fileIdentity, media };
    } catch {
      signal.throwIfAborted();
    }
  }
  return null;
}

export function recheckFormulaCandidate(db: Database.Database, projectId: string, candidate: FormulaVerifiedCandidate): void {
  if (!db.prepare("SELECT 1 FROM live_mixcut_assets WHERE id=? AND projectId=? AND status='online' AND contentFingerprint=?")
    .get(candidate.assetId, projectId, candidate.contentFingerprint)
    || !listAssetSources(db, candidate.assetId).some(source => source.id === candidate.sourceId
      && JSON.stringify(source.locationJson) === JSON.stringify(candidate.location))) throw new Error('选中的素材在核验期间已变化');
  assertProjectAssetFileIdentity(resolveSourceFilePath(candidate.location), candidate.fileIdentity);
}
