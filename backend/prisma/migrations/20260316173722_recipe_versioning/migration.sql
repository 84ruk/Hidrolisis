-- AlterTable
ALTER TABLE "reactor_recipes" ADD COLUMN     "base_id" TEXT,
ADD COLUMN     "is_latest" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- CreateIndex
CREATE INDEX "reactor_recipes_base_id_idx" ON "reactor_recipes"("base_id");

-- CreateIndex
CREATE INDEX "reactor_recipes_is_latest_idx" ON "reactor_recipes"("is_latest");
