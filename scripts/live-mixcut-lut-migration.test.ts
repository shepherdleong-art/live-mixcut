/**
 * 工单 05：旧项目级 LUT → 应用级资产的字段来源回归。
 *
 * 迁移不得编造数据：
 * - 文件大小按磁盘上的 `.cube` 实测，文件缺失记 null（不再用 `1` 占位）；
 * - `status` 原样保留，未知状态 fail closed；
 * - `displayName` 原样保留（不再用「自定义 LUT」顶替空值）。
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 't05-lut-migration-'));
process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
fs.mkdirSync(path.join(root, 'storage', 'luts'), { recursive: true });

const { LIVE_MIXCUT_SCHEMA_V1_SQL } = await import('../lib/live-mixcut/schema-v1-sql.ts');
const { LUT_CATALOG_TABLE, importLegacyLuts } = await import('../lib/live-mixcut/legacy-compaction.ts');

const stamp = '2026-12-08T08:00:00.000Z';

function writeCube(relativePath: string, body: string): number {
  const absolute = path.join(root, relativePath);
  fs.mkdirSync(path.dirname(absolute), { recursive: true });
  fs.writeFileSync(absolute, body, 'utf8');
  return fs.statSync(absolute).size;
}

const db = new Database(':memory:');
try {
  db.exec(LIVE_MIXCUT_SCHEMA_V1_SQL);
  const realCube = 'storage/luts/real.cube';
  const realCubeBytes = writeCube(realCube, 'TITLE "real"\nLUT_3D_SIZE 2\n0 0 0\n1 1 1\n');
  const secondCube = 'storage/luts/second.cube';
  writeCube(secondCube, 'TITLE "second"\nLUT_3D_SIZE 2\n0 0 0\n1 1 1\n');

  const base = {
    projectId: 'task-old', fileSizeBytes: null, verifiedAt: null, createdAt: stamp, updatedAt: stamp,
  };
  const active = {
    ...base, id: 'lut-active', contentFingerprint: 'sha256:active', displayName: '暖色胶片.cube',
    relativePath: realCube, status: 'active',
  };
  const archived = {
    ...base, id: 'lut-archived', contentFingerprint: 'sha256:archived', displayName: '归档胶片.cube',
    relativePath: 'storage/luts/missing.cube', status: 'archived',
  };

  assert.deepEqual(importLegacyLuts(db, [active, archived]), { imported: 2, reused: 0 });
  const read = (id: string) => db.prepare(`SELECT * FROM ${LUT_CATALOG_TABLE} WHERE id = ?`).get(id) as
    Record<string, unknown> | undefined;

  const activeRow = read('lut-active')!;
  assert.equal(activeRow.fileSizeBytes, realCubeBytes, '文件大小必须取自磁盘 .cube');
  assert.equal(activeRow.status, 'active');
  assert.equal(activeRow.displayName, '暖色胶片.cube');

  const archivedRow = read('lut-archived')!;
  assert.equal(archivedRow.fileSizeBytes, null, '文件缺失时记录 null，不编造占位值');
  assert.equal(archivedRow.status, 'archived', '原状态必须保留，不能把 archived 改成 active');

  // 同内容指纹复用身份；空显示名原样保留，不替换成「自定义 LUT」。
  assert.deepEqual(importLegacyLuts(db, [active]), { imported: 0, reused: 1 });
  importLegacyLuts(db, [{
    ...base, id: 'lut-empty-name', contentFingerprint: 'sha256:empty-name', displayName: '',
    relativePath: secondCube, status: 'active',
  }]);
  assert.equal(read('lut-empty-name')?.displayName, '');

  // 未知状态 fail closed：不猜测成 active。
  assert.throws(
    () => importLegacyLuts(db, [{
      ...base, id: 'lut-bad-status', contentFingerprint: 'sha256:bad-status', displayName: '坏状态.cube',
      relativePath: secondCube, status: 'disabled',
    }]),
    /旧 LUT 状态无法迁移：lut-bad-status（status=disabled）/,
  );
  assert.equal(read('lut-bad-status'), undefined, '未知状态不得写入资产表');

  const cube = 'TITLE "shared"\nLUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n';
  const contentFingerprint = `sha256:${createHash('sha256').update(cube).digest('hex')}`;
  const missing = { ...active, id: 'shared-first', contentFingerprint, relativePath: 'storage/luts/first/missing.cube' };
  const corrupt = { ...missing, projectId: 'second', id: 'shared-second', relativePath: 'storage/luts/second/bad.cube',
    status: 'archived' };
  const intact = { ...corrupt, projectId: 'third', id: 'shared-third', relativePath: 'storage/luts/third/good.cube',
    verifiedAt: '2026-12-07T00:00:00.000Z' };
  writeCube(corrupt.relativePath, cube.replace('shared', 'broken')); // 大小相同，内容不同。
  const intactSize = writeCube(intact.relativePath, cube);

  for (const order of [[missing, corrupt, intact], [intact, corrupt, missing], [corrupt, intact, missing]]) {
    assert.deepEqual(importLegacyLuts(db, order), { imported: 1, reused: 2 });
    const migrated = read(order[0].id)!;
    assert.equal(migrated.status, 'active');
    assert.equal(migrated.relativePath, intact.relativePath);
    assert.equal(migrated.fileSizeBytes, intactSize);
    assert.equal(migrated.verifiedAt, intact.verifiedAt);
    assert.equal(db.prepare(`DELETE FROM ${LUT_CATALOG_TABLE} WHERE contentFingerprint=?`).run(contentFingerprint).changes, 1);
  }

  // 先迁入两份已归档的副本，再遇到同指纹的启用行，仍复用原身份与可用文件。
  assert.deepEqual(importLegacyLuts(db, [corrupt, intact]), { imported: 1, reused: 1 });
  assert.equal(read(corrupt.id)?.status, 'archived');
  assert.deepEqual(importLegacyLuts(db, [missing]), { imported: 0, reused: 1 });
  assert.equal(read(corrupt.id)?.status, 'active');
  assert.equal(read(corrupt.id)?.relativePath, intact.relativePath);
  assert.equal(read(missing.id), undefined);

  // 已有可用副本也必须检查后续行；错误不能留下同次导入里其它指纹的半成品。
  const another = { ...archived, id: 'another', contentFingerprint: 'sha256:another', relativePath: 'storage/luts/another.cube' };
  for (const invalid of [
    { ...missing, status: 'disabled' },
    { ...missing, relativePath: '' },
    { ...missing, relativePath: '../outside.cube' },
  ]) {
    assert.throws(() => importLegacyLuts(db, [another, intact, invalid]), /旧 LUT|不安全的 storage 路径/);
    assert.equal(read(another.id), undefined);
    assert.equal(read(corrupt.id)?.relativePath, intact.relativePath);
  }

  console.log('lut migration: 字段保留、重复指纹可用性、文件校验与错误回滚通过');
} finally {
  db.close();
  assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep));
  fs.rmSync(root, { recursive: true, force: true });
}
