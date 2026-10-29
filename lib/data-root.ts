import path from 'node:path';
import os from 'node:os';
// The independent app never defaults to Creative Studio's checkout or business database.
const root = path.resolve(process.env.LIVE_MIXCUT_DATA_ROOT || process.env.CREATIVE_STUDIO_DATA_ROOT
 || path.join(os.homedir(), 'Library', 'Application Support', 'LiveMixcut'));
export function dataRoot(): string { return root; }
