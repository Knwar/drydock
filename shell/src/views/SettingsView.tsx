// Settings: the core's sections (packages, the hook inspector) and every
// section packages placed in shell.settings.
import { View } from '../components/Catalog';
import { href } from '../lib/router';
import { inSlot, useUi } from '../lib/ui';
import { InspectorView } from './InspectorView';
import { PackagesView } from './PackagesView';

export function SettingsView({ section }: { section?: string }) {
  const ui = useUi();
  const extra = inSlot(ui.data, 'shell.settings');
  const tabs: [string, string][] = [['packages', 'Packages'], ...extra.map((e): [string, string] => [`${e.package}.${e.id}`, e.label ?? e.id]), ['inspector', 'Hook inspector']];
  const on = section ?? 'packages';
  const placed = extra.find((e) => `${e.package}.${e.id}` === on);
  return (
    <div>
      <div className="page" style={{ paddingBottom: 0 }}>
        <h1>Settings</h1>
        <div className="tabs" role="tablist">
          {tabs.map(([id, label]) => <a key={id} role="tab" aria-selected={id === on} className={id === on ? 'on' : undefined} href={href('settings', id)}>{label}</a>)}
        </div>
      </div>
      {on === 'packages' && <PackagesView />}
      {on === 'inspector' && <InspectorView />}
      {placed && <div className="page"><View pkg={placed.package} view={placed.view!} /></div>}
    </div>
  );
}
