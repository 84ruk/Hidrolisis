# PR / release readiness — rama `023-robust-ota`

**Fecha:** 2026-07-19
**HEAD:** `e3de9ca` (`feat(ota): freeze T012 download TTL within manifest window`)
**Base:** `main` @ `9ba0f98`
**Upstream:** *ninguno* — hace falta `git push -u origin HEAD` **antes** de abrir el PR (no hecho aquí).

---

## 0. Banner NO-GO (obligatorio en el PR)

```text
NO-GO producción · NO-GO W1/W2 · NO-GO “planta lista”
Lab: W0 PASS (1 DUT). Checklist requisitos PASS ≠ autorización de flota.
Retirar NO-GO solo con gates en T061_LIMITS.md §4 (más devices piloto + ops).
```

Referencias: `AGENTS.md` · `T061_LIMITS.md` · `T060_RELEASE_READINESS.md`.

---

## 1. Qué incluye el PR (alcance)

| Área | Estado |
|------|--------|
| Gates elegibilidad + HB + revalidate + sensorless + pump mid-OTA | Incluido |
| Confirm/rollback/watchdog/manifest firmado | Incluido |
| Phase 5: rollout control plane + sealed dispatcher + recovery runbook | Incluido |
| T012 timeouts (token ≤ manifest) | Incluido (`e3de9ca`) |
| T060/T061 release limits | Incluido |
| W1/W2 lab canary | **Excluido / no autorizado** |
| Migración productiva / dispatch on por defecto | **Excluido** |

### Migraciones Prisma en el PR

- `20260719103000_ota_deploy_status_023`
- `20260719114500_ota_pending_confirmation_at`
- `20260719200000_device_ota_eligibility_snapshot`
- `20260719220000_ota_rollout_canary`
- `20260719223000_ota_rollout_dispatch_outbox`

(+ historial credential rotation restaurado si aplica en el tramo).

**T012:** sin migración Prisma (solo defaults app / nuevas inserciones).

### Excluir del PR (untracked local)

- `.cursor/` · `000fail` · `backend/ota-uploads/` · `manualservo.pdf`
- `backend/prisma/migrations/20260717000936_add_device_credential/` (ajena / no parte de 023)

---

## 2. Criterios pre-merge (T060 §6.1)

- [ ] Diff sin secretos / bins / PDF / `.cursor`
- [ ] CI: unit OTA + ACL mosquitto/tenant + e2e confirm si aplica
- [ ] `npx prisma validate`
- [ ] Descripción del PR cita el banner NO-GO (§0)
- [ ] `OTA_ROLLOUT_DISPATCH_ENABLED` default **false**
- [ ] Prod: `SECRETS_AT_REST_KEY` requerida (documentado; no commitear valor)

**Merge a `main` ≠ migrate prod ≠ activar canary W1.**

---

## 3. Borrador de PR (copiar a `gh pr create`)

**Title:**

```text
feat(ota): robust OTA lab slice (gates, canary W0, NO-GO prod)
```

**Body:**

```markdown
## Summary
- Endurece OTA ESP32: manifest firmado, confirm/rollback, gates idle/fresco, eligibility HB, canary control plane + sealed outbox (W0 lab PASS).
- Cierra T012: `tokenExpiresAt ≤ manifestExpiresAt` (default 15 min; sin rewrite de deployments históricos).
- Documenta release readiness (T060) y límites (T061 / AGENTS.md).

## NO-GO (explícito)
- **No** autoriza producción, piloto de flota, ni canary **W1/W2**.
- Retirar NO-GO solo con más devices piloto + gates operativos (`T061_LIMITS.md` §4).
- `OTA_ROLLOUT_DISPATCH_ENABLED` permanece **false** por defecto.

## Test plan
- [ ] `npx prisma validate` + migrate status en lab
- [ ] Jest: ota-timeouts, rollout dispatcher/bridge, eligibility, T054 021 regression
- [ ] Evidencia W0: `specs/023-robust-ota/lab-runs/2026-07-19-t052-w0-*`
- [ ] Confirmar que el PR no incluye `ota-uploads/`, PDFs ni migración `device_credential` ajena
- [ ] Reviewer ACK del banner NO-GO antes de merge

## Refs
- `T060_RELEASE_READINESS.md` · `T061_LIMITS.md` · `OTA_TIMEOUTS_T012.md` · `T053_RECOVERY_RUNBOOK.md`
```

---

## 4. Pasos para abrir el PR (cuando se autorice push)

```bash
# Desde repo limpio (sin untracked sensibles en el push)
git push -u origin HEAD

gh pr create --base main --title "feat(ota): robust OTA lab slice (gates, canary W0, NO-GO prod)" --body-file - <<'EOF'
…pegar body §3…
EOF
```

---

## 5. Post-merge (sigue NO-GO)

1. No activar dispatch en prod.
2. No promote W1 sin OK humano + cohorte multi-device.
3. Migración productiva solo con backup + `SECRETS_AT_REST_KEY` (T060 §6.2).
4. Rollback ops: T053 + T015 (`versionInt` > floor).

---

## 6. Veredicto readiness

| Pregunta | Respuesta |
|----------|-----------|
| ¿Listo para **abrir** PR a `main` con NO-GO en descripción? | **SÍ** (tras push autorizado) |
| ¿Listo para producción / W1+? | **NO** |
| ¿Listo para migrate prod automático al merge? | **NO** |
