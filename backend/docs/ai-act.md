# Regulamento da IA e RGPD — modelo de documentação (InsideMap IA local)

> Texto informativo em pt-PT. **Não substitui aconselhamento jurídico.**
> Destina-se a ser preenchido com o DPO e, em Portugal, à luz das orientações
> da CNPD e do Código do Trabalho quanto a meios de vigilância.

## 1. Identificação do sistema

| Campo | Valor previsto |
| --- | --- |
| Nome | Assistente de IA local do InsideMap (“pergunte ao seu processo”) |
| Fornecedor do sistema | InsideMap (integra um modelo GPAI de terceiros: Qwen / Gemma / AMALIA, …) |
| Fornecedor do modelo GPAI | o autor do *open-weight* escolhido (Alibaba, Google, consórcio AMALIA, …) |
| Runtime | Ollama (dev/piloto) ou vLLM (produção), **on-prem / self-hosted** |
| Dados | event logs, sinais, processos, SOPs indexados; **sem** envio a APIs cloud |

## 2. Finalidade prevista e limitações

- **Previsto:** explicar alertas, resumir o estado operacional, citar SOPs,
  orquestrar tools de leitura (scores ML, conformidade, RAG).
- **Não previsto:** calcular métricas (vêm das tools); avaliar ou ranquear
  colaboradores; automatizar sanções, promoções ou despedimentos; gerar SQL
  livre contra produção.
- **Limitação:** modelos pequenos alucinam; a resposta é um apoio à decisão
  humana, não uma decisão.

## 3. Classificação (art.º 6.º / Anexo III)

Análise preventiva de **processos** → em regra **risco limitado / mínimo**,
com dever de transparência (art.º 50.º).

Se o sistema for usado para **monitorizar ou avaliar o desempenho de
trabalhadores individuais**, pode ser **risco elevado** (Anexo III — emprego).
Mitigação de produto: agregar/pseudonimizar `resource`/`user`; não expor
ferramentas de “ranking de pessoas”; manter humano no circuito.

## 4. Transparência (art.º 50.º)

O `GET /api/v1/ai/health` devolve `governance.transparencyNotice`. A
consola deve mostrar este aviso junto do chat. Conteúdo gerado por IA deve
ser identificável como tal.

## 5. Literacia em IA (desde 2 fev. 2025)

Quem opera ou usa o assistente deve receber formação curta: o modelo não
calcula, as tools são de leitura, PII é redigida, injeção de prompt é
recusada, e uma resposta errada não deve ser aplicada sem revisão.

## 6. RGPD — DPIA (esqueleto)

1. **Tratamentos:** prompts (hash + preview redigido), tools, embeddings de
   SOPs, snapshots ML, traces opcionais no Langfuse self-hosted.
2. **Base legal:** a definir pelo responsável (contrato / interesse
   legítimo com teste de ponderação). Monitorização de trabalhadores é
   tratamento sensível.
3. **Minimização:** `AI_PII_REDACTION_ENABLED=true`; sem prompts em claro;
   retenção `AI_INTERACTION_RETENTION_DAYS`.
4. **Transferências:** nenhuma para fora da infraestrutura do operador
   (denylist de hosts cloud).
5. **Direitos:** acesso/apagamento também no índice RAG e em
   `ai_interactions`.
6. **Papéis:** instalação no cliente → cliente responsável, InsideMap
   subcontratante (art.º 28.º).
7. **Parecer EDPB 28/2024:** um modelo afinado com dados pessoais não é
   automaticamente anónimo — relevante só na Fase 6 (QLoRA).

## 7. Supervisão humana

Nenhuma tool escreve no sistema. Ações com efeitos (abrir ticket, alterar
workflow) continuam fora desta fase e exigirão confirmação humana.
