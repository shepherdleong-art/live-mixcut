import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { copyTree } from './runtime/copy-tree.mjs';
import { writeBuildStamp } from './runtime/build-stamp.mjs';
import { syncPackagingAssets } from './sync-packaging-assets.mjs';

const root = process.cwd();
const standaloneDir = join(root, '.next', 'standalone');

const forbiddenPaths = JSON.parse(
  readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), 'packaging', 'forbidden-paths.json'),
    'utf8',
  ),
);

function copyDirectory(source, destination) {
  if (!existsSync(source)) {
    throw new Error(`Missing required build asset directory: ${source}`);
  }
  mkdirSync(destination, { recursive: true });
  copyTree(source, destination, { force: true, verbatimSymlinks: true });
}

if (!existsSync(standaloneDir)) {
  throw new Error(`Missing standalone build directory: ${standaloneDir}`);
}

copyDirectory(join(root, '.next', 'static'), join(standaloneDir, '.next', 'static'));
copyDirectory(join(root, 'public'), join(standaloneDir, 'public'));

// The standalone server is launched through this tiny wrapper so the Electron
// main process can learn the OS-assigned port and launch identity.
// Keep the Next-starting wrapper outside desktop/ so the desktop shell's
// dependency boundary cannot transitively include the business/native graph.
const serverEntrySource = join(root, 'runtime', 'server-entry.js');
if (!existsSync(serverEntrySource)) {
  throw new Error(`Missing required runtime server entry: ${serverEntrySource}`);
}
rmSync(join(standaloneDir, 'runtime'), { recursive: true, force: true });
mkdirSync(join(standaloneDir, 'runtime'), { recursive: true });
copyFileSync(serverEntrySource, join(standaloneDir, 'runtime', 'server-entry.js'));

// ffmpeg/ffprobe 静态二进制不会被 Next 的文件追踪收录，强制拷入 standalone
for (const pkg of ['ffmpeg-static', 'ffprobe-static']) {
  copyDirectory(join(root, 'node_modules', pkg), join(standaloneDir, 'node_modules', pkg));
}
// Windows uses the pinned replacement probe; copy only the host binary package.
if (process.platform === 'win32') {
  for (const pkg of ['@ffprobe-installer/ffprobe', `@ffprobe-installer/${process.platform}-${process.arch}`]) {
    copyDirectory(join(root, 'node_modules', pkg), join(standaloneDir, 'node_modules', pkg));
  }
}

// sharp 的原生运行时在 @img/ 下：.node 依赖同目录的 libvips DLL，
// Next 文件追踪只收录 .node 会漏掉 DLL（ERR_DLOPEN_FAILED），整个 @img 目录强制拷入
copyDirectory(join(root, 'node_modules', '@img'), join(standaloneDir, 'node_modules', '@img'));
syncPackagingAssets(root, standaloneDir);

// Next output tracing can conservatively copy the project root when a route has
// dynamic filesystem access. Strip local data, credentials and development
// paths even if a stale standalone directory survived from an earlier build.
// The forbidden list is shared with next.config.ts and both installer scripts
// (scripts/packaging/forbidden-paths.json).
const localOnlyRoots = [
  ...forbiddenPaths.core,
  ...forbiddenPaths.consumers.standaloneSyncPurge.extra,
];
for (const relativePath of localOnlyRoots) {
  rmSync(join(standaloneDir, relativePath), { recursive: true, force: true });
}
for (const entry of readdirSync(standaloneDir)) {
  if (
    entry === '.env'
    || entry.startsWith('.env.')
    || entry === 'config.yaml'
    || entry.startsWith('config.yaml.')
  ) {
    rmSync(join(standaloneDir, entry), { recursive: true, force: true });
  }
}

for (const forbidden of [...localOnlyRoots, '.env.local']) {
  if (existsSync(join(standaloneDir, forbidden))) {
    throw new Error(`Standalone output contains forbidden path: ${forbidden}`);
  }
}
for (const entry of readdirSync(standaloneDir)) {
  if (entry.startsWith('.env') || entry.startsWith('config.yaml')) {
    throw new Error(`Standalone output contains forbidden credential file: ${entry}`);
  }
}

// Every dependency link must stay relative and resolve within the shipped tree.
// fs.cp otherwise rewrites relative npm .bin links to the original installation.
const payloadRoot = realpathSync(standaloneDir);
function assertPortableLinks(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const file = join(directory, entry.name);
    if (entry.isSymbolicLink()) {
      const target = readlinkSync(file);
      const resolved = realpathSync(file);
      const targetRelative = relative(payloadRoot, resolved);
      if (isAbsolute(target) || targetRelative === '..' || targetRelative.startsWith(`..${sep}`) || isAbsolute(targetRelative)) {
        throw new Error(`Standalone output contains non-portable link: ${relative(payloadRoot, file)}`);
      }
    } else if (entry.isDirectory()) {
      assertPortableLinks(file);
    }
  }
}
assertPortableLinks(standaloneDir);

// All payload checks passed: the build is complete, so stamp the newest source
// mtime for the desktop launcher to compare against on the next start.
writeBuildStamp(root, join(standaloneDir, '.build-stamp'));

console.log('Standalone static assets synced.');
