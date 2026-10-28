// Making new things, shared by the sidebar, the palette and the home page.
import { api } from './api';
import { go } from './router';

export async function newNote(title = 'Untitled'): Promise<void> {
  const n = await api.call('entities.save', { collection: 'notes', props: { title }, body: '' });
  go('notes', n.id);
}

export async function newBoard(title = 'Ideas'): Promise<void> {
  const b = await api.call('entities.save', {
    collection: 'boards',
    props: { title, columns: [{ id: 'c1', title: 'Ideas', cards: [] }, { id: 'c2', title: 'Shaping', cards: [] }, { id: 'c3', title: 'Doing', cards: [] }] },
  });
  go('boards', b.id);
}

export const titleOf = (e: { id: string; props: Record<string, unknown> }) => (typeof e.props.title === 'string' && e.props.title.trim() ? e.props.title : e.id);
