// How long ago, short ("40s", "12 min", "3 h", "2 d"), and a daemon link
// ("workspaces/<id>/brief", "pr/<id>") as a shell address.
import { href } from './router';

export const ago = (iso: string | null) => {
  if (!iso) return '';
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.round(s / 60)} min` : s < 48 * 3600 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 86400)} d`;
};

export const routeOf = (h: string) => href(...h.split('/'));

/** A time of day, as a post shows it: "9:14 AM". */
export const when = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
