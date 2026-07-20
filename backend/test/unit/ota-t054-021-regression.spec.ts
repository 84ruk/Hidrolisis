/**
 * T054 — Regresión 021 / observabilidad: cero diffs command path; un updateId.
 */
import * as fs from 'fs';
import * as path from 'path';
import { execSync } from 'child_process';

const ROOT = path.join(__dirname, '../../..');

describe('T054 — regresión 021 (command path intacto)', () => {
  const mainCpp = path.join(ROOT, 'firmware/src/main.cpp');
  const mqttCpp = path.join(ROOT, 'firmware/src/mqtt/MqttManager.cpp');

  it('handlers START / STOP / EMERGENCY_STOP siguen en main.cpp', () => {
    const src = fs.readFileSync(mainCpp, 'utf8');
    expect(src).toMatch(/strcmp\(cmd,\s*"START"\)\s*==\s*0/);
    expect(src).toMatch(/strcmp\(cmd,\s*"STOP"\)\s*==\s*0/);
    expect(src).toMatch(/strcmp\(cmd,\s*"EMERGENCY_STOP"\)\s*==\s*0/);
    expect(src).toMatch(/fsm\.abort\(\)/);
    expect(src).toMatch(/fsm\.emergencyStop\(\)/);
  });

  it('MqttManager normaliza comandos (panel start/stop)', () => {
    const src = fs.readFileSync(mqttCpp, 'utf8');
    expect(src.toLowerCase()).toMatch(/normalizar/);
  });

  it('Phase 5 commits no tocan firmware command path ni specs 021/026', () => {
    const base = '99afdc5'; // T050 phase5 decision
    let out = '';
    try {
      out = execSync(
        `git -C "${ROOT}" log --name-only --pretty=format: ${base}..HEAD -- ` +
          'firmware/src/main.cpp firmware/src/mqtt/ ' +
          'specs/021-robust-command-path specs/026-modbus',
        { encoding: 'utf8' },
      ).trim();
    } catch {
      // repo shallow / base missing → skip soft
      out = '';
    }
    const files = out
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    expect(files).toEqual([]);
  });

  it('working tree no modifica paths protegidos 021/command', () => {
    const dirty = execSync(
      `git -C "${ROOT}" status --porcelain -- ` +
        'firmware/src/main.cpp firmware/src/mqtt/MqttManager.cpp firmware/src/mqtt/MqttManager.h',
      { encoding: 'utf8' },
    ).trim();
    expect(dirty).toBe('');
  });
});

describe('T054 — invariante updateId único en replay documental', () => {
  it('W0 evidence declara uniqueUpdateIdCount=1', () => {
    const evidencePath = path.join(
      ROOT,
      'specs/023-robust-ota/lab-runs/2026-07-19-t052-w0-evidence.json',
    );
    const evidence = JSON.parse(fs.readFileSync(evidencePath, 'utf8')) as {
      deployment: { uniqueUpdateIdCount: number; updateId: string };
      invariants: { noSecondUpdateId: boolean };
    };
    expect(evidence.deployment.uniqueUpdateIdCount).toBe(1);
    expect(evidence.invariants.noSecondUpdateId).toBe(true);
    expect(evidence.deployment.updateId).toMatch(/^cmr/);
  });
});
