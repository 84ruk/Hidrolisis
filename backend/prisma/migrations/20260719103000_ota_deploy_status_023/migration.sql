-- 023-T022: estados normativos OTA §8 (aditivos; legacy SUCCESS/ERROR/SKIPPED se conservan).
-- NO aplicar en producción sin orden humana explícita (AGENTS.md).

ALTER TYPE "OtaDeployStatus" ADD VALUE 'PENDING_CONFIRMATION';
ALTER TYPE "OtaDeployStatus" ADD VALUE 'CONFIRMED';
ALTER TYPE "OtaDeployStatus" ADD VALUE 'TIMED_OUT';
ALTER TYPE "OtaDeployStatus" ADD VALUE 'ROLLED_BACK';
ALTER TYPE "OtaDeployStatus" ADD VALUE 'FAILED';
ALTER TYPE "OtaDeployStatus" ADD VALUE 'GATE_SKIPPED';
