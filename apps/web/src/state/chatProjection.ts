/** 对话流投影 reducer：处理 part_created/appended/updated 与 run_terminal，seq 去重。 */

export interface ChatPart {
  id: string;
  kind: "text" | "activity" | "card";
  category?: string | null;
  status: string;
  text: string;
  data?: Record<string, unknown> | null;
}

export interface ProjectionState {
  parts: ChatPart[];
  /** 已处理的最大事件序号；小于等于它的重复/过期事件直接忽略。 */
  lastSeq: number;
  runStatus: string | null;
  error?: string | null;
}

export const emptyProjection: ProjectionState = {
  parts: [],
  lastSeq: -1,
  runStatus: null,
  error: null,
};

interface ChatEvent {
  seq: number;
  type: string;
  data: Record<string, unknown>;
}

/** 应用单个事件；返回新状态。seq <= lastSeq 的重复事件原样返回（断线重连不重复应用）。 */
export function applyEvent(
  state: ProjectionState,
  event: ChatEvent
): ProjectionState {
  if (typeof event.seq !== "number" || event.seq <= state.lastSeq) {
    return state; // 旧序号忽略
  }
  const parts = state.parts.map((p) => ({ ...p }));
  const find = (id: unknown) => parts.find((p) => p.id === id);
  let next: ProjectionState = { ...state, lastSeq: event.seq, parts };

  switch (event.type) {
    case "part_created": {
      const { part_id } = event.data as { part_id: string };
      if (find(part_id)) return next; // 创建按 ID 去重
      parts.push({
        id: part_id,
        kind: ((event.data.kind as ChatPart["kind"]) ?? "text"),
        category: (event.data.category as string) ?? null,
        status: (event.data.status as string) ?? "running",
        text: "",
        data: null,
      });
      return next;
    }
    case "part_appended": {
      const { part_id, text } = event.data as { part_id: string; text: string };
      const p = find(part_id);
      if (p) p.text += text ?? "";
      return next;
    }
    case "part_updated": {
      const { part_id } = event.data as { part_id: string };
      const p = find(part_id);
      if (p) {
        if ("status" in event.data) p.status = event.data.status as string;
        if ("data" in event.data)
          p.data = event.data.data as Record<string, unknown>;
        if ("message" in event.data) p.category = event.data.message as string;
      }
      return next;
    }
    case "run_terminal": {
      // 终态收敛仍在执行中的部件
      for (const p of parts) {
        if (p.status === "running") {
          p.status = event.data.status === "succeeded" ? "done" : String(event.data.status);
        }
      }
      next.runStatus = String(event.data.status);
      next.error = (event.data.error as string | null) ?? null;
      return next;
    }
    default:
      return next; // 未知事件只推进序号
  }
}

export function applyEvents(state: ProjectionState, events: ChatEvent[]): ProjectionState {
  return events.reduce(applyEvent, state);
}
