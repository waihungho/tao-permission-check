/** The only two things the reader needs from a node. Tests replace this with an in-memory chain. */
export interface Rpc {
  readonly node: string;
  request(method: string, params: unknown[]): Promise<unknown>;
  close(): void;
}

export class NodeError extends Error {
  override name = "NodeError";
}

const reasonOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function connect(node: string, timeoutMs = 15_000): Promise<Rpc> {
  return new Promise((resolve, reject) => {
    let ws: WebSocket;
    try {
      ws = new WebSocket(node);
    } catch (e) {
      reject(new NodeError(`${node} is not a usable node address: ${reasonOf(e)}`));
      return;
    }
    let nextId = 0;
    let closed: string | null = null;
    const waiting = new Map<number, { done: (v: unknown) => void; fail: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();

    const shut = (why: string) => {
      closed ??= why;
      clearTimeout(opening);
      for (const w of waiting.values()) {
        clearTimeout(w.timer);
        w.fail(new NodeError(closed));
      }
      waiting.clear();
      reject(new NodeError(closed));
    };
    const opening = setTimeout(() => {
      shut(`${node} did not answer within ${timeoutMs / 1000} seconds`);
      ws.close();
    }, timeoutMs);

    ws.onerror = () => shut(`the connection to ${node} failed`);
    ws.onclose = () => shut(`the connection to ${node} closed`);
    ws.onmessage = (event) => {
      let msg: { id?: number; result?: unknown; error?: { message?: string } };
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        shut(`${node} sent an answer that is not valid JSON`);
        ws.close();
        return;
      }
      const w = msg.id === undefined ? undefined : waiting.get(msg.id);
      if (!w) return;
      waiting.delete(msg.id!);
      clearTimeout(w.timer);
      if (msg.error) w.fail(new NodeError(`the node refused the request: ${msg.error.message ?? "no reason given"}`));
      else w.done(msg.result);
    };
    ws.onopen = () => {
      clearTimeout(opening);
      resolve({
        node,
        request: (method, params) =>
          new Promise((done, fail) => {
            if (closed) return fail(new NodeError(closed));
            const id = ++nextId;
            const timer = setTimeout(() => {
              waiting.delete(id);
              fail(new NodeError(`the node did not answer ${method} within ${timeoutMs / 1000} seconds`));
            }, timeoutMs);
            waiting.set(id, { done, fail, timer });
            ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
          }),
        close: () => ws.close(),
      });
    };
  });
}

/** Tries each node in turn and returns the first that connects. */
export async function connectToAny(nodes: readonly string[], timeoutMs?: number): Promise<Rpc> {
  const failures: string[] = [];
  for (const node of nodes) {
    try {
      return await connect(node, timeoutMs);
    } catch (e) {
      failures.push(reasonOf(e));
    }
  }
  throw new NodeError(`No node could be reached: ${failures.join("; ")}`);
}
