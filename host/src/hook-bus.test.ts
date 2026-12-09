import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import type { FilterResult, HookEvent, HookPoint } from '@drydock/sdk';
import { Dispatcher } from './dispatcher.js';
import { HookBus, STREAM_QUEUE, type Invoker } from './hook-bus.js';
import { Index } from './index-db.js';

type FilterFn = (payload: any) => Promise<FilterResult> | FilterResult;

/** An invoker whose handlers are plain functions, keyed "<package> <point>". */
function fake() {
  const filters = new Map<string, FilterFn>();
  const events = new Map<string, (e: HookEvent) => void>();
  const streams = new Map<string, (p: unknown) => Promise<void>>();
  const invoker: Invoker = {
    filter: async (pkg, point, payload) => filters.get(`${pkg} ${point}`)!(payload),
    event: async (pkg, e) => events.get(`${pkg} ${e.point}`)!(e),
    stream: (pkg, point, p) => streams.get(`${pkg} ${point}`)!(p),
  };
  return { invoker, filters, events, streams };
}

const input = (props: object) => ({ input: { collection: 'tasks', id: 't1', props, body: null }, previous: null, caller: { kind: 'local' as const } });

describe('filters', () => {
  it('run in priority order, package id breaking ties, each seeing the last one’s output', async () => {
    const f = fake();
    const bus = new HookBus(f.invoker);
    const order: string[] = [];
    const tag = (name: string): FilterFn => (p) => {
      order.push(name);
      return { value: { ...p, input: { ...p.input, props: { ...p.input.props, trail: [...(p.input.props.trail ?? []), name] } } } };
    };
    for (const [pkg, prio] of [['b', 10], ['a', 10], ['c', 5]] as const) {
      bus.register(pkg, [{ point: 'entity.save.before', priority: prio }]);
      f.filters.set(`${pkg} entity.save.before`, tag(pkg));
    }
    const out = await bus.filter('entity.save.before', input({}));
    assert.deepEqual(order, ['c', 'a', 'b']);
    assert.ok('value' in out);
    assert.deepEqual(out.value.input.props, { trail: ['c', 'a', 'b'] });
  });

  it('the first veto wins and names its package', async () => {
    const f = fake();
    const bus = new HookBus(f.invoker);
    bus.register('guard', [{ point: 'entity.save.before', priority: 1 }]);
    bus.register('later', [{ point: 'entity.save.before', priority: 2 }]);
    f.filters.set('guard entity.save.before', () => ({ veto: { code: 'no-title', message: 'a task needs a title' } }));
    f.filters.set('later entity.save.before', () => assert.fail('must not run after a veto'));
    assert.deepEqual(await bus.filter('entity.save.before', input({})), { veto: { code: 'no-title', message: 'a task needs a title', package: 'guard' } });
    assert.equal(bus.registered().find((r) => r.package === 'guard')!.vetoes, 1);
  });

  it('a handler that times out, throws or returns junk is skipped, and the rest still run', async () => {
    const f = fake();
    const logs: string[] = [];
    const bus = new HookBus(f.invoker, (m) => logs.push(m));
    bus.register('slow', [{ point: 'entity.save.before', priority: 1, timeout_ms: 30 }]);
    bus.register('broken', [{ point: 'entity.save.before', priority: 2 }]);
    bus.register('junk', [{ point: 'entity.save.before', priority: 3 }]);
    bus.register('good', [{ point: 'entity.save.before', priority: 4 }]);
    f.filters.set('slow entity.save.before', () => new Promise((r) => setTimeout(() => r(undefined), 500)));
    f.filters.set('broken entity.save.before', () => {
      throw new Error('boom');
    });
    f.filters.set('junk entity.save.before', () => ({ value: { not: 'a payload' } }));
    f.filters.set('good entity.save.before', (p) => ({ value: { ...p, input: { ...p.input, props: { ok: true } } } }));
    const out = await bus.filter('entity.save.before', input({}));
    assert.ok('value' in out && (out.value.input.props as { ok?: boolean }).ok);
    // the caller is told whose part is missing, so it can say "could not check" rather than read silence as nothing
    assert.deepEqual('value' in out && out.skipped, ['slow', 'broken', 'junk']);
    const stats = Object.fromEntries(bus.registered().map((r) => [r.package, r]));
    assert.equal(stats.slow.timeouts, 1);
    assert.equal(stats.broken.errors, 1);
    assert.equal(stats.junk.errors, 1);
    assert.equal(logs.length, 3);
    assert.ok(stats.good.p50Ms !== null);
  });

  it('only catalog points can be hooked, and timeouts cap at 2 s', () => {
    const bus = new HookBus(fake().invoker);
    assert.throws(() => bus.register('x', [{ point: 'entity.saved' }]), /not a hook point/);
    bus.register('x', [{ point: 'entity.save.before', timeout_ms: 99_999 }]);
    assert.equal(bus.handlers('entity.save.before')[0].timeoutMs, 2000);
  });
});

