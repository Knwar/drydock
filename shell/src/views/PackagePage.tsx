// A page a package placed in shell.pages, at #/p/<package>/<id>/<params…>.
import { MessageSquare, PanelRightClose } from 'lucide-react';
import { useState } from 'react';
import { View } from '../components/Catalog';
import { inSlot, useUi } from '../lib/ui';
import { text } from '../lib/template';
import { ScopeChat } from './HomeView';

export function PackagePage({ pkg, id, params }: { pkg: string; id: string; params: string[] }) {
  const ui = useUi();
  const [wide, setWide] = useChatShown();
  // on a narrow screen the conversation opens over the page, so it starts hidden there
  const [narrowChat, setNarrowChat] = useState(false);
  const narrow = typeof matchMedia === 'function' && matchMedia('(max-width: 820px)').matches;
  const chat = narrow ? narrowChat : wide;
  const setChat = narrow ? setNarrowChat : setWide;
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
        {scope && (chat ? (
          <div className="chat-wrap">
            <button className="chat-hide" title="Hide the conversation" aria-label="Hide the conversation" onClick={() => setChat(false)}><PanelRightClose size={16} aria-hidden /></button>
            <ScopeChat key={scope} scope={scope} />
          </div>
        ) : (
          <button className="chat-rail" title="Show the conversation" aria-label="Show the conversation" onClick={() => setChat(true)}><MessageSquare size={16} aria-hidden /><span>Chat</span></button>
        ))}
      </div>
    );
  }
  return (
    <div className={`page pkg${page.view?.kind === 'iframe' ? ' wide' : ''}`}>
      <View key={`${pkg}/${id}/${params.join('/')}`} pkg={pkg} view={page.view!} params={params} />
    </div>
  );
}

/** Whether the conversation beside a page shows: remembered in this browser. */
function useChatShown(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(() => {
    try {
      return localStorage.getItem('drydock.pageChat') !== 'hidden';
    } catch {
      return true;
    }
  });
  const set = (v: boolean) => {
    setOn(v);
    try {
      localStorage.setItem('drydock.pageChat', v ? 'shown' : 'hidden');
    } catch {}
  };
  return [on, set];
}
