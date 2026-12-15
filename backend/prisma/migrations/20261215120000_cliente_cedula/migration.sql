-- Clientes con cédula: el RUC deja de ser obligatorio (al menos uno de los dos, lo valida el backend).
ALTER TABLE "Client" ALTER COLUMN "ruc" DROP NOT NULL;

ALTER TABLE "Client" ADD COLUMN "cedula" TEXT;

CREATE UNIQUE INDEX "Client_cedula_key" ON "Client"("cedula");
