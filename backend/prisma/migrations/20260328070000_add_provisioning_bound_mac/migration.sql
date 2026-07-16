-- Añade MAC address opcional vinculado al código de provisioning (F3-B).
-- Si se establece, el dispositivo debe presentar ese MAC exacto al consumir el código.
-- Null = sin restricción de MAC (compatibilidad con dispositivos sin heartbeat previo).

ALTER TABLE "devices"
  ADD COLUMN "provisioning_bound_mac" TEXT;
