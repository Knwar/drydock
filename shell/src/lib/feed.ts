// A conversation that loads as you scroll: its last PAGE posts first, and a
// page of older ones each time you scroll near the top, keeping your place.
// Once older pages are in, it follows changes from the oldest post loaded on
// (`from`), so nothing between the pages and the newest posts goes missing.
// New posts at the end scroll it to the bottom, as before.
import type { Post } from '@drydock/sdk';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api, message, onChange } from './api';

const PAGE = 50;

export function useFeed(scope: string) {
  const [posts, setPosts] = useState<Post[] | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  // the oldest post loaded: the cursor for older pages and for following changes
  const anchor = useRef<string | null>(null);
  const busy = useRef(false);
  const live = useRef(scope);
  live.current = scope;

  const reload = useCallback(async () => {
    try {
      const got = await api.call('home.feed', anchor.current ? { scope, from: anchor.current } : { scope, limit: PAGE });
      if (live.current !== scope) return;
      // the first page, or the anchor is gone (deleted): start again from what came back
      if (!anchor.current || got[0]?.id !== anchor.current) {
        if (!anchor.current) setMore(got.length === PAGE);
        anchor.current = got[0]?.id ?? null;
      }
      setPosts(got);
      setError(null);
    } catch (e) {
      setError(message(e));
    }
  }, [scope]);

  const loadOlder = useCallback(async () => {
    if (!anchor.current || busy.current) return;
    busy.current = true;
    setLoadingOlder(true);
    try {
      const got = await api.call('home.feed', { scope, before: anchor.current, limit: PAGE });
      if (live.current !== scope) return;
      if (got.length) {
        anchor.current = got[0].id;
        setPosts((p) => [...got, ...(p ?? []).filter((x) => !got.some((g) => g.id === x.id))]);
      }
      setMore(got.length === PAGE);
    } catch (e) {
      setError(message(e));
    } finally {
      busy.current = false;
      setLoadingOlder(false);
    }
  }, [scope]);

  /** Load back to a post (one opened from a link that is older than what is loaded). */
  const reach = useCallback(
    (id: string) => {
      anchor.current = id;
      void reload();
    },
    [reload],
  );

  useEffect(() => {
    anchor.current = null;
    setPosts(undefined);
    setMore(false);
    void reload();
  }, [reload]);
  useEffect(() => onChange((c) => (c.collection === '*' || c.collection === 'posts') && void reload()), [reload]);

  // ── scrolling: older pages near the top, the place kept when they land, the end followed ──
  // the conversation's box, as a state: the chat unmounts while another tab shows
  const [node, setNode] = useState<HTMLElement | null>(null);
  const top = useRef<HTMLDivElement>(null);
  const seen = useRef<{ first?: string; last?: string; height: number }>({ height: 0 });
  // at the end: it stays there as posts come and as they render (cards fill in after)
  const pinned = useRef(true);
  // (before the layout effect below, in the same commit: a remounted chat starts at its end)
  useLayoutEffect(() => {
    seen.current = { height: 0 };
    pinned.current = true;
  }, [scope, node]);
  useEffect(() => {
    if (!node) return;
    const on = () => (pinned.current = node.scrollHeight - node.clientHeight - node.scrollTop < 40);
    node.addEventListener('scroll', on, { passive: true });
    return () => node.removeEventListener('scroll', on);
  }, [node]);
  useLayoutEffect(() => {
    if (!node || !posts) return;
    const first = posts[0]?.id;
    const last = posts[posts.length - 1]?.id;
    const was = seen.current;
    if (was.last === undefined || last !== was.last) (node.scrollTop = node.scrollHeight), (pinned.current = true);
    else if (first !== was.first) node.scrollTop += node.scrollHeight - was.height;
    seen.current = { first, last, height: node.scrollHeight };
  }, [posts, node]);
  // a post growing as it renders: at the end, stay there; above what is read, keep the place
  useEffect(() => {
    if (!node) return;
    const heights = new WeakMap<Element, number>();
    const ro = new ResizeObserver((entries) => {
      if (pinned.current) node.scrollTop = node.scrollHeight;
      else {
        const view = node.getBoundingClientRect().top;
        let shift = 0;
        for (const e of entries) {
          const r = e.target.getBoundingClientRect();
          const was = heights.get(e.target);
          heights.set(e.target, r.height);
          if (was !== undefined && r.bottom <= view) shift += r.height - was;
        }
        node.scrollTop += shift;
      }
      seen.current.height = node.scrollHeight;
    });
    for (const c of Array.from(node.children)) heights.set(c, c.getBoundingClientRect().height), ro.observe(c);
    // a reply streaming in grows without a new post: at the end, follow it
    const mo = new MutationObserver(() => pinned.current && (node.scrollTop = node.scrollHeight));
    mo.observe(node, { childList: true, subtree: true, characterData: true });
    return () => (ro.disconnect(), mo.disconnect());
  }, [posts, node]);
  useEffect(() => {
    const t = top.current;
    if (!node || !t || !more) return;
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && void loadOlder(), { root: node, rootMargin: '400px 0px 0px 0px' });
    io.observe(t);
    return () => io.disconnect();
  }, [more, loadOlder, posts, node]);

  return { posts, error, more, loadingOlder, loadOlder, reload, reach, box: setNode, top };
}
