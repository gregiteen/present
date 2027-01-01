import '../core/source-server-startup.mjs';
import { createMemoryApp } from './memory-app.mjs';
import { host, port } from '../core/config.mjs';
import { stopMemoryMaintenance } from './routes/memory.mjs';
import { drainPendingKeyWrites } from './keys.mjs';

const server = createMemoryApp().listen(port, host || '127.0.0.1', () => {
  console.error(`Total Recall memory listening on ${host || '127.0.0.1'}:${port}`);
});
server.on('error', (err) => {
  console.error(err.message);
  process.exitCode = 1;
});
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.once(signal, () => {
    server.close(async () => {
      let exitCode = 0;
      try {
        const result = await drainPendingKeyWrites();
        if (!result.ok) { console.error('Auth audit writes failed during shutdown'); exitCode = 1; }
      } catch { console.error('Auth audit write drain failed during shutdown'); exitCode = 1; }
      try { await stopMemoryMaintenance(); }
      catch { console.error('Memory maintenance drain failed during shutdown'); exitCode = 1; }
      process.exitCode = exitCode;
    });
  });
}
