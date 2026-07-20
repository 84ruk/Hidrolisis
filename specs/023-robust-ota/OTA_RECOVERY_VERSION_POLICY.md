# Política T015 — Versión OTA / recovery y floor confirmado

**Feature:** `023-robust-ota`  
**Task:** T015  
**Estado:** aprobado (documental) — 2026-07-19  
**Alcance:** política de versión. **No** autoriza procedimiento físico de fábrica ni Secure Boot en este slice.

---

## 1. Regla de versión (todos los canales remotos)

Para **cualquier** OTA remota — incluyendo un canal etiquetado como **recovery**:

```text
versionInt_candidato > ConfirmedOtaState.versionInt (floor confirmado)
```

Solo se acepta **`versionInt` estrictamente mayor** al floor confirmado.

- `versionInt ≤ floor` ⇒ rechazo (anti-rollback / anti-downgrade).
- No hay excepción remota por “recovery”, “hotfix” o “lab” que permita bajar el floor vía red.

El floor es el de **`ConfirmedOtaState`** (no basta `FIRMWARE_VERSION_INT` solo como política).

---

## 2. Inmutabilidad remota del floor

**MUST NOT** existir:

- endpoint HTTP/API,
- flag o payload MQTT,
- ni flujo automático de backend/firmware

que **reduzca** o **borre remotamente** el `ConfirmedOtaState` / floor de versión.

Rotación de clave, redeploy o “force update” **no** autorizan borrar el floor por red.

---

## 3. Corrección de un release defectuoso

Si una imagen ya confirmada es incorrecta o insegura:

1. Construir e instalar una **imagen nueva** con **`versionInt` estrictamente superior**.
2. Seguir el flujo OTA firmado normal (firma, hash, health, confirmación).

No se “arregla” bajando versión ni reseteando el floor por MQTT/API.

---

## 4. Recuperación excepcional (fuera de OTA remota)

Cuando el dispositivo no puede recuperarse solo con OTA remota ascendente, la recuperación excepcional **MUST** cumplir:

| Requisito | Descripción |
|-----------|-------------|
| Acceso físico local | USB/UART (u otro acceso local equivalente de fábrica/lab). |
| Bitácora | Registro de quién, cuándo, por qué y qué imagen se cargó. |
| Integridad de imagen | Verificar imagen (hash/firma según procedimiento local) antes de confiar. |
| Reconciliación explícita | Tras el flasheo local, **reconciliar explícitamente** `ConfirmedOtaState` con la identidad real de la imagen en ejecución (no dejar pending/floor inconsistente). |

Esta sección **describe la política**; **no** entrega aún el runbook físico de fábrica ni Secure Boot / eFuse.

---

## 5. Fuera de alcance explícito (este documento)

- Procedimiento operativo detallado de fábrica (flash jigs, burn Secure Boot, etc.).
- Secure Boot / Flash Encryption como feature (siguen siendo requisito industrial separado).
- Autorizar downgrade remoto “de emergencia”.

---

## 6. Relación con artefactos existentes

- Alinea y **cierra** la intención de CHK024 / CHK030 (anti-downgrade también en recovery remoto).
- Complementa ADR-B1 §6 (`ConfirmedOtaState`) y la evidencia lab Phase 3 (floor promovido post-health).
- T053 (runbook recovery) podrá **referenciar** esta política; no la sustituye.
