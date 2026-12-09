// Settings › Safety: the safety box agents run in (the operating system's
// sandbox): whether it holds here, trying it again, and what happens to an
// agent that cannot be put in one.
import type { SandboxStatus } from '@drydock/sdk';
import { ShieldAlert, ShieldCheck } from 'lucide-react';
import { PageHead, Section, SettingRow, Status, useAction } from '../../components/Controls';
import { api, useQuery } from '../../lib/api';
import { href } from '../../lib/router';

const MODES: { value: SandboxStatus['mode']; label: string; hint: string }[] = [
  { value: 'required', label: 'Don’t run it', hint: 'The safe choice: an agent that can’t be boxed waits.' },
  { value: 'preferred', label: 'Run it, and say so', hint: 'It runs with your access, marked as not in its box.' },
  { value: 'off', label: 'Never use the box', hint: 'Agents always run with your access. Not recommended.' },
];

export function SafetyPage() {
  const status = useQuery(() => api.call('sandbox.status'), []);
  const providers = useQuery(() => api.call('providers.list'), []);
  const { busy, error, run } = useAction();
  const s = status.data;
  const failed = s?.test?.checks.filter((c) => !c.ok) ?? [];
  const holds = !!s?.kind && s.test?.ok === true;
  // signed in as the user is not signed in for agents: in the box, they need their own
  const blocked = s?.mode === 'required' ? (providers.data?.clis ?? []).filter((c) => (c.id === 'claude' || c.id === 'codex') && c.signedIn === true && c.forAgents?.signedIn !== true) : [];
  return (
    <>
      <PageHead title="Safety" hint="What agents can reach on this computer. The defaults are the safe choice: change them only when you need to." />
      {status.error && <div className="error">{status.error}</div>}
      {s && (
        <>
          <div className="list">
            <div className="list-row">
              <span className={`status ${holds ? 'good' : s.kind ? 'warn' : 'bad'}`} style={{ width: 40, height: 40, padding: 0, justifyContent: 'center' }} aria-hidden>{holds ? <ShieldCheck size={20} /> : <ShieldAlert size={20} />}</span>
              <div className="list-text">
                <div className="list-title">{holds ? 'Agents work inside a safety box' : s.kind ? (s.test ? 'The safety box did not hold' : 'The safety box hasn’t been tried yet') : 'No safety box on this computer'}</div>
                <div className="list-sub">
                  {s.kind
                    ? <>They write only in their project, read nothing else of yours (your home folder, other projects, your keys and sign-ins){s.network ? ', and reach only the internet addresses their project allows.' : '. On this system they can still reach any internet address.'}{s.test ? ` Tried at ${new Date(s.test.at).toLocaleTimeString()}.` : ''}</>
                    : s.reason}
                </div>
                {failed.length > 0 && <div className="list-sub error">Did not hold: {failed.map((c) => c.name).join(', ')}</div>}
              </div>
              {s.kind && <div className="list-actions"><button className="btn" disabled={busy} onClick={() => run(() => api.call('sandbox.test')).then(status.reload)}>{busy ? 'Trying…' : 'Test again'}</button></div>}
            </div>
          </div>
          {blocked.length > 0 && (
            <div className="error">
              Agents on {blocked.map((c) => c.name).join(' and ')} can’t run yet: inside the box they need a sign-in of their own. Add it in <a href={href('settings', 'ai')}>AI accounts</a> (Sign in for agents), or let them run outside the box below.
            </div>
          )}
          <Section title="If an agent can’t be put in its box">
            <div className="list" role="radiogroup" aria-label="If an agent can’t be put in its box">
              {MODES.map((m) => (
                <SettingRow key={m.value} title={m.label} hint={m.hint}>
                  {m.value === 'required' && <Status tone="good">Recommended</Status>}
                  <input type="radio" name="sandbox-mode" aria-label={m.label} checked={s.mode === m.value} disabled={s.fixed || busy} onChange={() => void run(() => api.call('sandbox.setMode', { mode: m.value })).then(status.reload)} style={{ width: 18, height: 18, accentColor: 'var(--switch-on)' }} />
                </SettingRow>
              ))}
            </div>
            {s.fixed && <span className="muted" style={{ fontSize: 13 }}>Set when Drydock was started (DRYDOCK_SANDBOX), so it can’t be changed here.</span>}
          </Section>
          {error && <div className="error">{error}</div>}
        </>
      )}
    </>
  );
}
