ALTER TABLE "agentes_ia" ADD COLUMN IF NOT EXISTS "reativar_lembrete1_horas" integer DEFAULT 4 NOT NULL;--> statement-breakpoint
ALTER TABLE "agentes_ia" ADD COLUMN IF NOT EXISTS "reativar_lembrete2_horas" integer DEFAULT 24 NOT NULL;--> statement-breakpoint
ALTER TABLE "agentes_ia" ADD COLUMN IF NOT EXISTS "reativar_lembretes_sem_resposta" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "agentes_ia" ADD COLUMN IF NOT EXISTS "reativar_lembretes_conversa" integer DEFAULT 2 NOT NULL;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "ia_lembretes" integer DEFAULT 0 NOT NULL;
