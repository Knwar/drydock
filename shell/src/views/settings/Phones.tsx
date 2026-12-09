// Settings › Phones and remote access (docs/remote-plan.md): the phones paired
// with Drydock, pairing a new one by QR code, and the addresses a tunnel of
// yours (Tailscale serve, Cloudflare Tunnel) reaches Drydock at. Under those
// addresses only a paired phone gets in, and only to Home and what waits on
// you; the full app stays on this computer. The QR code is drawn here by uqr
// (MIT, no dependencies): nothing is sent anywhere to make it.
import { Plus, Smartphone, Timer } from 'lucide-react';
import { useEffect, useState } from 'react';
import { encode } from 'uqr';
import { Dialog, Field, ListRow, PageHead, RowMenu, Section, Status, useAction } from '../../components/Controls';
import { api, useQuery } from '../../lib/api';

/** A link as a QR code, drawn as one SVG path. */
function Qr({ text, label }: { text: string; label: string }) {
  const { data, size } = encode(text, { ecc: 'M', border: 2 });
  let d = '';
  data.forEach((row, y) => row.forEach((on, x) => {
    if (on) d += `M${x} ${y}h1v1h-1z`;
  }));
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${size} ${size}`} width={200} height={200} shapeRendering="crispEdges" style={{ background: '#fff', borderRadius: 8, flex: 'none' }}>
      <path d={d} fill="#000" />
    </svg>
  );
}

/** "4:32" until it expires, null after. */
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

const ago = (iso: string | null) => {
  if (!iso) return 'not used yet';
  const m = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (m < 2) return 'used just now';
  if (m < 60) return `used ${m} minutes ago`;
  if (m < 48 * 60) return `used ${Math.round(m / 60)} hours ago`;
  return `used ${Math.round(m / 1440)} days ago`;
};

/** Pair a phone: a code that works once, for five minutes, as a QR code and as text. */
function PairDialog({ hosts, close }: { hosts: string[]; close: () => void }) {
  const { busy, error, run } = useAction();
  const [pairing, setPairing] = useState<{ code: string; expiresAt: string; links: string[] } | null>(null);
  const left = useLeft(pairing?.expiresAt ?? null);
  const fresh = () => run(async () => setPairing(await api.call('devices.pairBegin', {})));
  useEffect(() => void fresh(), []);
  const link = pairing?.links[0];
  return (
    <Dialog title="Pair a phone" width={600} onClose={close} footer={<><button className="btn" disabled={busy} onClick={() => void fresh()}>New code</button><button className="btn primary lg" onClick={close}>Done</button></>}>
      {!hosts.length && <div className="note">Add an address below first, so the phone can reach Drydock when you are away. Without one, the code pairs an app on this computer only.</div>}
      {pairing && left ? (
        <div className="row" style={{ gap: 22, alignItems: 'flex-start', flexWrap: 'wrap' }}>
          {link && <Qr text={link} label={`Pairing code for ${new URL(link).host}`} />}
          <div className="stack" style={{ flex: 1, minWidth: 220, gap: 14 }}>
            <ol style={{ margin: 0, paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <li>Open the Drydock app on your phone.</li>
              <li>Choose <b>Pair with a computer</b> and scan this code.</li>
              <li>Give the phone a name. That’s it.</li>
            </ol>
            <div className="stack" style={{ gap: 4 }}>
              <span className="muted" style={{ fontSize: 12.5 }}>Can’t scan? Type this code</span>
              <span className="mono" style={{ fontSize: 16, letterSpacing: 1 }} aria-label="Pairing code">{pairing.code}</span>
            </div>
            <span className="muted row" style={{ gap: 6, fontSize: 13 }}><Timer size={14} aria-hidden />Works once, for {left} more</span>
          </div>
        </div>
      ) : pairing ? <p style={{ margin: 0 }}>That code has expired. Choose New code for another.</p> : <p className="muted" style={{ margin: 0 }}>Making a code…</p>}
      {error && <div className="error">{error}</div>}
    </Dialog>
  );
}

export function PhonesPage() {
  const hosts = useQuery(() => api.call('remote.hosts', {}), [], []);
  const devices = useQuery(() => api.call('devices.list', {}), [], []);
  const [pairing, setPairing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [unpair, setUnpair] = useState<{ id: string; name: string } | null>(null);
  const [host, setHost] = useState('');
  const { busy, error, run } = useAction();
  const list = hosts.data?.hosts ?? [];
  // while a code is up, the phone may pair any moment
  useEffect(() => {
    if (!pairing) return;
    const t = setInterval(() => devices.reload(), 3000);
    return () => clearInterval(t);
  }, [pairing, devices.reload]);
  return (
    <>
      <PageHead title="Phones and remote access" hint="Check on your projects and answer your agents from your phone, wherever you are." action={<button className="btn primary lg" onClick={() => setPairing(true)}><Plus size={16} aria-hidden />Pair a phone</button>} />

      <Section title="Your phones">
        <div className="list">
          {devices.data?.map((x) => (
            <ListRow key={x.id} mark={<span className="mark" style={{ background: 'var(--hover)', color: 'var(--text)' }}><Smartphone size={18} /></span>} title={x.name} sub={`Paired ${new Date(x.pairedAt).toLocaleDateString()} · ${ago(x.lastSeen)}${x.lastAddress ? `, from ${x.lastAddress}` : ''}`}>
              <button className="btn danger" onClick={() => setUnpair({ id: x.id, name: x.name })}>Unpair</button>
            </ListRow>
          ))}
          {devices.data?.length === 0 && <div className="list-empty">No phones yet. Pair one to answer your agents on the go.</div>}
        </div>
        {devices.error && <div className="error">{devices.error}</div>}
      </Section>

      <Section title="Addresses outside this computer" hint="Set up with Tailscale or another private network you run. Only paired phones get in there, and only to Home and what waits on you: the full app stays on this computer." action={<button className="btn" onClick={() => setAdding(true)}>Add an address</button>}>
        <div className="list">
          {list.map((h) => (
            <ListRow key={h} title={<span className="mono" style={{ fontWeight: 500 }}>{h}</span>} sub="Phones only">
              <Status tone="good">On</Status>
              <RowMenu label={`More for ${h}`} items={[{ label: 'Remove', danger: true, run: () => void run(() => api.call('remote.removeHost', { host: h })).then(() => hosts.reload()) }]} />
            </ListRow>
          ))}
          {!list.length && <div className="list-empty">None: Drydock answers on this computer only.</div>}
        </div>
      </Section>
      {(error || hosts.error) && <div className="error">{error ?? hosts.error}</div>}

      {pairing && <PairDialog hosts={list} close={() => (setPairing(false), devices.reload())} />}
      {adding && (
        <Dialog title="Add an address" onClose={() => setAdding(false)} footer={<><button className="btn" onClick={() => setAdding(false)}>Cancel</button><button className="btn primary lg" disabled={busy || !host.trim()} onClick={() => void run(() => api.call('remote.addHost', { host: host.trim() })).then((ok) => ok && (setAdding(false), setHost(''), hosts.reload()))}>Add</button></>}>
          <Field label="The address your tunnel gives" hint="With Tailscale: run “tailscale serve --bg 7800” on this computer, then copy the name from “tailscale serve status”. It must use HTTPS.">
            <input className="input mono" placeholder="mac.your-tailnet.ts.net" value={host} onChange={(e) => setHost(e.target.value)} />
          </Field>
          {error && <div className="error">{error}</div>}
        </Dialog>
      )}
      {unpair && (
        <Dialog title={`Unpair ${unpair.name}?`} onClose={() => setUnpair(null)} footer={<><button className="btn" onClick={() => setUnpair(null)}>Keep it</button><button className="btn lg danger" disabled={busy} onClick={() => void run(() => api.call('devices.revoke', { id: unpair.id })).then((ok) => ok && (setUnpair(null), devices.reload()))}>Unpair</button></>}>
          <p style={{ margin: 0 }}>It is signed out at once. Pair it again any time.</p>
          {error && <div className="error">{error}</div>}
        </Dialog>
      )}
    </>
  );
}
