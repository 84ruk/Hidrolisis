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
    'topic read reactor/+/ota/status',
    'topic write reactor/+/credentials',
    'topic write reactor/+/ota/trigger',
    'pattern read reactor/%u/credentials',
    'pattern write reactor/%u/credentials/ack',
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
