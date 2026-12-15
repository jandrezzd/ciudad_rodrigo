-- Ventas registradas a mano desde la web. Las existentes quedan como APP (el default).
CREATE TYPE "VentaOrigen" AS ENUM ('APP', 'WEB');

ALTER TABLE "VentaCantera" ADD COLUMN "origen" "VentaOrigen" NOT NULL DEFAULT 'APP';
