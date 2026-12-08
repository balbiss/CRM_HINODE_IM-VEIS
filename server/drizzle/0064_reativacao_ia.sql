ALTER TABLE "agentes_ia" ADD COLUMN IF NOT EXISTS "reativar_ativo" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "agentes_ia" ADD COLUMN IF NOT EXISTS "reativar_limite_dia" integer DEFAULT 30 NOT NULL;--> statement-breakpoint
ALTER TABLE "agentes_ia" ADD COLUMN IF NOT EXISTS "reativar_sessao_id" uuid REFERENCES "sessoes_whatsapp"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "agentes_ia" ADD COLUMN IF NOT EXISTS "reativar_dias_parado" integer DEFAULT 30 NOT NULL;--> statement-breakpoint
ALTER TABLE "agentes_ia" ADD COLUMN IF NOT EXISTS "reativar_horas_resposta" integer DEFAULT 48 NOT NULL;--> statement-breakpoint
ALTER TABLE "agentes_ia" ADD COLUMN IF NOT EXISTS "reativar_mensagens" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "agentes_ia" ADD COLUMN IF NOT EXISTS "reativar_prompt" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "agentes_ia" ADD COLUMN IF NOT EXISTS "reativar_perguntas" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "agentes_ia" ADD COLUMN IF NOT EXISTS "reativar_imovel_id" uuid REFERENCES "imoveis"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "agentes_ia" ADD COLUMN IF NOT EXISTS "reativar_fotos_abertura" integer DEFAULT 3 NOT NULL;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "reativacao_em" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "reativacao_status" text;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "leads_reativacao_em_idx" ON "leads" ("imobiliaria_id","reativacao_em");
