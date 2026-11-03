// Making new things, shared by the sidebar, the palette and the home page.
import { api } from './api';
import { go } from './router';

export async function newNote(title = 'Untitled'): Promise<void> {
  const n = await api.call('entities.save', { collection: 'notes', props: { title }, body: '' });
  go('notes', n.id);
}

export const titleOf = (e: { id: string; props: Record<string, unknown> }) => (typeof e.props.title === 'string' && e.props.title.trim() ? e.props.title : e.id);
