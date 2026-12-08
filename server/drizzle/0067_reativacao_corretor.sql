ALTER TABLE "agentes_ia" ADD COLUMN IF NOT EXISTS "reativar_msg_corretor_ativa" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "agentes_ia" ADD COLUMN IF NOT EXISTS "reativar_msg_corretor" text;
