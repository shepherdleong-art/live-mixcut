import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';

const evidenceRoot = path.resolve(
  process.env.LUNA08_EVIDENCE_DIR ?? 'docs/verification/luna-08-real-material-validation',
);
const mode = process.argv[2];
const manifestPath = path.resolve(process.argv[3] ?? '');
const runIds = process.argv.slice(4);

interface FileEvidence {
  path: string;
  size: number;
  mtimeNs: string;
  sha256: string;
}

interface Manifest {
  version: 'luna08-prior-evidence/1';
  capturedAt: string;
  runs: string[];
  fileCount: number;
  totalBytes: number;
  files: FileEvidence[];
}

function writeJson(filePath: string, value: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

async function sha256File(filePath: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(fs.createReadStream(filePath), new Transform({
    transform(chunk, _encoding, callback) {
      hash.update(chunk);
      callback();
    },
  }));
  return hash.digest('hex');
}

async function walk(root: string, relative = ''): Promise<FileEvidence[]> {
  const directory = path.join(root, relative);
  const entries = fs.readdirSync(directory, { withFileTypes: true })
    .sort((left, right) => left.name.localeCompare(right.name));
  const files: FileEvidence[] = [];
  for (const entry of entries) {
    const entryRelative = relative ? path.join(relative, entry.name) : entry.name;
    if (entry.isDirectory()) {
      files.push(...await walk(root, entryRelative));
      continue;
    }
    const absolute = path.join(root, entryRelative);
    const stat = fs.statSync(absolute, { bigint: true });
    files.push({
      path: path.relative(evidenceRoot, absolute).replaceAll('\\', '/'),
      size: Number(stat.size),
      mtimeNs: stat.mtimeNs.toString(),
      sha256: await sha256File(absolute),
    });
  }
  return files;
}

async function capture(): Promise<void> {
  if (!runIds.length) throw new Error('capture requires at least one run directory name');
  const files = [];
  for (const runId of runIds) {
    const root = path.join(evidenceRoot, 'real-run', runId);
    if (!fs.existsSync(root)) throw new Error(`missing prior evidence directory: ${root}`);
    files.push(...await walk(root));
  }
  const manifest: Manifest = {
    version: 'luna08-prior-evidence/1',
    capturedAt: new Date().toISOString(),
    runs: runIds,
    fileCount: files.length,
    totalBytes: files.reduce((total, file) => total + file.size, 0),
    files,
  };
  writeJson(manifestPath, manifest);
  console.log(JSON.stringify({
    mode: 'capture',
    manifest: manifestPath,
    fileCount: manifest.fileCount,
    totalBytes: manifest.totalBytes,
  }, null, 2));
}

function compare(): void {
  const beforePath = manifestPath;
  const afterPath = path.resolve(process.argv[4] ?? '');
  const preservationPath = path.resolve(process.argv[5] ?? '');
  const before = JSON.parse(fs.readFileSync(beforePath, 'utf8')) as Manifest;
  const after = JSON.parse(fs.readFileSync(afterPath, 'utf8')) as Manifest;
  const beforeByPath = new Map(before.files.map(file => [file.path, file]));
  const afterByPath = new Map(after.files.map(file => [file.path, file]));
  const addedFiles = after.files.filter(file => !beforeByPath.has(file.path)).map(file => file.path);
  const removedFiles = before.files.filter(file => !afterByPath.has(file.path)).map(file => file.path);
  const changedFiles = after.files.flatMap(file => {
    const previous = beforeByPath.get(file.path);
    return previous && (previous.sha256 !== file.sha256
      || previous.size !== file.size
      || previous.mtimeNs !== file.mtimeNs) ? [file.path] : [];
  });
  const preservation = {
    version: 'luna08-prior-evidence-preservation/1',
    checkedAt: new Date().toISOString(),
    runs: before.runs,
    beforeManifest: beforePath,
    afterManifest: afterPath,
    beforeFileCount: before.fileCount,
    afterFileCount: after.fileCount,
    beforeTotalBytes: before.totalBytes,
    afterTotalBytes: after.totalBytes,
    addedFiles,
    removedFiles,
    changedFiles,
    unchanged: addedFiles.length === 0 && removedFiles.length === 0 && changedFiles.length === 0,
  };
  writeJson(preservationPath, preservation);
  console.log(JSON.stringify(preservation, null, 2));
  if (!preservation.unchanged) process.exitCode = 2;
}

if (mode === 'capture') {
  await capture();
} else if (mode === 'compare') {
  compare();
} else {
  throw new Error('usage: capture <manifest> <runDir...> | compare <before> <after> <preservation>');
}
