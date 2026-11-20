export const PROJECT_CONTEXT_ERROR = '请先在工作台中打开一个项目';

export function projectIdFromWorkbenchUrl(url: string): string {
  try {
    const segments = new URL(url).pathname.split('/').filter(Boolean);
    if (segments.length === 2 && segments[0] === 'live-mixcut') {
      const projectId = decodeURIComponent(segments[1]);
      if (projectId && !/[/\\\u0000-\u001f\u007f]/.test(projectId)) {
        return projectId;
      }
    }
  } catch {
    // A malformed renderer URL has no trustworthy project context.
  }
  throw new Error(PROJECT_CONTEXT_ERROR);
}
