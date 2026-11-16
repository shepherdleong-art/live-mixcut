import assert from 'node:assert/strict';

import {
  PROJECT_CONTEXT_ERROR,
  projectIdFromWorkbenchUrl,
} from '../desktop/project-context.ts';

const origin = 'http://127.0.0.1:4317';

assert.equal(projectIdFromWorkbenchUrl(`${origin}/live-mixcut/project-1`), 'project-1');
assert.equal(projectIdFromWorkbenchUrl(`${origin}/live-mixcut/project-1/`), 'project-1');
assert.equal(projectIdFromWorkbenchUrl(`${origin}/live-mixcut/project-1?tab=materials`), 'project-1');
assert.equal(projectIdFromWorkbenchUrl(`${origin}/live-mixcut/%E4%BB%BB%E5%8A%A1-1#top`), '任务-1');

for (const url of [
  `${origin}/`,
  `${origin}/live-mixcut`,
  `${origin}/live-mixcut/`,
  `${origin}/live-mixcut/project-1/settings`,
  `${origin}/live-mixcut/project%2F1`,
  `${origin}/projects/project-1`,
  'not a url',
  `${origin}/live-mixcut/%E0%A4%A`,
]) {
  assert.throws(() => projectIdFromWorkbenchUrl(url), {
    message: PROJECT_CONTEXT_ERROR,
  }, url);
}

console.log('desktop project context: route parsing passed');
