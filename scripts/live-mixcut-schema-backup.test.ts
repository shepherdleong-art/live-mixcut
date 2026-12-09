/**
 * 单文件旧库备份（`workbench.db.pre-v2-lean.<timestamp>.bak`）的验收：
 * 1) 必须用 SQLite 在线备份写，未合并的 WAL 写入要一起带走；
 * 2) 备份要能脱离工作台独立打开、通过完整性/外键检查，并能读到原数据；
 * 3) 命名唯一、空间不足或备份失败时不得留下半成品；中断的 `.tmp` 下次启动要清掉。
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import {
  createValidatedSchemaUpgradeBackup,
  SchemaUpgradeBackupError,
} from '../lib/schema-upgrade/backup.ts';
import { schemaUpgradeRuntimePaths } from '../lib/schema-upgrade/runtime.ts';

const roots: string[] = [];

function makeRoot(prefix: string): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  roots.push(root);
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  return root;
}

function sha256File(file: string): string {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function createWorkbench(root: string): { db: Database.Database; file: string } {
  const file = path.join(root, 'data', 'workbench.db');
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE app_schema_migrations (version INTEGER PRIMARY KEY, appliedAt TEXT NOT NULL);
    CREATE TABLE live_mixcut_schema_migrations (version INTEGER PRIMARY KEY, appliedAt TEXT NOT NULL);
    CREATE TABLE script_providers (id TEXT PRIMARY KEY, name TEXT NOT NULL, apiKey TEXT NOT NULL DEFAULT '');
    CREATE TABLE live_mixcut_projects (id TEXT PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE live_mixcut_viral_template_entries (
      id TEXT PRIMARY KEY,
      libraryId TEXT NOT NULL,
      sourceRow INTEGER NOT NULL,
      disabled INTEGER NOT NULL DEFAULT 0
    );
  `);
  db.prepare('INSERT INTO live_mixcut_schema_migrations (version, appliedAt) VALUES (1, ?)')
    .run('2026-12-08T00:00:00.000Z');
  db.prepare('INSERT INTO script_providers (id, name, apiKey) VALUES (?, ?, ?)')
    .run('gpt', 'GPT', 'synthetic-key-value-for-comparison');
  db.prepare('INSERT INTO live_mixcut_projects (id, name) VALUES (?, ?)').run('p1', '旧任务');
  for (let row = 1; row <= 40; row++) {
    db.prepare('INSERT INTO live_mixcut_viral_template_entries (id, libraryId, sourceRow, disabled) VALUES (?, ?, ?, ?)')
      .run(`entry-${row}`, 'lib-1', row, row % 3 === 0 ? 1 : 0);
  }
  return { db, file };
}

const fixedNow = new Date('2026-12-08T19:20:30.123Z');

// ---------- 1. 未合并 WAL + 单文件备份可独立恢复 ----------
{
  const root = makeRoot('t05-bak-wal-');
  const { db, file } = createWorkbench(root);
  const paths = schemaUpgradeRuntimePaths(root);

  // 第二个连接写入且不 checkpoint：这些帧只存在于 -wal 里。
  const writer = new Database(file);
  writer.pragma('journal_mode = WAL');
  writer.prepare('INSERT INTO live_mixcut_projects (id, name) VALUES (?, ?)').run('p-wal', '只在 WAL 里的任务');
  assert.ok(fs.statSync(`${file}-wal`).size > 0, '前置条件：-wal 中存在未合并写入');

  const result = await createValidatedSchemaUpgradeBackup({
    db,
    backupRoot: paths.backupRoot,
    scope: 'live-mixcut',
    sourceVersions: [1],
    targetVersion: 1,
    now: fixedNow,
    diskSpaceProbe: async () => 4 * 1024 * 1024 * 1024,
    fileBackup: { fileNamePrefix: 'workbench.db.pre-v2-lean' },
  });

  const fileBackup = result.manifest.fileBackup;
  assert.ok(fileBackup, '清单里必须记录单文件备份');
  assert.equal(path.dirname(fileBackup.path), path.dirname(file), '单文件备份必须与库同目录');
  assert.match(
    path.basename(fileBackup.path),
    /^workbench\.db\.pre-v2-lean\.\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.bak$/,
    '单文件备份命名必须带毫秒级时间戳',
  );
  assert.equal(fileBackup.bytes, fs.statSync(fileBackup.path).size);
  assert.equal(fileBackup.sha256, sha256File(fileBackup.path), '清单 sha256 必须与文件一致');

  // 隔离目录恢复：把 .bak 当成新的 workbench.db 只读打开。
  const isolatedRoot = makeRoot('t05-bak-restore-');
  const restoredFile = path.join(isolatedRoot, 'data', 'workbench.db');
  fs.copyFileSync(fileBackup.path, restoredFile);
  const restored = new Database(restoredFile, { readonly: true, fileMustExist: true });
  try {
    assert.deepEqual(restored.pragma('integrity_check'), [{ integrity_check: 'ok' }]);
    assert.deepEqual(restored.pragma('foreign_key_check'), []);
    const walOnly = restored.prepare('SELECT name FROM live_mixcut_projects WHERE id = ?').get('p-wal') as
      { name: string } | undefined;
    assert.equal(walOnly?.name, '只在 WAL 里的任务', '备份必须包含未合并 WAL 中已提交的写入');
    assert.equal((restored.prepare('SELECT count(*) AS n FROM live_mixcut_viral_template_entries').get() as { n: number }).n, 40);
    assert.equal(
      (restored.prepare('SELECT apiKey FROM script_providers WHERE id = ?').get('gpt') as { apiKey: string }).apiKey,
      'synthetic-key-value-for-comparison',
      '备份必须保留密钥原值',
    );
  } finally {
    restored.close();
  }
  assert.equal(result.manifest.integrityCheck, 'ok');
  assert.equal(result.manifest.foreignKeyViolations, 0);

  // ---------- 2. 重复启动 / 同毫秒重复备份必须唯一 ----------
  const second = await createValidatedSchemaUpgradeBackup({
    db,
    backupRoot: paths.backupRoot,
    scope: 'live-mixcut',
    sourceVersions: [1],
    targetVersion: 1,
    now: fixedNow,
    diskSpaceProbe: async () => 4 * 1024 * 1024 * 1024,
    fileBackup: { fileNamePrefix: 'workbench.db.pre-v2-lean' },
  });
  assert.notEqual(second.manifest.fileBackup?.path, fileBackup.path, '同毫秒不得覆盖既有备份');
  const bakFiles = fs.readdirSync(path.join(root, 'data')).filter((name) => name.endsWith('.bak'));
  assert.equal(bakFiles.length, 2, '两次备份必须留下两个单文件');
  assert.deepEqual(
    fs.readdirSync(path.join(root, 'data')).filter((name) => name.endsWith('.tmp')),
    [],
    '不得留下暂存文件',
  );

  // ---------- 3. 中断遗留的 .tmp 在下次备份时清理 ----------
  const stale = path.join(root, 'data', '.workbench.db.pre-v2-lean.2000-01-01T00-00-00-000Z.bak.tmp');
  fs.writeFileSync(stale, 'interrupted');
  await createValidatedSchemaUpgradeBackup({
    db,
    backupRoot: paths.backupRoot,
    scope: 'live-mixcut',
    sourceVersions: [1],
    targetVersion: 1,
    now: new Date('2026-12-08T19:21:00.000Z'),
    diskSpaceProbe: async () => 4 * 1024 * 1024 * 1024,
    fileBackup: { fileNamePrefix: 'workbench.db.pre-v2-lean' },
  });
  assert.equal(fs.existsSync(stale), false, '中断遗留的 .tmp 必须被清理');

  // ---------- 3b. 清理模式必须由 fileNamePrefix 派生 ----------
  const otherPrefix = 'other.db.pre-lean';
  const staleOther = path.join(root, 'data', `.${otherPrefix}.2000-01-01T00-00-00-000Z.bak.tmp`);
  fs.writeFileSync(staleOther, 'interrupted-other-prefix');
  await createValidatedSchemaUpgradeBackup({
    db,
    backupRoot: paths.backupRoot,
    scope: 'live-mixcut',
    sourceVersions: [1],
    targetVersion: 1,
    now: new Date('2026-12-08T19:21:30.000Z'),
    diskSpaceProbe: async () => 4 * 1024 * 1024 * 1024,
    fileBackup: { fileNamePrefix: otherPrefix },
  });
  assert.equal(fs.existsSync(staleOther), false, '其它前缀中断遗留的 .tmp 也必须按其前缀清理');

  // ---------- 3c. 清单必须在单文件成功发布之后才可见 ----------
  const publishedBefore = fs.readdirSync(paths.backupRoot).filter((name) => name.startsWith('pre-live-mixcut-')).length;
  const baksBeforeFault = fs.readdirSync(path.join(root, 'data')).filter((name) => name.endsWith('.bak')).length;
  const originalRename = fsPromises.rename;
  try {
    (fsPromises as unknown as { rename: typeof fsPromises.rename }).rename = (async (from: fs.PathLike, to: fs.PathLike) => {
      if (String(to).endsWith('.bak')) throw new Error('injected .bak rename failure');
      return originalRename(from, to);
    }) as typeof fsPromises.rename;
    await assert.rejects(
      () => createValidatedSchemaUpgradeBackup({
        db,
        backupRoot: paths.backupRoot,
        scope: 'live-mixcut',
        sourceVersions: [1],
        targetVersion: 1,
        now: new Date('2026-12-08T19:21:45.000Z'),
        diskSpaceProbe: async () => 4 * 1024 * 1024 * 1024,
        fileBackup: { fileNamePrefix: 'workbench.db.pre-v2-lean' },
      }),
      (error: unknown) => error instanceof SchemaUpgradeBackupError && error.code === 'backup_failed',
    );
  } finally {
    (fsPromises as unknown as { rename: typeof fsPromises.rename }).rename = originalRename;
  }
  assert.equal(
    fs.readdirSync(paths.backupRoot).filter((name) => name.startsWith('pre-live-mixcut-')).length,
    publishedBefore,
    '单文件 rename 失败时不得留下带悬空 path 的已发布清单目录',
  );
  assert.equal(
    fs.readdirSync(path.join(root, 'data')).filter((name) => name.endsWith('.bak')).length,
    baksBeforeFault,
    '发布失败不得留下单文件半成品',
  );
  assert.deepEqual(fs.readdirSync(path.join(root, 'data')).filter((name) => name.endsWith('.tmp')), []);

  // ---------- 4. 空间不足：不得留下任何单文件 ----------
  const before = fs.readdirSync(path.join(root, 'data')).filter((name) => name.endsWith('.bak')).length;
  await assert.rejects(
    () => createValidatedSchemaUpgradeBackup({
      db,
      backupRoot: paths.backupRoot,
      scope: 'live-mixcut',
      sourceVersions: [1],
      targetVersion: 1,
      now: new Date('2026-12-08T19:22:00.000Z'),
      diskSpaceProbe: async () => 0,
      fileBackup: { fileNamePrefix: 'workbench.db.pre-v2-lean' },
    }),
    (error: unknown) => error instanceof SchemaUpgradeBackupError && error.code === 'insufficient_disk_space',
  );
  assert.equal(
    fs.readdirSync(path.join(root, 'data')).filter((name) => name.endsWith('.bak')).length,
    before,
    '空间不足时不得留下新的单文件备份',
  );

  // 同一卷只够一份备份时，第二次空间检查应阻止升级并清理临时文件。
  await assert.rejects(createValidatedSchemaUpgradeBackup({
    db, backupRoot: paths.backupRoot, scope: 'live-mixcut', sourceVersions: [1], targetVersion: 1, now: fixedNow,
    fileBackup: { fileNamePrefix: 'workbench.db.pre-v2-lean' },
    diskSpaceProbe: async directory => directory === paths.backupRoot
      && fs.readdirSync(path.dirname(file)).some(name => name.endsWith('.bak.tmp')) ? 0 : Number.MAX_SAFE_INTEGER,
  }), (error: unknown) => error instanceof SchemaUpgradeBackupError && error.code === 'insufficient_disk_space');
  assert.equal(fs.readdirSync(path.dirname(file)).filter(name => name.endsWith('.bak.tmp')).length, 0);

  // ---------- 5. 空间探测本身失败 → backup_failed ----------
  await assert.rejects(
    () => createValidatedSchemaUpgradeBackup({
      db,
      backupRoot: paths.backupRoot,
      scope: 'live-mixcut',
      sourceVersions: [1],
      targetVersion: 1,
      now: new Date('2026-12-08T19:23:00.000Z'),
      diskSpaceProbe: async () => { throw new Error('statfs failed'); },
      fileBackup: { fileNamePrefix: 'workbench.db.pre-v2-lean' },
    }),
    (error: unknown) => error instanceof SchemaUpgradeBackupError && error.code === 'backup_failed',
  );

  // ---------- 6. 内存库无法备份（没有库文件目录）→ backup_failed ----------
  const memoryDb = new Database(':memory:');
  memoryDb.exec('CREATE TABLE t (id TEXT PRIMARY KEY)');
  await assert.rejects(
    () => createValidatedSchemaUpgradeBackup({
      db: memoryDb,
      backupRoot: paths.backupRoot,
      scope: 'live-mixcut',
      sourceVersions: [],
      targetVersion: 1,
      now: fixedNow,
      diskSpaceProbe: async () => 4 * 1024 * 1024 * 1024,
      fileBackup: { fileNamePrefix: 'workbench.db.pre-v2-lean' },
    }),
    (error: unknown) => error instanceof SchemaUpgradeBackupError && error.code === 'backup_failed',
  );
  memoryDb.close();

  // 升级失败后旧库必须保持一致：源库仍可写、行数不变。
  assert.equal((db.prepare('SELECT count(*) AS n FROM live_mixcut_projects').get() as { n: number }).n, 2);
  writer.close();
  db.close();
}

// ---------- 7. 不要求单文件备份的其它 scope 保持原行为 ----------
{
  const root = makeRoot('t05-bak-scope-');
  const { db } = createWorkbench(root);
  const paths = schemaUpgradeRuntimePaths(root);
  const result = await createValidatedSchemaUpgradeBackup({
    db,
    backupRoot: paths.backupRoot,
    scope: 'script-studio',
    sourceVersions: [1],
    targetVersion: 2,
    now: fixedNow,
    diskSpaceProbe: async () => 4 * 1024 * 1024 * 1024,
  });
  assert.equal(result.manifest.fileBackup, undefined, '未要求单文件的 scope 不得凭空写 .bak');
  assert.deepEqual(fs.readdirSync(path.join(root, 'data')).filter((name) => name.endsWith('.bak')), []);
  db.close();
}

for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
console.log('schema 单文件备份: WAL 写入、独立恢复、唯一命名、空间不足与中断清理通过');
