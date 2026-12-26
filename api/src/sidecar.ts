/**
 * Entry point of the compiled desktop API binary (`scripts/build-sidecar.ts`).
 *
 * The desktop shell passes its whole configuration through the environment. The defaults
 * below make the binary also start safely when someone runs it by hand.
 */
import { resolveAppPaths } from '@manverse/core/paths';
import { provisionJwtSecret } from './utils/local-secret.ts';

process.env.NODE_ENV ||= 'production';
// Loopback only unless the caller asks for more (the desktop app does, for LAN sharing).
process.env.MANVERSE_API_HOST ||= '127.0.0.1';
provisionJwtSecret(resolveAppPaths().configDir);

// The shell holds our stdin open. It closing means the app is gone, however it died.
if (process.env.MANVERSE_EXIT_ON_STDIN_CLOSE === 'true') {
  // Emitted rather than sent: on Windows `process.kill` would end us without any cleanup.
  process.stdin.on('end', () => process.emit('SIGTERM', 'SIGTERM'));
  process.stdin.resume();
}

await import('./server.ts');
