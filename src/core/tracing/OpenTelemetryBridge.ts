import { EventBus, defaultEventBus } from "../events/EventBus";
import { TraceRecord } from "../../shared/types";

/** Minimal OpenTelemetry API surface used by the bridge. */
export interface OpenTelemetrySpanLike {
  setAttribute(
    name: string,
    value: string | number | boolean,
  ): OpenTelemetrySpanLike;
  setStatus(status: { code: number; message?: string }): OpenTelemetrySpanLike;
  spanContext(): { traceId: string; spanId: string; traceFlags: number };
  end(endTime?: Date): void;
}

export interface OpenTelemetryTracerLike {
  startSpan(
    name: string,
    options?: { startTime?: Date },
    context?: unknown,
  ): OpenTelemetrySpanLike;
}

export interface OpenTelemetryApiLike {
  context: { active(): unknown };
  trace: {
    getTracer(name: string, version?: string): OpenTelemetryTracerLike;
    setSpan(context: unknown, span: OpenTelemetrySpanLike): unknown;
  };
}

/**
 * Exports Agent Diaries spans to an installed OpenTelemetry API instance.
 * This bridge has no OpenTelemetry runtime dependency; pass `@opentelemetry/api`
 * from the host application. Call `dispose()` when the bridge is no longer used.
 */
export class OpenTelemetryBridge {
  private readonly tracer: OpenTelemetryTracerLike;
  private readonly spans = new Map<string, OpenTelemetrySpanLike>();
  private readonly ended = new Set<string>();
  private readonly unsubscribe: () => void;

  constructor(
    api: OpenTelemetryApiLike,
    eventBus: EventBus = defaultEventBus,
    instrumentationName = "@agent-diaries/core",
    version?: string,
    private readonly maxBufferedSpans = 5_000,
  ) {
    this.tracer = api.trace.getTracer(instrumentationName, version);
    this.api = api;
    this.unsubscribe = eventBus.on("TraceRecorded", async ({ trace }) => {
      this.exportTrace(trace);
    });
  }

  private readonly api: OpenTelemetryApiLike;

  private exportTrace(trace: TraceRecord): void {
    for (const spanRecord of trace.spans) {
      let span = this.spans.get(spanRecord.spanId);
      if (!span) {
        const parent = spanRecord.parentSpanId
          ? this.spans.get(spanRecord.parentSpanId)
          : undefined;
        const context = parent
          ? this.api.trace.setSpan(this.api.context.active(), parent)
          : this.api.context.active();
        span = this.tracer.startSpan(
          spanRecord.name,
          { startTime: new Date(spanRecord.startTime) },
          context,
        );
        this.spans.set(spanRecord.spanId, span);
        span.setAttribute("agent_diaries.trace_id", trace.traceId);
        span.setAttribute("agent_diaries.span_id", spanRecord.spanId);
        if (trace.workflowId)
          span.setAttribute("agent_diaries.workflow_id", trace.workflowId);
        if (spanRecord.parentSpanId) {
          span.setAttribute(
            "agent_diaries.parent_span_id",
            spanRecord.parentSpanId,
          );
        }
        for (const [key, value] of Object.entries(
          spanRecord.attributes ?? {},
        )) {
          if (
            typeof value === "string" ||
            typeof value === "number" ||
            typeof value === "boolean"
          ) {
            span.setAttribute(key, value);
          } else if (value != null) {
            try {
              const serialized = JSON.stringify(value);
              if (serialized !== undefined) span.setAttribute(key, serialized);
            } catch {
              // Omit non-serializable attributes rather than interrupting trace export.
            }
          }
        }
      }

      if (
        spanRecord.endTime !== undefined &&
        !this.ended.has(spanRecord.spanId)
      ) {
        span.setStatus({
          code: spanRecord.status === "error" ? 2 : 1,
          ...(spanRecord.status === "error" &&
          typeof spanRecord.attributes?.error === "string"
            ? { message: spanRecord.attributes.error }
            : {}),
        });
        span.end(new Date(spanRecord.endTime));
        this.ended.add(spanRecord.spanId);
        this.trimEndedSpans();
      }
    }
  }

  private trimEndedSpans(): void {
    while (this.spans.size > this.maxBufferedSpans) {
      const oldestEnded = Array.from(this.spans.keys()).find((spanId) =>
        this.ended.has(spanId),
      );
      if (!oldestEnded) return;
      this.spans.delete(oldestEnded);
      this.ended.delete(oldestEnded);
    }
  }

  /** Unsubscribes from future trace updates. */
  dispose(): void {
    this.unsubscribe();
  }
}
