ALTER TABLE "agentes_ia" ADD COLUMN IF NOT EXISTS "reativar_abertura_modo" text DEFAULT 'texto' NOT NULL;--> statement-breakpoint
ALTER TABLE "agentes_ia" ADD COLUMN IF NOT EXISTS "reativar_imagem_url" text;
