import { OtelAdapter } from "./otel.adapter";

/**
 * OpenLLMetry (Traceloop) traces arrive as standard OTLP/JSON on the same
 * `/otlp/v1/traces` door as a collector. The vendor string is the join key
 * the catalogue, the minted API key and the stored `source` must share —
 * stamping `otel` here would make a connected OpenLLMetry integration look
 * permanently silent.
 */
export class OpenLlmetryAdapter extends OtelAdapter {
  constructor() {
    super("openllmetry");
  }
}
