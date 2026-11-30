-- Oka 20/11 + 30/11: "Follow-up Automático" deixa de ser coluna e vira selo (robô rodando = execução
-- ativa). Histórico de colunas ganha a etapa anterior e quem mexeu; rebatida puxada ganha lote e
-- etapa de origem. Os leads da coluna do robô voltam pra etapa em que estavam antes; as colunas
-- Proposta, Trabalho, Follow-up (manual) e Follow-up Automático saem do Kanban.
ALTER TABLE "lead_etapas" ADD COLUMN IF NOT EXISTS "coluna_anterior_id" uuid;
--> statement-breakpoint
ALTER TABLE "lead_etapas" ADD COLUMN IF NOT EXISTS "origem" text;
--> statement-breakpoint
ALTER TABLE "distribuicao_log" ADD COLUMN IF NOT EXISTS "lote" uuid;
--> statement-breakpoint
ALTER TABLE "distribuicao_log" ADD COLUMN IF NOT EXISTS "etapa_origem" text;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "distribuicao_log_origem_data_idx" ON "distribuicao_log" ("imobiliaria_id", "origem", "criado_em");
--> statement-breakpoint
CREATE OR REPLACE FUNCTION registrar_lead_etapa() RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE quem text := nullif(current_setting('crm.origem', true), '');
BEGIN
  IF NEW.coluna_id IS NULL THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    INSERT INTO lead_etapas (imobiliaria_id, lead_id, coluna_id, corretor_id, criado_em, origem)
    VALUES (NEW.imobiliaria_id, NEW.id, NEW.coluna_id, NEW.corretor_id, coalesce(NEW.criado_em, now()), quem);
  ELSIF NEW.coluna_id IS DISTINCT FROM OLD.coluna_id
     OR (NEW.corretor_id IS DISTINCT FROM OLD.corretor_id AND NEW.corretor_id IS NOT NULL) THEN
    INSERT INTO lead_etapas (imobiliaria_id, lead_id, coluna_id, corretor_id, coluna_anterior_id, origem)
    VALUES (NEW.imobiliaria_id, NEW.id, NEW.coluna_id, NEW.corretor_id, OLD.coluna_id, quem);
  END IF;
  RETURN NEW;
END $fn$;
--> statement-breakpoint
SELECT set_config('crm.origem', 'migracao', false);
--> statement-breakpoint
-- etapa de volta: a última coluna "de verdade" em que o lead esteve. Sem histórico: lead da coluna do
-- robô criado nos últimos 30 dias → LEAD NOVO, mais velho → REBATIDA; lead de TRABALHO → TAREFAS.
CREATE TEMP TABLE "_migra_followup" AS
SELECT l.id, l.imobiliaria_id, k.slug AS de_slug, k.titulo AS de_titulo,
  coalesce(
    (SELECT le.coluna_id FROM lead_etapas le JOIN colunas_kanban c ON c.id = le.coluna_id
      WHERE le.lead_id = l.id AND coalesce(c.slug, '') NOT IN ('followup_auto', 'trabalho', 'proposta', 'followup', 'descarte', 'descadastrar')
      ORDER BY le.criado_em DESC LIMIT 1),
    (SELECT c.id FROM colunas_kanban c WHERE c.imobiliaria_id = l.imobiliaria_id AND c.slug =
      CASE WHEN k.slug = 'followup_auto' THEN (CASE WHEN l.criado_em > now() - interval '30 days' THEN 'novo' ELSE 'rebatida' END) ELSE 'atend' END
      LIMIT 1)
  ) AS para
FROM leads l JOIN colunas_kanban k ON k.id = l.coluna_id
WHERE k.slug IN ('followup_auto', 'trabalho', 'proposta', 'followup');
--> statement-breakpoint
UPDATE leads l SET coluna_id = m.para, entrou_na_coluna_em = now()
FROM "_migra_followup" m WHERE l.id = m.id AND m.para IS NOT NULL;
--> statement-breakpoint
INSERT INTO eventos_lead (imobiliaria_id, lead_id, tipo, descricao, ator_nome)
SELECT m.imobiliaria_id, m.id, 'coluna',
  'Voltou para "' || c.titulo || '": a coluna "' || m.de_titulo || '" saiu do Kanban'
    || CASE WHEN m.de_slug = 'followup_auto' THEN ' (o follow-up automático agora aparece como etiqueta no card)' ELSE '' END,
  'Sistema'
FROM "_migra_followup" m JOIN colunas_kanban c ON c.id = m.para;
--> statement-breakpoint
DELETE FROM colunas_kanban k
WHERE k.slug IN ('followup_auto', 'trabalho', 'proposta', 'followup')
  AND NOT EXISTS (SELECT 1 FROM leads l WHERE l.coluna_id = k.id);
--> statement-breakpoint
DROP TABLE "_migra_followup";
--> statement-breakpoint
SELECT set_config('crm.origem', '', false);
