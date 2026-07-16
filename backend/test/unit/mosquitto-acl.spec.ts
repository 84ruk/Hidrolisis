import { readFileSync } from 'fs';
import { join } from 'path';

/**
 * Smoke estático del ACL Mosquitto (F2-020 / F4).
 * Complementa backend/scripts/validate-mosquitto-acl.sh en CI/npm test.
 */
describe('mosquitto/acl.conf — topics F4 lifecycle', () => {
  const aclPath = join(__dirname, '../../../mosquitto/acl.conf');
  const acl = readFileSync(aclPath, 'utf8');

  const requiredLines = [
    'topic read reactor/+/credentials/saved',
    'topic read reactor/+/credentials/connected',
    'topic read reactor/+/credentials/finalized',
    'topic read reactor/+/ota/status',
    'topic write reactor/+/credentials/prepare',
    'topic write reactor/+/credentials/commit',
    'topic write reactor/+/credentials/finalize',
    'topic write reactor/+/credentials/abort',
    'topic write reactor/+/ota/trigger',
    'pattern read reactor/%u/credentials/prepare',
    'pattern read reactor/%u/credentials/commit',
    'pattern read reactor/%u/credentials/finalize',
    'pattern read reactor/%u/credentials/abort',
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

  const forbiddenLegacy = [
    'topic read reactor/+/credentials/ack',
    'topic write reactor/+/credentials\n',
    'pattern read reactor/%u/credentials\n',
    'pattern write reactor/%u/credentials/ack',
  ];

  it.each(requiredLines)('incluye regla: %s', (line) => {
    expect(acl).toContain(line);
  });

  it.each(forbiddenLegacy)('no incluye legacy F4-B: %s', (line) => {
    expect(acl).not.toContain(line);
  });

  it('no usa wildcard amplio ota/#', () => {
    expect(acl).not.toContain('ota/#');
  });

  it('no permite topic write exacto reactor/+/credentials (sin sufijo F4)', () => {
    const lines = acl.split('\n').map((l) => l.trim());
    expect(lines).not.toContain('topic write reactor/+/credentials');
    expect(lines).not.toContain('pattern read reactor/%u/credentials');
  });
});
