# OpenTelemetry (MVP: traces only)

Point a collector at InsideMap with an API key that has `events:write`:

```yaml
exporters:
  otlphttp/insidemap:
    traces_endpoint: https://insidemap-api.onrender.com/api/v1/otlp/v1/traces
    encoding: json
    headers:
      X-API-Key: ${env:INSIDEMAP_API_KEY}

processors:
  batch:
    send_batch_max_size: 500

service:
  pipelines:
    traces:
      receivers: [otlp]
      processors: [batch]
      exporters: [otlphttp/insidemap]
```

- Stored: root spans, error spans, and LLM calls (`gen_ai.*`), including nested LLM child spans. Each `service.name` becomes a process.
- Only a short list of attributes is kept (`STORED_ATTRIBUTES` / `LLM_STORED_ATTRIBUTES` in `otel.adapter.ts`). Prompts and completions are dropped.
- Limits: 1 MB and 500 stored spans per request.
- Not supported yet: logs, metrics, protobuf.
- LLM apps using the Traceloop SDK should connect the [OpenLLMetry](openllmetry.md) catalogue entry on this same endpoint.
