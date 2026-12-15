/** Regression: the real bridge must use the live WhatsApp Web client revision. */
import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

if (!process.argv.includes('--bridge-version-fixture')) {
  test('bridge passes the WhatsApp Web revision to its socket', () => {
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const result = spawnSync(process.execPath, [
      '--experimental-test-module-mocks', fileURLToPath(import.meta.url), '--bridge-version-fixture',
    ], { env, encoding: 'utf8', timeout: 15_000, windowsHide: true });
    assert.ifError(result.error);
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  });
} else {
  test('bridge passes the WhatsApp Web revision to its socket', { timeout: 10_000 }, async (t) => {
    const fixture = mkdtempSync(path.join(tmpdir(), 'hermes-bridge-version-'));
    const session = path.join(fixture, 'session');
    const originalArgv = process.argv;
    const originalEnv = process.env;
    const originalConsole = { log: console.log, warn: console.warn, error: console.error };
    let server;
    t.after(async () => {
      if (server) {
        await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        assert.equal(server.listening, false);
      }
      process.argv = originalArgv;
      process.env = originalEnv;
      Object.assign(console, originalConsole);
      assert.equal(path.dirname(fixture), path.resolve(tmpdir()));
      rmSync(fixture, { recursive: true, force: true });
      assert.equal(existsSync(fixture), false);
    });
    process.argv = ['node', 'bridge.js', '--port', '0', '--session', session, '--mode', 'bot'];
    process.env = {
      ...Object.fromEntries(Object.entries(originalEnv).filter(([key]) => !key.startsWith('WHATSAPP_'))),
      HOME: fixture,
      HERMES_HOME: fixture,
      HERMES_IMAGE_CACHE_DIR: path.join(fixture, 'images'),
      HERMES_AUDIO_CACHE_DIR: path.join(fixture, 'audio'),
      HERMES_DOCUMENT_CACHE_DIR: path.join(fixture, 'documents'),
    };
    const listen = Server.prototype.listen;
    t.mock.method(Server.prototype, 'listen', function (...args) {
      server = this;
      return Reflect.apply(listen, this, args);
    });
    const forbidden = t.mock.fn(() => { throw new Error('Unexpected network or message operation'); });
    t.mock.method(globalThis, 'fetch', forbidden);
    const events = new EventEmitter();
    const socketReady = once(events, 'socket', { signal: t.signal });
    const socket = { ev: new EventEmitter(), ws: new EventEmitter(), sendMessage: forbidden, sendMessageAck: forbidden };
    const auth = { creds: {}, keys: {} };
    const libraryVersion = [2, 3000, 1];
    const webVersion = [2, 3000, 2];
    const fetchLibraryVersion = t.mock.fn(async () => ({ version: libraryVersion, isLatest: true }));
    const fetchWebVersion = t.mock.fn(async () => ({ version: webVersion, isLatest: true }));
    const useAuth = t.mock.fn(async directory => {
      assert.equal(directory, session);
      return { state: auth, saveCreds: forbidden };
    });
    t.mock.module('@whiskeysockets/baileys', {
      namedExports: {
        makeWASocket: options => { events.emit('socket', options); return socket; },
        useMultiFileAuthState: useAuth,
        fetchLatestBaileysVersion: fetchLibraryVersion,
        fetchLatestWaWebVersion: fetchWebVersion,
        DisconnectReason: { loggedOut: 401 },
        downloadMediaMessage: forbidden,
        getAggregateVotesInPollMessage: forbidden,
        decryptPollVote: forbidden,
        getKeyAuthor: forbidden,
        jidNormalizedUser: forbidden,
      },
    });

    await import('./bridge.js');
    const [options] = await socketReady;
    assert.deepEqual(options.version, webVersion);
    assert.equal(options.auth, auth);
    assert.equal(fetchWebVersion.mock.callCount(), 1);
    assert.equal(fetchLibraryVersion.mock.callCount(), 0);
    assert.equal(useAuth.mock.callCount(), 1);
    assert.equal(socket.ws.listenerCount('CB:status'), 1);
    assert.equal(forbidden.mock.callCount(), 0);
    assert.equal(server.listening, true);
  });
}
