// Hash routes: #/notes/<id>, #/boards/<id>, #/c/<collection>[/<id>], #/packages, #/inspector.
import { useEffect, useState } from 'react';

export const parts = () => location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);

export function useRoute(): string[] {
  const [route, setRoute] = useState(parts);
  useEffect(() => {
    const on = () => setRoute(parts());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}

export const go = (...segments: string[]) => {
  location.hash = '/' + segments.map(encodeURIComponent).join('/');
};

export const href = (...segments: string[]) => '#/' + segments.map(encodeURIComponent).join('/');
