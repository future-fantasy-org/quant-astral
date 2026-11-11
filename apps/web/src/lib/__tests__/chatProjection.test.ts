// SSE 投影测试：part_created/appended/updated 与 run_finished 收敛
import { describe, expect, it, vi } from 'vitest';
import { chatStore, chatActions } from '../../stores/chat';
import { projectChatRun } from '../chatProjection';

function sseStream(frames: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  let i = 0;
  return new ReadableStream({
    pull(c) {
      if (i < frames.length) c.enqueue(enc.encode(frames[i++]));
      else c.close();
    },
  });
}

function mockSse(frames: string[]) {
  return vi.fn().mockResolvedValue(
    new Response(sseStream(frames), { status: 200, headers: { 'Content-Type': 'text/event-stream' } }),
  );
}

function seed(convId: string, outMsgId: string) {
  chatActions.setMessages(convId, [
    { id: 'm1', role: 'user', content: '帮我写策略', parts: [], status: 'done', error: null, created_at: '2026-01-01T00:00:00+08:00' },
    { id: outMsgId, role: 'assistant', content: '', parts: [], status: 'queued', error: null, created_at: '2026-01-01T00:00:01+08:00' },
  ]);
}

describe('chatProjection', () => {
  it('按事件顺序投影部件并在终态收敛', async () => {
    vi.stubGlobal(
      'fetch',
      mockSse([
        'id: 1\nevent: run_started\ndata: {"run_id":"r1"}\n\n',
        'id: 2\nevent: part_created\ndata: {"part":{"part_id":"p1","kind":"text","type":"text","status":"streaming","content":"","data":null,"seq_start":2,"seq_end":2}}\n\n',
        'id: 3\nevent: part_appended\ndata: {"part_id":"p1","delta":"你好"}\n\n',
        'id: 4\nevent: part_appended\ndata: {"part_id":"p1","delta":"，策略已生成"}\n\n',
        'id: 5\nevent: run_finished\ndata: {"status":"succeeded"}\n\n',
      ]),
    );
    const convId = 'c1';
    seed(convId, 'm2');
    projectChatRun({ conversationId: convId, runId: 'r1', eventsUrl: '/events', outputMessageId: 'm2' });

    await vi.waitFor(() => {
      const msgs = chatStore.getState().messagesByConv[convId];
      expect(msgs?.find((m) => m.id === 'm2')?.status).toBe('succeeded');
    });
    const part = chatStore
      .getState()
      .messagesByConv[convId]!.find((m) => m.id === 'm2')!
      .parts.find((p) => p.part_id === 'p1');
    expect(part?.content).toBe('你好，策略已生成');
    // 终态后运行状态清空（恢复输入器）
    expect(chatStore.getState().runsByConv[convId]).toBeUndefined();
    vi.unstubAllGlobals();
  });

  it('approval_required 产生待审批部件并置运行状态', async () => {
    vi.stubGlobal(
      'fetch',
      mockSse([
        'id: 1\nevent: run_started\ndata: {}\n\n',
        'id: 2\nevent: approval_required\ndata: {"approval_id":"a1","action":"create_strategy","target":"双均线策略","summary":"将创建策略草稿"}\n\n',
      ]),
    );
    const convId = 'c2';
    seed(convId, 'm2');
    projectChatRun({ conversationId: convId, runId: 'r2', eventsUrl: '/events', outputMessageId: 'm2' });
    await vi.waitFor(() => {
      expect(chatStore.getState().runsByConv[convId]?.status).toBe('waiting_approval');
    });
    const part = chatStore
      .getState()
      .messagesByConv[convId]!.find((m) => m.id === 'm2')!
      .parts.find((p) => p.part_id === 'approval-a1');
    expect(part?.kind).toBe('approval');
    vi.unstubAllGlobals();
  });
});

describe('chatProjection 平铺事件兼容', () => {
  it('兼容后端平铺 part_created 与 asset_card 事件', async () => {
    vi.stubGlobal(
      'fetch',
      mockSse([
        'id: 1\nevent: part_created\ndata: {"part_id":"pt1","kind":"text","content":"已生成因子","seq":1}\n\n',
        'id: 2\nevent: asset_card\ndata: {"part_id":"ac1","kind":"card","data":{"factor_id":"f1","name":"成交量排名因子"},"seq":2}\n\n',
        'id: 3\nevent: run_finished\ndata: {"status":"succeeded"}\n\n',
      ]),
    );
    const convId = 'c3';
    seed(convId, 'm2');
    projectChatRun({ conversationId: convId, runId: 'r3', eventsUrl: '/events', outputMessageId: 'm2' });
    await vi.waitFor(() => {
      expect(chatStore.getState().messagesByConv[convId]?.find((m) => m.id === 'm2')?.status).toBe('succeeded');
    });
    const parts = chatStore.getState().messagesByConv[convId]!.find((m) => m.id === 'm2')!.parts;
    expect(parts.find((p) => p.part_id === 'pt1')?.content).toBe('已生成因子');
    expect(parts.find((p) => p.part_id === 'ac1')?.kind).toBe('card');
    vi.unstubAllGlobals();
  });
});
