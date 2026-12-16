// The shell's only way to the daemon: the session handshake, the typed API
// client, and a live feed of entity changes over the WebSocket.
import { createClient, type EntityChanged } from '@drydock/sdk';
import { useCallback, useEffect, useRef, useState } from 'react';

export const api = createClient(location.origin);

const listeners = new Set<(c: EntityChanged) => void>();
const agentListeners = new Set<(session: string) => void>();
let socket: WebSocket | null = null;

/** Get the session cookie, then keep a live socket open (reconnecting with backoff). */
export async function connect(): Promise<void> {
  const res = await fetch('/session', { credentials: 'same-origin' });
  if (!res.ok) throw new Error(`the daemon refused a session (${res.status})`);
  let delay = 500;
  const open = () => {
    socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    socket.onopen = () => {
      delay = 500;
      socket!.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'subscribe', params: {} }));
      for (const fn of listeners) fn({ op: 'save', collection: '*', id: '*', hash: null }); // catch up on anything missed
    };
    socket.onmessage = (e) => {
      const msg = JSON.parse(e.data);
      if (msg.method === 'entity.changed') for (const fn of listeners) fn(msg.params);
      if (msg.method === 'agent.update') for (const fn of agentListeners) fn(msg.params.session);
      // packages or schemas changed: everything may look different
      if (msg.method === 'library.changed') for (const fn of listeners) fn({ op: 'save', collection: '*', id: '*', hash: null });
    };
    socket.onclose = () => {
      setTimeout(open, delay);
      delay = Math.min(delay * 2, 10_000);
    };
  };
  open();
}

export function onChange(fn: (c: EntityChanged) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** A session's transcript or what it waits on changed. */
export function onAgentUpdate(fn: (session: string) => void): () => void {
  agentListeners.add(fn);
  return () => agentListeners.delete(fn);
}

/**
 * Load something from the API and load it again whenever an entity in one of
 * `collections` changes (any collection when omitted).
 */
/**
 * Data from the daemon, loaded again when `deps` change (cleared first: it is other data then), when one of
 * `collections` changes, and every `every` ms if given (kept while it loads, so nothing on screen blinks or replays
 * its entrance).
 */
export function useQuery<T>(load: () => Promise<T>, deps: unknown[], collections?: string[], every?: number) {
  const [data, setData] = useState<T | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const loadRef = useRef(load);
  loadRef.current = load;
  const reload = useCallback(() => {
    loadRef.current().then(
      (d) => {
        setData(d);
        setError(null);
      },
      (e) => setError(message(e)),
    );
  }, []);
  useEffect(() => {
    setData(undefined);
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  const key = collections?.join(',');
  useEffect(() => onChange((c) => (!collections || c.collection === '*' || collections.includes(c.collection)) && reload()), [key, reload]);
  useEffect(() => {
    if (!every) return;
    const t = setInterval(reload, every);
    return () => clearInterval(t);
  }, [every, reload]);
  return { data, error, reload };
}

/** An error for people. A daemon older than this page lacks its newer methods: say so. */
export function message(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  return /^no method /.test(m) ? `${m}. This Drydock is running older code than this page: restart it with drydock restart.` : m;
}
