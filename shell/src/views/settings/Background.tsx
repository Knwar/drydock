// Settings › Background work: whether Drydock moves work on by itself (and a
// way to pause it without stopping Drydock), whether the safety check reads
// permissions first, and how many agent runs each kind of work started lately,
// so the user sees where their plan's usage goes.
import { PageHead, Section, SettingRow, Switch, useAction } from '../../components/Controls';
import { api, useQuery } from '../../lib/api';

const KINDS: { key: string; label: string }[] = [
  { key: 'yours', label: 'You asked' },
  { key: 'work', label: 'Agents working on cards and reviews' },
  { key: 'woken', label: 'Drydock woke an agent' },
  { key: 'safety', label: 'Safety checks' },
  { key: 'specs', label: 'Spec readings' },
  { key: 'learning', label: 'Learning' },
  { key: 'other', label: 'Other' },
];

const dayName = (date: string, i: number) => (i === 0 ? 'Today' : i === 1 ? 'Yesterday' : new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }));

export function BackgroundPage() {
  const state = useQuery(() => api.call('background.get'), []);
  const runs = useQuery(() => api.call('background.runs', { days: 7 }), [], ['sessions']);
  const { busy, error, run } = useAction();
  const s = state.data;
  const set = (patch: { background?: boolean; safetyCheck?: boolean; runs?: { perWorkspace?: number; total?: number; holdAtPercent?: number; budget?: number } }) => void run(() => api.call('background.set', patch)).then(state.reload);
  const pick = (value: number, options: number[], label: string, onPick: (n: number) => void, unit = '') => (
    <select className="input" style={{ width: 120 }} aria-label={label} value={value} disabled={busy} onChange={(e) => onPick(Number(e.target.value))}>
      {[...new Set([...options, value])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n === 0 && unit === 'M' ? 'Off' : `${n}${unit}`}</option>)}
    </select>
  );
  const days = runs.data ?? [];
  const shown = KINDS.filter((k) => days.some((d) => (d.kinds[k.key] ?? 0) > 0));
  return (
    <>
      <PageHead title="Background work" hint="What agents do without you asking, and how much of your plan it uses." />
      {error && <div className="error">{error}</div>}
      {s && (
        <Section title="What runs by itself">
          <SettingRow title="Move work on by itself" hint={s.background ? 'On: when work you asked for stalls, or an agent reports back, Drydock wakes the agent who has it. Leftover work nobody asked for lately is never picked up by itself.' : 'Paused: Drydock starts no agent by itself. What it would have woken an agent for waits, and is handed over when you next write in that project. Your own messages are answered as usual.'}>
            <Switch on={s.background} label="Move work on by itself" disabled={busy} onChange={(on) => set({ background: on })} />
          </SettingRow>
          <SettingRow title="Safety check before you are asked" hint="A small model reads a risky request first, explains it in plain words, and lets the harmless ones through. Off: every such request comes straight to you, with a fixed explanation.">
            <Switch on={s.safetyCheck} label="Safety check before you are asked" disabled={busy} onChange={(on) => set({ safetyCheck: on })} />
          </SettingRow>
        </Section>
      )}
      {s && (
        <Section title="How many agents work at once" hint="Many agents at once use up a plan's 5-hour limit fast. Work beyond these waits its turn and starts by itself: fixes first, then reviews, then new cards. Your own messages never wait.">
          <SettingRow title="In one project" hint="Agents working at the same time in one project.">
            {pick(s.runs.perWorkspace, [1, 2, 3, 4, 5, 6, 8], 'Agents at once in one project', (n) => set({ runs: { perWorkspace: n } }))}
          </SettingRow>
          <SettingRow title="In all" hint="Agents working at the same time across every project.">
            {pick(s.runs.total, [1, 2, 3, 4, 5, 6, 8, 10, 12], 'Agents at once in all', (n) => set({ runs: { total: n } }))}
          </SettingRow>
          <SettingRow title="Hold new cards at" hint="When this much of the 5-hour limit is used, no new card starts. Work already started goes on until 95%.">
            {pick(s.runs.holdAtPercent, [50, 60, 70, 75, 80, 85, 90, 95, 100], 'Hold new cards at', (n) => set({ runs: { holdAtPercent: n } }), '%')}
          </SettingRow>
          <SettingRow
            title="Usage budget, when the plan does not say"
            hint="Claude Code does not report a Max plan's 5-hour limit, so Drydock counts the tokens its agents and your own Claude Code sessions use and holds new cards against this budget. Tokens are weighed by cost: re-read context counts a tenth, written output five times. Off: no hold unless the plan reports its usage."
          >
            {pick(s.runs.budget, [0, 15, 20, 25, 30, 35, 40, 50, 60, 80], 'Usage budget for 5 hours', (n) => set({ runs: { budget: n } }), 'M')}
          </SettingRow>
          {s.usage && (
            <SettingRow title="Used now" hint={s.usage.source === 'plan' ? 'As the plan reports it.' : 'Measured by Drydock from the transcripts, against the budget above.'}>
              <span>
                {Math.round(s.usage.percent)}%{s.usage.used !== undefined ? ` (${(s.usage.used / 1e6).toFixed(1)}M of ${s.runs.budget}M)` : ''}
                {s.usage.resetsAt ? `, resets at ${new Date(s.usage.resetsAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}
              </span>
            </SettingRow>
          )}
        </Section>
      )}
      <Section title="Agent runs, last 7 days" hint="Each run is one agent starting on something. Runs you did not ask for are where usage goes unseen.">
        {runs.error && <div className="error">{runs.error}</div>}
        {days.length > 0 && (
          <div className="bg-runs" role="table" aria-label="Agent runs by day">
            <div className="bg-row bg-headrow" role="row">
              <span role="columnheader">Day</span>
              {shown.map((k) => <span key={k.key} role="columnheader">{k.label}</span>)}
              <span role="columnheader">All</span>
              <span role="columnheader">Minutes</span>
            </div>
            {days.map((d, i) => (
              <div key={d.date} className="bg-row" role="row">
                <span role="cell">{dayName(d.date, i)}</span>
                {shown.map((k) => <span key={k.key} role="cell" className="num">{d.kinds[k.key] ?? 0}</span>)}
                <span role="cell" className="num"><b>{d.total}</b></span>
                <span role="cell" className="num muted">{d.minutes}</span>
              </div>
            ))}
          </div>
        )}
      </Section>
    </>
  );
}
