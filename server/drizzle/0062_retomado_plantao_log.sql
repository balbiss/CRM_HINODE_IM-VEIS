ALTER TABLE "followup_execucoes" ADD COLUMN IF NOT EXISTS "retomado_em" timestamp with time zone;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "plantao_log" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "imobiliaria_id" uuid NOT NULL,
  "corretor_id" uuid NOT NULL,
  "ligou" boolean NOT NULL,
  "por_id" uuid,
  "origem" text DEFAULT 'tela' NOT NULL,
  "criado_em" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "plantao_log_corretor_idx" ON "plantao_log" ("corretor_id", "criado_em");