describe('streams', () => {
  it('drop a subscriber that falls behind', async () => {
    const f = fake();
    const bus = new HookBus(f.invoker);
    bus.register('fast', [{ point: 'agent.run.stream' }]);
    bus.register('stuck', [{ point: 'agent.run.stream' }]);
    let got = 0;
    f.streams.set('fast agent.run.stream', async () => void got++);
    f.streams.set('stuck agent.run.stream', () => new Promise(() => {}));
    const item = { session: 's', kind: 'text' as const, data: 'x' };
    for (let i = 0; i <= STREAM_QUEUE; i++) {
      bus.publish('agent.run.stream', item);
      await new Promise((r) => setImmediate(r)); // the fast one drains between items; the stuck one never does
    }
    assert.deepEqual(bus.subscribers('agent.run.stream'), ['fast']);
    assert.equal(got, STREAM_QUEUE + 1);
  });
});

describe('event delivery', () => {
  const setup = () => {
    const f = fake();
    const index = new Index(':memory:');
    const bus = new HookBus(f.invoker);
    return { f, index, bus, dispatcher: new Dispatcher(index.db, bus, f.invoker) };
  };

  it('delivers each event once to each hooked package, with its id', async () => {
    const { f, index, bus, dispatcher } = setup();
    bus.register('a', [{ point: 'entity.save.after' }]);
    bus.register('b', [{ point: 'entity.save.after' }, { point: 'entity.delete.after' }]);
    const got: string[] = [];
    for (const k of ['a entity.save.after', 'b entity.save.after', 'b entity.delete.after']) f.events.set(k, (e) => void got.push(`${k} #${e.id}`));
    const id = index.appendEvent('entity.save.after', { x: 1 });
    await dispatcher.runOnce(0);
    await dispatcher.runOnce(1);
    assert.deepEqual(got.sort(), [`a entity.save.after #${id}`, `b entity.save.after #${id}`]);
    assert.equal(dispatcher.pending(), 0);
  });

  it('retries with backoff, then parks in the dead-letter list after 5 failures; a retry revives it', async () => {
    const { f, index, bus, dispatcher } = setup();
    bus.register('flaky', [{ point: 'entity.save.after' }]);
    let calls = 0;
    f.events.set('flaky entity.save.after', (e) => {
      calls++;
      assert.equal(e.attempt, calls);
      throw new Error(`fail ${calls}`);
    });
    index.appendEvent('entity.save.after', {});
    let now = 0;
    await dispatcher.runOnce(now);
    await dispatcher.runOnce(now + 1000);
    assert.equal(calls, 1, 'not retried before its backoff');
    for (let i = 0; i < 10; i++) await dispatcher.runOnce((now += 400_000));
    assert.equal(calls, 5);
    const [dead] = dispatcher.deadLetters();
    assert.equal(dead.lastError, 'fail 5');
    assert.equal(dead.package, 'flaky');

    f.events.set('flaky entity.save.after', () => {});
    assert.ok(dispatcher.retry(dead.id, now));
    await dispatcher.runOnce(now);
    assert.equal(dispatcher.deadLetters().length, 0);
  });

  it('runs never overlap', async () => {
    const { f, index, bus, dispatcher } = setup();
    bus.register('slow', [{ point: 'entity.save.after' }]);
    let calls = 0;
    f.events.set('slow entity.save.after', () => new Promise<void>((r) => setTimeout(() => (calls++, r()), 50)) as unknown as void);
    index.appendEvent('entity.save.after', {});
    await Promise.all([dispatcher.runOnce(0), dispatcher.runOnce(0), dispatcher.runOnce(0)]);
    assert.equal(calls, 1);
  });

  it('an event nobody hooks is simply processed', async () => {
    const { index, dispatcher } = setup();
    index.appendEvent('package.install.after' as HookPoint, {});
    await dispatcher.runOnce(0);
    assert.equal(dispatcher.pending(), 0);
  });
});
