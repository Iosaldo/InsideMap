# Fase 4 — InsideMap como servidor MCP

O assistente local e qualquer cliente MCP partilham as mesmas ferramentas de
leitura. O endpoint não corre um modelo: só lista e executa tools. Quem chama
é que decide o que fazer com o resultado.

## Endpoint

`POST /api/v1/ai/mcp`

Autenticação igual à do resto da API (sessão ou chave). Scopes exigidos:
`signals:read`, `processes:read`, `events:read`. O `organizationId` vem da
credencial. Um argumento com outro id é ignorado pelas tools, que já fecham
o tenant no servidor.

Protocolos aceites: `2024-11-05` e `2025-03-26`. Métodos:

| Método | Efeito |
| --- | --- |
| `initialize` | Negocia a versão e anuncia a capability `tools`. |
| `tools/list` | Nome, descrição e JSON Schema de cada tool do assistente. |
| `tools/call` | Executa a tool. `isError: true` quando a tool recusa a chamada. |
| `ping` | Resposta vazia. |
| `notifications/initialized` | Notificação. Sem `id`, o corpo da resposta fica vazio (`{}`). |

Exemplo:

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": { "name": "listSignals", "arguments": { "limit": 5 } }
}
```

O texto em `result.content[0].text` é o JSON que o assistente também receberia.

## O que esta fase não faz

O scheduler de refresh ML e a governação (PII, auditoria, Langfuse
self-hosted, eval em CI) estão na [Fase 5](./ai-governance.md). O MCP não
escreve dados e não abre o runtime do modelo à internet.
