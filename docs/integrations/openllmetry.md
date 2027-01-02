# OpenLLMetry

OpenLLMetry (Traceloop) is OpenTelemetry instrumentation for LLM applications. InsideMap does **not** run a second ingest door for it. Traces arrive on the same OTLP/HTTP JSON endpoint as a collector:

`POST /api/v1/otlp/v1/traces`

Connect the **OpenLLMetry** catalogue entry (`vendor: openllmetry`, `authMode: api_key`). The minted key is sent as `X-API-Key`. Events are stamped `source: openllmetry`, which is the join key the catalogue, the adapter and delivery health share.

The Traceloop SDK always appends `/v1/traces` to `baseUrl` / `api_endpoint`. The connect wizard shows the full traces URL; strip that suffix when initialising the SDK.

```js
Traceloop.initialize({
  baseUrl: "https://<api>/api/v1/otlp",
  headers: { "X-API-Key": process.env.INSIDEMAP_API_KEY },
});
```

```python
Traceloop.init(
    api_endpoint="https://<api>/api/v1/otlp",
    headers={"X-API-Key": os.environ["INSIDEMAP_API_KEY"]},
)
```

You can also send the SDK through an OpenTelemetry Collector `otlphttp` exporter (`encoding: json`) pointed at the full traces URL, using either the OpenTelemetry or the OpenLLMetry connection.

## What is stored

- LLM calls (`gen_ai.*`, `llm.request.type`, or `traceloop.span.kind` of `llm` / `tool`), including **child** spans.
- Workflow roots and error spans (status ERROR, or an `exception` event).
- Allow-listed attributes: model, provider (`gen_ai.provider.name` or legacy `gen_ai.system`), operation, token counts (new `gen_ai.usage.input_tokens` / `output_tokens` and legacy `prompt_tokens` / `completion_tokens`), finish reason, `traceloop.workflow.name` / `entity.name`.

Each call becomes `llm.chat`, `llm.completion`, `llm.embedding` or `llm.tool`. The entity is `service.name` plus the workflow or agent name when present. `correlationId` is the trace id. Duration is computed from nanosecond timestamps with BigInt so the absolute instants are not forced through `Number`.

## Privacy

Prompts, completions, messages and `traceloop.entity.input` / `output` are **dropped in the adapter** and never written. Set `TRACELOOP_TRACE_CONTENT=false` (or `traceContent: false`) anyway so that content does not leave the application.

Limits match OpenTelemetry: traces only, JSON not protobuf, 1 MB and 500 stored spans per export. One OpenLLMetry connection per workspace.
