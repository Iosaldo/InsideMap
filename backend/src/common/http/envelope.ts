/**
 * Response envelopes.
 *
 * One success shape and one error shape across every endpoint, so a client
 * writes response handling once.
 */

export interface ResponseMeta {
  requestId: string;
  /** When the server produced this response, epoch milliseconds. */
  generatedAt: number;
  pagination?: {
    nextCursor: string | null;
    hasMore: boolean;
    limit: number;
  };
  /**
   * Set when the response is knowingly incomplete — a collector is lagging or a
   * source is unreachable. The UI can then say so instead of quietly
   * under-reporting, which is the failure mode that erodes trust in a
   * monitoring product fastest.
   */
  partial?: {
    reason: string;
    missingSources: string[];
    coverage: number;
  };
}

export interface SuccessEnvelope<T> {
  data: T;
  meta: ResponseMeta;
}

export interface ErrorEnvelope {
  error: {
    code: string;
    message: string;
    detail?: string;
    requestId: string;
    resource?: string;
    feature?: string;
    limit?: number | null;
    current?: number;
    plan?: string;
    upgradeRequired?: boolean;
  };
}

export function success<T>(data: T, meta: ResponseMeta): SuccessEnvelope<T> {
  return { data, meta };
}
