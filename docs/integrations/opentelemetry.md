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

- Stored: root spans and error spans. Each `service.name` becomes a process.
- Only a short list of attributes is kept (`STORED_ATTRIBUTES` in `otel.adapter.ts`).
- Limits: 1 MB and 500 stored spans per request.
- Not supported yet: logs, metrics, protobuf.
