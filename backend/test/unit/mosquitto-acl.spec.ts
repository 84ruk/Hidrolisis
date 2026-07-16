import { readFileSync } from 'fs';
import { join } from 'path';

/**
 * Smoke estático del ACL Mosquitto (F2-020).
 * Complementa backend/scripts/validate-mosquitto-acl.sh en CI/npm test.
 */
describe('mosquitto/acl.conf — topics F2', () => {
  const aclPath = join(__dirname, '../../../mosquitto/acl.conf');
  const acl = readFileSync(aclPath, 'utf8');

  const requiredLines = [
    'topic read reactor/+/credentials/ack',
    'topic read reactor/+/credentials/saved',
    'topic read reactor/+/credentials/connected',
    'topic read reactor/+/credentials/finalized',
    'topic read reactor/+/ota/status',
    'topic write reactor/+/credentials',
    'topic write reactor/+/credentials/prepare',
    'topic write reactor/+/credentials/commit',
    'topic write reactor/+/credentials/finalize',
    'topic write reactor/+/credentials/abort',
    'topic write reactor/+/ota/trigger',
    'pattern read reactor/%u/credentials',
    'pattern read reactor/%u/credentials/prepare',
    'pattern read reactor/%u/credentials/commit',
    'pattern read reactor/%u/credentials/finalize',
    'pattern read reactor/%u/credentials/abort',
    'pattern write reactor/%u/credentials/ack',
    'pattern write reactor/%u/credentials/saved',
    'pattern write reactor/%u/credentials/connected',
    'pattern write reactor/%u/credentials/finalized',
    'pattern write reactor/%u/ota/status',
    'topic read reactor/+/telemetry',
    'topic read reactor/+/alarm',
    'topic write reactor/+/command',
    'topic write reactor/+/config',
    'pattern write reactor/%u/heartbeat',
    'pattern write reactor/%u/config/ack',
  ];

  it.each(requiredLines)('incluye regla: %s', (line) => {
    expect(acl).toContain(line);
  });

  it('no usa wildcard amplio ota/#', () => {
    expect(acl).not.toContain('ota/#');
  });
});
