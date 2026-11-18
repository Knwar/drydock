// The deploy dialog (docs/deploy-plan.md 6.2), shared by Deploy's pages:
// What (a commit, or another environment's live release) → Review (the plan,
// what changed, variables, the name typed for a protected environment) →
// Deploy (the steps as they go, the log, Cancel until Release).
(() => {
  const { h, tool, call, toast, dur } = Deploy;
  const STEP_ORDER = ['preparing', 'building', 'pushing', 'releasing', 'verifying'];
  const LABEL = { preparing: 'Check out', building: 'Build', pushing: 'Push', releasing: 'Release', verifying: 'Health check' };

  function steps(dep) {
    const by = new Map((dep.steps || []).map((s) => [s.name, s]));
    const done = ['live', 'failed', 'cancelled', 'interrupted'].includes(dep.status);
    const list = STEP_ORDER.filter((n) => by.has(n) || (!done && n !== 'pushing'));
    return h('ol', { class: 'steps', 'aria-label': 'Steps' },
      list.map((n) => {
        const s = by.get(n);
        const cls = !s ? '' : s.result === 'ok' ? 'ok' : s.result === 'running' ? 'now' : 'bad';
        const t = s?.end ? dur(Date.parse(s.end) - Date.parse(s.start)) : s ? '…' : '';
        return h('li', { class: cls, ...(cls === 'now' ? { 'aria-current': 'step' } : {}) }, h('span', { class: 's' }, cls === 'ok' ? '✓' : cls === 'bad' ? '✕' : cls === 'now' ? '●' : '○'), h('span', { class: 'grow' }, LABEL[n]), h('span', { class: 'mono small muted' }, t));
      }),
      h('li', { class: dep.status === 'live' ? 'ok' : '' }, h('span', { class: 's' }, dep.status === 'live' ? '✓' : '○'), h('span', { class: 'grow' }, 'Live'), h('span')));
  }

  const logBox = (text) => {
    const box = h('div', { class: 'log', style: { maxHeight: '300px' } }, text || 'Nothing yet.');
    requestAnimationFrame(() => (box.scrollTop = box.scrollHeight));
    return box;
  };

  /** Follow a deployment by its call id until it ends. */
  function follow(body, foot, callId, env, done, title) {
    let dep = null;
    let stop = false;
    const paint = () => {
      if (!dep) return;
      const over = ['live', 'failed', 'cancelled', 'interrupted'].includes(dep.status);
      if (title) title.textContent = !over ? `Deploying to ${env.name}` : dep.status === 'live' ? `Deployed to ${env.name}` : dep.status === 'cancelled' ? `Deploy to ${env.name} cancelled` : `Deploy to ${env.name} failed`;
      body.replaceChildren(
        h('div', { class: 'row' }, Deploy.status(dep.status === 'live' ? 'live' : over ? (dep.status === 'failed' ? 'failed' : 'stopped') : 'deploying'), h('span', { class: 'mono small' }, (dep.commit || '').slice(0, 7)), h('span', { class: 'small muted' }, dep.message || ''), h('span', { class: 'small muted' }, dep.startedBy)),
        h('div', { class: 'grid2', style: { gridTemplateColumns: 'minmax(180px, 240px) minmax(0, 1fr)' } }, steps(dep), logBox(dep.log)),
        dep.status === 'failed' ? h('div', { class: 'error' }, dep.error) : null,
        dep.status === 'live' ? h('div', { class: 'note', style: { color: 'var(--g-fg)', background: 'var(--g-bg)' } }, `Live at ${dep.url}`) : null);
      foot.replaceChildren(
        h('span', { class: 'small muted grow' }, over ? '' : dep.releasing ? 'Released: Cancel no longer applies; Roll back puts the previous release back.' : 'You can cancel until the release goes out.'),
        !over && !dep.releasing ? h('button', { class: 'btn', onclick: (e) => Deploy.act(e.target, () => tool('deploy.cancel', { deployment: dep.id })) }, 'Cancel') : null,
        over && dep.status !== 'live' && env.liveRelease ? h('button', { class: 'btn', onclick: () => { stop = true; done('rollback'); } }, 'Roll back') : null,
        h('button', { class: 'btn primary', onclick: () => { stop = true; done(over ? 'close' : 'background'); } }, over ? 'Close' : 'Close, keep watching'));
    };
    (async () => {
      while (!stop) {
        try {
          const list = await tool('deploy.deployments', { workspace: env.workspace, env: env.key, limit: 10 });
          const mine = list.find((x) => x.call === callId);
          if (mine) {
            dep = await tool('deploy.deployment', { id: mine.id });
            paint();
            if (['live', 'failed', 'cancelled', 'interrupted'].includes(dep.status)) return;
          }
        } catch {}
        await new Promise((r) => setTimeout(r, 1000));
      }
    })();
  }

  /** Open the dialog for an environment: { workspace, key, name, protected, liveRelease }. `from`: promote that environment's release. */
  async function open(env, opts = {}) {
    const dlg = h('dialog', { 'aria-labelledby': 'dlg-h' });
    const title = h('h2', { id: 'dlg-h', class: 'grow' }, `Deploy to ${env.name}`);
    const body = h('div', { class: 'db' }, h('span', { class: 'muted' }, 'Loading…'));
    const foot = h('div', { class: 'df' });
    dlg.append(h('div', { class: 'dh' }, title, env.protected ? h('span', { class: 'pill r' }, 'Protected') : null, h('button', { class: 'btn small', 'aria-label': 'Close', onclick: () => dlg.close() }, '✕')), body, foot);
    document.body.append(dlg);
    dlg.addEventListener('close', () => { dlg.remove(); opts.onClose?.(); });
    dlg.showModal();

    let pick = { commit: null, from: opts.from || null };
    const what = async () => {
      title.textContent = `Deploy to ${env.name}`;
      const { target, commits } = await tool('deploy.commits', { workspace: env.workspace });
      const others = (await tool('deploy.environments', { workspace: env.workspace })).filter((e) => e.key !== env.key && e.key !== 'local' && e.liveRelease);
      const choice = h('div', { class: 'stack', style: { gap: '6px' } });
      const radio = (value, label, note) => h('label', { class: 'row card', style: { padding: '8px 10px', cursor: 'pointer' } },
        h('input', { type: 'radio', name: 'what', value, checked: (pick.from ? `from:${pick.from}` : pick.commit ?? '') === value, onchange: () => { pick = value.startsWith('from:') ? { commit: null, from: value.slice(5) } : { commit: value || null, from: null }; } }),
        h('span', { class: 'grow' }, label), note ? h('span', { class: 'small muted' }, note) : null);
      choice.append(radio('', `The latest on ${target}`, commits[0] ? `${commits[0].sha.slice(0, 7)} ${commits[0].message}` : ''));
      for (const o of others) choice.append(radio(`from:${o.key}`, `What is live on ${o.name}`, `${(o.liveCommit || '').slice(0, 7)} ${o.liveMessage || ''} · no rebuild`));
      const sel = h('select', { class: 'input', onchange: (e) => { pick = { commit: e.target.value || null, from: null }; } }, h('option', { value: '' }, 'Or pick a recent commit…'), commits.map((c) => h('option', { value: c.sha }, `${c.sha.slice(0, 7)} ${c.message} · ${c.author}`)));
      body.replaceChildren(h('h3', {}, 'What'), choice, sel);
      foot.replaceChildren(h('span', { class: 'grow' }), h('button', { class: 'btn', onclick: () => dlg.close() }, 'Cancel'), h('button', { class: 'btn primary', onclick: () => review().catch((e) => body.prepend(h('div', { class: 'error' }, e.message))) }, 'Review'));
    };

    const review = async () => {
      body.replaceChildren(h('span', { class: 'muted' }, 'Asking the provider what it would do…'));
      const plan = await tool('deploy.plan', { workspace: env.workspace, env: env.key, ...(pick.commit ? { commit: pick.commit } : {}), ...(pick.from ? { from: pick.from } : {}) });
      const typed = h('input', { class: 'input', style: { width: '200px' }, 'aria-label': `Type ${env.name}`, oninput: () => sync() });
      const go = h('button', { class: 'btn primary', onclick: () => start(plan, typed.value) }, `Deploy to ${env.name}`);
      const vars = h('div', { class: 'stack', style: { gap: '6px' } });
      const missing = new Set(plan.blocked);
      const sync = () => {
        const why = missing.size ? `Set ${[...missing].join(', ')} or mark ${missing.size > 1 ? 'them' : 'it'} optional to deploy.` : env.protected && typed.value.trim().toLowerCase() !== env.name.toLowerCase() ? `Type ${env.name} to deploy.` : '';
        go.disabled = Boolean(why);
        note.textContent = why;
      };
      const note = h('span', { class: 'small grow', style: { color: 'var(--a-fg)' } });
      for (const v of plan.variables) {
        const input = h('input', { class: 'input mono', type: 'password', autocomplete: 'off', placeholder: 'Paste the value', 'aria-label': `Value of ${v.name}`, style: { maxWidth: '260px' } });
        const row = h('div', { class: 'row' }, h('span', { class: 'mono', style: { minWidth: '200px' } }, v.name),
          v.state === 'set' ? h('span', { class: 'pill g' }, 'set') : v.state === 'optional' ? h('span', { class: 'pill' }, 'optional') : [h('span', { class: 'pill a' }, 'not set'), input,
            h('button', { class: 'btn small', onclick: (e) => Deploy.act(e.target, async () => { if (!input.value) return; await call('secrets.put', { name: `deploy:${env.workspace}:${env.key}:${v.name}`, value: input.value }); missing.delete(v.name); row.replaceChildren(h('span', { class: 'mono', style: { minWidth: '200px' } }, v.name), h('span', { class: 'pill g' }, 'set')); sync(); }) }, 'Save'),
            h('button', { class: 'btn small', onclick: (e) => Deploy.act(e.target, async () => { const optional = [...new Set([...(env.optional || []), v.name])]; await tool('deploy.update_environment', { workspace: env.workspace, env: env.key, optional }); env.optional = optional; missing.delete(v.name); row.replaceChildren(h('span', { class: 'mono', style: { minWidth: '200px' } }, v.name), h('span', { class: 'pill' }, 'optional')); sync(); }) }, 'Mark optional')]);
        vars.append(row);
      }
      body.replaceChildren(
        h('div', {}, h('h3', {}, 'What'), h('div', { class: 'row' }, h('span', { class: 'mono small' }, plan.commit.slice(0, 7)), h('span', {}, plan.message), plan.promote ? h('span', { class: 'pill g' }, `Promote: ${plan.promote.from}'s live release, no rebuild`) : null),
          plan.uncommitted ? h('div', { class: 'small muted' }, `${plan.uncommitted} uncommitted file${plan.uncommitted > 1 ? 's are' : ' is'} not included: a deploy is of a commit.`) : null,
          plan.live ? h('div', { class: 'small muted' }, plan.since.length ? `Changes since what is live (${plan.live.commit.slice(0, 7)}):` : 'The same commit as what is live.') : h('div', { class: 'small muted' }, 'Nothing is live there yet.'),
          plan.since.length ? h('ul', { class: 'small', style: { margin: '4px 0 0', paddingLeft: '18px' } }, plan.since.map((l) => h('li', {}, h('span', { class: 'mono muted' }, l.slice(0, 7)), ' ', l.slice(8)))) : null),
        h('div', {}, h('h3', {}, `What will happen · ${env.provider}`), h('ul', { class: 'small', style: { margin: 0, paddingLeft: '18px' } }, (plan.plan.steps || []).map((s) => h('li', {}, s)), (plan.plan.create || []).map((c) => h('li', {}, `Creates ${c}`)), plan.plan.cost ? h('li', {}, `Cost: ${plan.plan.cost}`) : null)),
        h('div', {}, h('h3', {}, `Variables on ${env.name}`), plan.variables.length ? vars : h('span', { class: 'muted small' }, 'None.'), h('div', { class: 'src', style: { marginTop: '6px' } }, 'Values are saved encrypted here. Agents never see them; logs show them as ••••.')),
        env.protected ? h('div', {}, h('h3', {}, 'Confirm'), h('label', { class: 'row small' }, `${env.name} is protected. Type `, h('b', { class: 'mono' }, env.name.toLowerCase()), ' to deploy:', typed)) : null);
      foot.replaceChildren(note, h('button', { class: 'btn', onclick: () => what() }, 'Back'), go);
      sync();
    };

    const start = (plan, typed) => {
      const callId = `deploy-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
      title.textContent = `Deploying to ${env.name}`;
      body.replaceChildren(h('span', { class: 'muted' }, 'Starting…'));
      foot.replaceChildren();
      (env.protected ? Deploy.guarded : Deploy.tool)('deploy.run', { workspace: env.workspace, env: env.key, ...(plan.promote ? { from: plan.promote.from } : { commit: plan.commit }), ...(env.protected ? { confirm: typed } : {}), ...(opts.proposal ? { proposal: true } : {}) }, callId).catch((e) => {
        if (!/cancelled|health check|told to fail|took longer/.test(e.message)) toast(e.message, true);
      });
      follow(body, foot, callId, env, (then) => {
        if (then === 'rollback') {
          dlg.close();
          Deploy.rollback(env);
        } else {
          if (then === 'background') toast(`Still deploying to ${env.name}: follow it in Deployments`);
          dlg.close();
        }
      }, title);
    };

    await what().catch((e) => body.replaceChildren(h('div', { class: 'error' }, e.message)));
  }

  /** Put an earlier release back (a menu of the environment's releases, newest first). */
  async function rollback(env) {
    const info = await tool('deploy.environment', { workspace: env.workspace, env: env.key });
    const earlier = info.releases.filter((r) => r.id !== info.environment.liveRelease);
    if (!earlier.length) return toast(`${env.name} has no earlier release`, true);
    const dlg = h('dialog', { 'aria-labelledby': 'rb-h' });
    const typed = h('input', { class: 'input', style: { width: '200px' }, 'aria-label': `Type ${env.name}` });
    let pickId = earlier[0].id;
    dlg.append(
      h('div', { class: 'dh' }, h('h2', { id: 'rb-h', class: 'grow' }, `Roll back ${env.name}`)),
      h('div', { class: 'db' }, earlier.map((r, i) => h('label', { class: 'row card', style: { padding: '8px 10px' } }, h('input', { type: 'radio', name: 'rel', checked: i === 0, onchange: () => (pickId = r.id) }), h('span', { class: 'mono small' }, r.commit.slice(0, 7)), h('span', { class: 'grow' }, r.message || ''), h('span', { class: 'small muted' }, `built ${Deploy.ago(r.builtAt)}`))),
        env.protected ? h('label', { class: 'row small' }, `Type ${env.name.toLowerCase()} to roll back:`, typed) : null),
      h('div', { class: 'df' }, h('span', { class: 'grow small muted' }, 'It is put back without a rebuild, then checked like a deploy.'), h('button', { class: 'btn', onclick: () => dlg.close() }, 'Cancel'),
        h('button', { class: 'btn primary', onclick: (e) => Deploy.act(e.target, async () => { e.target.textContent = 'Rolling back…'; const r = await (env.protected ? Deploy.guarded : tool)('deploy.rollback', { workspace: env.workspace, env: env.key, release: pickId, ...(env.protected ? { confirm: typed.value } : {}) }); toast(`${env.name}: ${r.status}`); dlg.close(); }) }, 'Roll back')));
    document.body.append(dlg);
    dlg.addEventListener('close', () => dlg.remove());
    dlg.showModal();
  }

  /** Ask for a typed name before something that can't be undone; resolves with what was typed, or null. */
  function typedConfirm(title, text, name, button) {
    return new Promise((resolve) => {
      const dlg = h('dialog', { 'aria-labelledby': 'tc-h' });
      const input = h('input', { class: 'input', style: { width: '220px' }, 'aria-label': `Type ${name}` });
      dlg.append(h('div', { class: 'dh' }, h('h2', { id: 'tc-h', class: 'grow' }, title)), h('div', { class: 'db' }, h('p', { style: { margin: 0 } }, text), h('label', { class: 'row small' }, `Type ${name.toLowerCase()}:`, input)),
        h('div', { class: 'df' }, h('span', { class: 'grow' }), h('button', { class: 'btn', onclick: () => { dlg.close(); resolve(null); } }, 'Cancel'), h('button', { class: 'btn danger', onclick: () => { dlg.close(); resolve(input.value); } }, button)));
      document.body.append(dlg);
      dlg.addEventListener('close', () => dlg.remove());
      dlg.showModal();
    });
  }

  Object.assign(Deploy, { dialog: open, rollback, typedConfirm });
})();
