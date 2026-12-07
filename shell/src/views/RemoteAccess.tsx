// Settings › Remote access: the hostnames a tunnel of yours reaches Drydock at,
// pairing a phone by QR code, and the devices paired (docs/remote-plan.md).
// The QR code is drawn here, from the link, by uqr (MIT, no dependencies):
// nothing is sent to any service to make it.
import { useEffect, useState } from 'react';
import { encode } from 'uqr';
import { api, message, useQuery } from '../lib/api';

/** A link as a QR code, drawn as one SVG path. */
function Qr({ text, label }: { text: string; label: string }) {
  const { data, size } = encode(text, { ecc: 'M', border: 2 });
  let d = '';
  data.forEach((row, y) => row.forEach((on, x) => {
    if (on) d += `M${x} ${y}h1v1h-1z`;
  }));
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${size} ${size}`} width={220} height={220} shapeRendering="crispEdges" style={{ background: '#fff', borderRadius: 6 }}>
      <path d={d} fill="#000" />
    </svg>
  );
}

/** "4:32" until it expires, "expired" after. */
function useLeft(until: string | null): string | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!until) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [until]);
  if (!until) return null;
  const s = Math.max(0, Math.round((Date.parse(until) - now) / 1000));
  return s ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : null;
}

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'never');

export function RemoteAccess() {
  const hosts = useQuery(() => api.call('remote.hosts', {}), [], []);
  const devices = useQuery(() => api.call('devices.list', {}), [], []);
  const [host, setHost] = useState('');
  const [pairing, setPairing] = useState<{ code: string; expiresAt: string; links: string[] } | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const left = useLeft(pairing?.expiresAt ?? null);
  // once paired (or expired), the list may have someone new
  useEffect(() => {
    if (!pairing) return;
    const t = setInterval(() => devices.reload(), 3000);
    return () => clearInterval(t);
  }, [pairing, devices.reload]);

  const act = (fn: () => Promise<unknown>) => {
    setBusy(true);
    return fn()
      .then(() => setError(null), (e) => setError(message(e)))
      .finally(() => setBusy(false));
  };
  const list = hosts.data?.hosts ?? [];

  return (
    <div className="page stack" style={{ gap: 16 }}>
      <section className="card stack" style={{ maxWidth: 720 }}>
        <b>Remote access</b>
        <span className="muted" style={{ fontSize: 13 }}>
          Reach Drydock from your phone through a tunnel you run, such as Tailscale serve or Cloudflare Tunnel. Drydock still listens on this computer only; the tunnel passes requests on. Under these names only a paired device gets in, and only to see Home and answer what waits on you: everything else stays on this computer. The tunnel must use HTTPS and pass the name it was reached at on to Drydock.
        </span>
        {list.length === 0 && <span className="muted">No names yet: Drydock answers on this computer only.</span>}
        {list.map((h) => (
          <div key={h} className="row">
            <span className="mono" style={{ flex: 1 }}>https://{h}/</span>
            <button className="btn quiet" disabled={busy} onClick={() => act(() => api.call('remote.removeHost', { host: h }).then(() => hosts.reload()))}>Remove</button>
          </div>
        ))}
        <form className="row" onSubmit={(e) => {
          e.preventDefault();
          if (host.trim()) void act(() => api.call('remote.addHost', { host: host.trim() }).then(() => (setHost(''), hosts.reload())));
        }}>
          <input className="input mono" style={{ flex: 1 }} placeholder="mac.your-tailnet.ts.net or mac.your-tailnet.ts.net:8240" value={host} onChange={(e) => setHost(e.target.value)} aria-label="Hostname" />
          <button className="btn" disabled={busy || !host.trim()}>Add</button>
        </form>
      </section>

      <section className="card stack" style={{ maxWidth: 720 }}>
        <b>Pair a device</b>
        <span className="muted" style={{ fontSize: 13 }}>Scan the code with the app you are pairing (any app that speaks Drydock's device API), or type the code there. It works once, for five minutes.</span>
        {pairing && left ? (
          <>
            {pairing.links.length ? (
              <div className="row" style={{ flexWrap: 'wrap', gap: 16 }}>
                {pairing.links.map((l) => (
                  <div key={l} className="stack" style={{ alignItems: 'center', gap: 4 }}>
                    <Qr text={l} label={`Pairing code for ${new URL(l).host}`} />
                    <span className="muted mono" style={{ fontSize: 12 }}>{new URL(l).host}</span>
                  </div>
                ))}
              </div>
            ) : (
              <span className="muted">Add a name above for a phone to reach Drydock at; the code below still pairs a client on this computer.</span>
            )}
            <div className="row">
              <span className="mono" style={{ fontSize: 18, letterSpacing: 1 }} aria-label="Pairing code">{pairing.code}</span>
              <span className="muted">expires in {left}</span>
              <span style={{ flex: 1 }} />
              <button className="btn quiet" onClick={() => setPairing(null)}>Done</button>
            </div>
          </>
        ) : (
          <div className="row">
            <button className="btn primary" disabled={busy} onClick={() => act(() => api.call('devices.pairBegin', {}).then(setPairing))}>{pairing ? 'Make a new code' : 'Show a pairing code'}</button>
            {pairing && <span className="muted">That code has expired.</span>}
          </div>
        )}
      </section>

      <section className="card stack" style={{ maxWidth: 720 }}>
        <b>Paired devices</b>
        {devices.data?.length === 0 && <span className="muted">None yet.</span>}
        {devices.data?.map((x) => (
          <div key={x.id} className="row" style={{ alignItems: 'baseline' }}>
            <span style={{ flex: 1 }}>
              <b>{x.name}</b>{' '}
              <span className="muted" style={{ fontSize: 13 }}>paired {when(x.pairedAt)} · last seen {when(x.lastSeen)}{x.lastAddress ? ` from ${x.lastAddress}` : ''}</span>
            </span>
            {confirm === x.id ? (
              <span className="row" role="group" aria-label={`Unpair ${x.name}?`}>
                <span className="muted">Unpair it? It is signed out at once.</span>
                <button className="btn" disabled={busy} onClick={() => act(() => api.call('devices.revoke', { id: x.id }).then(() => (setConfirm(null), devices.reload())))}>Unpair</button>
                <button className="btn quiet" onClick={() => setConfirm(null)}>Keep</button>
              </span>
            ) : (
              <button className="btn quiet" onClick={() => setConfirm(x.id)}>Revoke</button>
            )}
          </div>
        ))}
        {devices.error && <div className="error">{devices.error}</div>}
      </section>
      {(error || hosts.error) && <div className="error" style={{ maxWidth: 720 }}>{error ?? hosts.error}</div>}
    </div>
  );
}
