-- Papel só de leitura para a cópia de segurança diária.
-- Correr no SQL Editor do projecto de *produção* (como postgres), uma vez.
-- Substituir a palavra-passe antes de executar. Não commitar a palavra-passe.
--
-- Fonte: orientação Supabase para pg_dump com RLS
-- https://supabase.com/kb/troubleshooting/pg_dump-fails-with-query-would-be-affected-by-row-level-security-policy
--
-- O pg_dump desactiva RLS na sessão e exporta todas as linhas ou nenhuma.
-- Sem BYPASSRLS a exportação falha na primeira tabela com política RLS
-- (o InsideMap usa FORCE ROW LEVEL SECURITY em tabelas de inquilino).
-- pg_read_all_data cobre public, auth e storage. Large objects ficam de
-- fora: o fluxo usa --no-large-objects.

CREATE ROLE backup_reader LOGIN PASSWORD '<palavra-passe-forte>' BYPASSRLS;
GRANT pg_read_all_data TO backup_reader;
ALTER ROLE backup_reader SET default_transaction_read_only = on;

-- Rotação (quando o segredo GitHub ou a máquina de CI forem comprometidos):
-- ALTER ROLE backup_reader PASSWORD '<nova-palavra-passe-forte>';
--
-- Ligações pelo pooler partilhado podem falhar ~15 s após a alteração,
-- até o pooler apanhar a palavra-passe nova.
