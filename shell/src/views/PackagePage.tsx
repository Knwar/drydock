// A page a package placed in shell.pages, at #/p/<package>/<id>/<params…>.
import { View } from '../components/Catalog';
import { inSlot, useUi } from '../lib/ui';
import { text } from '../lib/template';
import { ScopeChat } from './HomeView';

export function PackagePage({ pkg, id, params }: { pkg: string; id: string; params: string[] }) {
  const ui = useUi();
  if (!ui.data) return <div className="page muted">Loading…</div>;
  const page = inSlot(ui.data, 'shell.pages').find((i) => i.package === pkg && i.id === id);
  if (!page) return <div className="page"><div className="error">There is no page “{id}” from {pkg}. It may be turned off.</div></div>;
  // a page with a conversation beside it (an idea's board) fills the window
  if (page.chat) {
    const scope = text(page.chat, { params });
    return (
      <div className="hm pkg-chat">
        <div className="pkg-chat-main">
          <View key={`${pkg}/${id}/${params.join('/')}`} pkg={pkg} view={page.view!} params={params} fill />
        </div>
        {scope && <ScopeChat key={scope} scope={scope} />}
      </div>
    );
  }
  return (
    <div className={`page pkg${page.view?.kind === 'iframe' ? ' wide' : ''}`}>
      <View key={`${pkg}/${id}/${params.join('/')}`} pkg={pkg} view={page.view!} params={params} />
    </div>
  );
}
