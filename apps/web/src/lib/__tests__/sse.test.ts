// SSEClient 测试：帧解析、seq 去重、Last-Event-ID 头
import { describe, expect, it, vi } from 'vitest';
import { SseClient } from '../sse';

function sseStream(frames: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let i = 0;
  return new ReadableStream({
    pull(controller) {
      if (i < frames.length) controller.enqueue(encoder.encode(frames[i++]));
      else controller.close();
    },
  });
}

function mockSseFetch(frames: string[]) {
  return vi.fn().mockResolvedValue(
    new Response(sseStream(frames), {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    }),
  );
}

describe('SseClient', () => {
  it('解析 event/id/data 帧并投递 JSON', async () => {
    const events: unknown[] = [];
    const fetchMock = mockSseFetch(['id: 1\nevent: run_started\ndata: {"run_id":"r1"}\n\n']);
    vi.stubGlobal('fetch', fetchMock);
    const client = new SseClient({
      url: '/events',
      onEvent: (e) => events.push(e),
    });
    client.start();
    await vi.waitFor(() => expect(events).toHaveLength(1));
    expect(events[0]).toMatchObject({ seq: 1, type: 'run_started', data: { run_id: 'r1' } });
    client.close();
    vi.unstubAllGlobals();
  });

  it('按 seq 去重：小于等于 lastSeq 的事件被丢弃', async () => {
    const events: unknown[] = [];
    const fetchMock = mockSseFetch([
      'id: 5\nevent: part_appended\ndata: {"seq":5}\n\n',
      'id: 4\nevent: part_appended\ndata: {"seq":4}\n\n',
      'id: 6\nevent: part_appended\ndata: {"seq":6}\n\n',
    ]);
    vi.stubGlobal('fetch', fetchMock);
    const client = new SseClient({
      url: '/events',
      lastSeq: 4,
      onEvent: (e) => events.push(e),
    });
    client.start();
    await vi.waitFor(() => expect(events).toHaveLength(2));
    expect((events[0] as { seq: number }).seq).toBe(5);
    expect((events[1] as { seq: number }).seq).toBe(6);
    expect(client.lastEventId).toBe(6);
    client.close();
    vi.unstubAllGlobals();
  });

  it('请求携带 Authorization 与 Last-Event-ID 头', async () => {
    const fetchMock = mockSseFetch(['id: 9\nevent: run_finished\ndata: {"status":"succeeded"}\n\n']);
    vi.stubGlobal('fetch', fetchMock);
    const client = new SseClient({
      url: '/events',
      token: 'tok',
      lastSeq: 3,
      onEvent: () => {},
    });
    client.start();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer tok');
    expect(headers['Last-Event-ID']).toBe('3');
    client.close();
    vi.unstubAllGlobals();
  });
});
