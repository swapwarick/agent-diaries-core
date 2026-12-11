import { describe, expect, it } from "vitest";
import {
  OpenTelemetryApiLike,
  OpenTelemetryBridge,
  OpenTelemetrySpanLike,
} from "../src/core/tracing/OpenTelemetryBridge";
import { EventBus } from "../src/core/events/EventBus";
import { TraceRecord } from "../src/shared/types";

describe("OpenTelemetry bridge", () => {
  it("starts spans once, preserves parent context, and ends on completed trace records", async () => {
    const bus = new EventBus();
    const started: Array<{ name: string; context?: unknown; span: FakeSpan }> =
      [];
    class FakeSpan implements OpenTelemetrySpanLike {
      attributes: Record<string, string | number | boolean> = {};
      status?: { code: number; message?: string };
      endTime?: Date;
      constructor(readonly id: string) {}
      setAttribute(name: string, value: string | number | boolean): this {
        this.attributes[name] = value;
        return this;
      }
      setStatus(status: { code: number; message?: string }): this {
        this.status = status;
        return this;
      }
      spanContext() {
        return { traceId: "trace", spanId: this.id, traceFlags: 1 };
      }
      end(endTime?: Date): void {
        this.endTime = endTime;
      }
    }
    const api: OpenTelemetryApiLike = {
      context: { active: () => "root-context" },
      trace: {
        getTracer: () => ({
          startSpan: (name, _options, context) => {
            const span = new FakeSpan(name);
            started.push({ name, context, span });
            return span;
          },
        }),
        setSpan: (context, span) => ({ parent: context, span }),
      },
    };
    const bridge = new OpenTelemetryBridge(api, bus);
    const trace: TraceRecord = {
      traceId: "trace-id",
      workflowId: "workflow-id",
      name: "test",
      startTime: 1,
      status: "active",
      spans: [
        {
          spanId: "parent",
          traceId: "trace-id",
          name: "parent",
          startTime: 2,
          status: "ok",
        },
      ],
    };

    await bus.emit("TraceRecorded", { trace });
    trace.spans[0].endTime = 10;
    await bus.emit("TraceRecorded", { trace });
    trace.spans.push({
      spanId: "child",
      traceId: "trace-id",
      parentSpanId: "parent",
      name: "child",
      startTime: 3,
      endTime: 9,
      status: "error",
      attributes: { error: "failed" },
    });
    await bus.emit("TraceRecorded", { trace });

    expect(started.map(({ name }) => name)).toEqual(["parent", "child"]);
    expect(started[0].span.endTime).toEqual(new Date(10));
    expect(started[1].context).toMatchObject({ span: started[0].span });
    expect(started[1].span.status).toEqual({ code: 2, message: "failed" });
    bridge.dispose();
  });
});
