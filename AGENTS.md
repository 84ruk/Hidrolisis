# AGENTS.md — Hidrolisis

Instrucciones mínimas para agentes de código en este repositorio.

## Prioridades

1. Seguridad e integridad (industrial).
2. Correctitud y consistencia de datos.
3. Robustez operativa y trazabilidad.
4. Claridad y cambios pequeños.
5. Velocidad solo si no compromete lo anterior.

## Flujo Spec Kit (features numeradas)

1. Spec en `specs/<id>-<nombre>/spec.md` antes de implementar.
2. Plan/tareas solo tras revisión humana de la spec.
3. Cada cambio debe pertenecer a un slice/PR acotado por una spec aprobada.
4. Implementar solo el slice acordado; no ampliar scope.

## Validación

- Ejecutar pruebas y validaciones scoped al slice.
- Reportar comandos ejecutados y resultados (pass/fail) en la entrega.
- No dar por hecho un cambio sin evidencia de prueba cuando el repo las tenga.

## Autorización humana

No hacer push, merge, deploy, migraciones aplicadas ni cambios de secretos
sin orden humana explícita.

## Separación backend / firmware

- Separar concerns backend y firmware.
- Si un contrato afecta ambos, actualizar contrato y pruebas de cada capa.
- No mezclar features ajenas (OTA, frontend, etc.) en el mismo slice.

## Invariantes de seguridad (siempre)

- No confiar `tenantId` ni `deviceId` desde payloads de dispositivo (tenant
  e identidad server-side).
- No loguear ni committear secretos, tokens, hashes de passwd ni `.env`.
- Fail-closed en modos strict de autenticación.
- MQTT/provisioning no sustituyen interlocks ni seguridad física.

## Fuera de alcance por defecto

OTA robusta, frontend cosmético, TLS/Secure Boot/Flash Encryption, Bacillus,
QoS/ACK de comandos y credential handover F4 — salvo que la spec del slice lo diga.

## Referencias

- Principios detallados: `CLAUDE.md` (local; puede estar ignorado por Git).
- Contratos onboarding: `backend/docs/ONBOARDING_PROVISIONING_CONTRACT.txt`.
- Spec activa F3A: `specs/020-f3a-provisioning-claim-hardening/spec.md`.
