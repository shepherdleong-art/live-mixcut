// Set before Next registers framework signal listeners. App instrumentation owns draining.
process.env.NEXT_MANUAL_SIG_HANDLE = '1';
await import('next/dist/bin/next');
