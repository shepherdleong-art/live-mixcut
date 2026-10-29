import { fileURLToPath } from 'node:url';

// Set before Next registers framework signal listeners. App instrumentation owns draining.
process.env.NEXT_MANUAL_SIG_HANDLE = '1';
// Match the desktop launcher: project resources may live outside the data root.
process.env.CREATIVE_STUDIO_APPLICATION_ROOT ||= fileURLToPath(new URL('..', import.meta.url));
await import('next/dist/bin/next');
