// A typed JSON-RPC client for the daemon's HTTP endpoint. Runs anywhere fetch
// does: Node, a browser, the extension host.
import { ErrorCode, type Method, type Params, type Result, type RpcError } from './rpc.js';

export class RpcFault extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
  }

  static from(e: RpcError): RpcFault {
    return new RpcFault(e.code, e.message, e.data);
  }

  get vetoed(): boolean {
    return this.code === ErrorCode.Vetoed;
  }
}

export interface Client {
  call<M extends Method>(method: M, ...params: {} extends Params<M> ? [Params<M>?] : [Params<M>]): Promise<Result<M>>;
}

/** `base` is the daemon's address (http://127.0.0.1:7800); `token` a bearer token, or none for a browser with its session cookie. */
export function createClient(base: string, token?: string): Client {
  let next = 1;
  return {
    async call(method, ...rest) {
      const res = await fetch(`${base}/rpc`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ jsonrpc: '2.0', id: next++, method, params: rest[0] ?? {} }),
      });
      const body = (await res.json()) as { result?: unknown; error?: RpcError };
      if (body.error) throw RpcFault.from(body.error);
      return body.result as never;
    },
  };
}
