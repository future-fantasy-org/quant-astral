import { describe, expect, it } from "vitest";
import {
  applyEvent,
  applyEvents,
  emptyProjection,
  type ProjectionState,
} from "./chatProjection";

function running(): ProjectionState {
  return applyEvents(emptyProjection, [
    { seq: 1, type: "part_created", data: { part_id: "t1", kind: "text" } },
    { seq: 2, type: "part_appended", data: { part_id: "t1", text: "你好" } },
    { seq: 3, type: "part_created", data: { part_id: "a1", kind: "activity", category: "thinking" } },
  ]);
}

describe("chatProjection reducer", () => {
  it("part_created/appended 构建文本部件", () => {
    const s = running();
    const t = s.parts.find((p) => p.id === "t1")!;
    expect(t.kind).toBe("text");
    expect(t.text).toBe("你好");
    expect(t.status).toBe("running");
    expect(s.lastSeq).toBe(3);
  });

  it("seq 去重：旧序号忽略，重复创建去重", () => {
    const s = running();
    const dup = applyEvent(s, { seq: 2, type: "part_appended", data: { part_id: "t1", text: "重复" } });
    expect(dup).toBe(s);
    const dupCreate = applyEvent(s, {
      seq: 4,
      type: "part_created",
      data: { part_id: "t1", kind: "text" },
    });
    expect(dupCreate.parts.filter((p) => p.id === "t1")).toHaveLength(1);
  });

  it("part_updated 更新状态与数据", () => {
    let s = running();
    s = applyEvent(s, { seq: 4, type: "part_updated", data: { part_id: "a1", status: "done" } });
    expect(s.parts.find((p) => p.id === "a1")!.status).toBe("done");
    s = applyEvent(s, {
      seq: 5,
      type: "part_updated",
      data: { part_id: "a1", data: { missing: ["symbols"] } },
    });
    expect(s.parts.find((p) => p.id === "a1")!.data).toEqual({ missing: ["symbols"] });
  });

  it("run_terminal 收敛 running 部件并记录状态", () => {
    let s = running();
    s = applyEvent(s, { seq: 9, type: "run_terminal", data: { status: "succeeded", error: null } });
    expect(s.runStatus).toBe("succeeded");
    expect(s.parts.every((p) => p.status !== "running")).toBe(true);
    const failed = applyEvent(s, { seq: 99, type: "run_terminal", data: { status: "failed", error: "x" } });
    // 终态事件重复仍推进（run 已无 running 部件），记录 error
    expect(failed.error).toBe("x");
  });

  it("断线重连不重复应用：重放已处理事件状态不变", () => {
    const s = running();
    const afterTerminal = applyEvent(s, {
      seq: 10,
      type: "run_terminal",
      data: { status: "succeeded", error: null },
    });
    // EventSource 重连后重发 seq<=10 的事件：全部忽略
    const replayed = applyEvents(afterTerminal, [
      { seq: 1, type: "part_created", data: { part_id: "t1", kind: "text" } },
      { seq: 3, type: "part_created", data: { part_id: "a1", kind: "activity" } },
      { seq: 10, type: "run_terminal", data: { status: "succeeded", error: null } },
    ]);
    expect(replayed).toBe(afterTerminal);
    expect(replayed.parts).toHaveLength(2);
    expect(replayed.lastSeq).toBe(10);
  });

  it("乱序到达的旧事件不会覆盖新内容", () => {
    let s = running();
    s = applyEvent(s, { seq: 5, type: "part_appended", data: { part_id: "t1", text: "世界" } });
    const late = applyEvent(s, { seq: 2, type: "part_appended", data: { part_id: "t1", text: "乱序" } });
    expect(late.parts.find((p) => p.id === "t1")!.text).toBe("你好世界");
  });
});
