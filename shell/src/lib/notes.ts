// Notes as a vault: names, folders, new notes, daily notes, following links.
import { RpcFault } from '@drydock/sdk';
import { api } from './api';
import { go } from './router';

export const baseName = (id: string) => id.slice(id.lastIndexOf('/') + 1);
export const folderOf = (id: string) => (id.includes('/') ? id.slice(0, id.lastIndexOf('/')) : '');
export const join = (folder: string, name: string) => (folder ? `${folder}/${name}` : name);

/** Create a note that does not exist yet ("Untitled", "Untitled 2", …) and open it. */
export async function newNote(folder = '', name = 'Untitled', body = ''): Promise<string> {
  for (let n = 1; n < 1000; n++) {
    const id = join(folder, n === 1 ? name : `${name} ${n}`);
    try {
      await api.call('entities.save', { collection: 'notes', id, props: {}, body, ifHash: null });
      go('notes', id);
      return id;
    } catch (e) {
      if (!(e instanceof RpcFault && e.code === -32006)) throw e; // taken: try the next name
    }
  }
  throw new Error('could not find a free name');
}

/** Today's daily note (Daily/YYYY-MM-DD), made when it does not exist yet. */
export async function openDaily(): Promise<void> {
  const d = new Date();
  const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const id = `Daily/${day}`;
  await api.call('entities.save', { collection: 'notes', id, props: {}, body: '', ifHash: null }).catch(() => {});
  go('notes', id);
}

/** Open the note a [[Name]] means, making it beside the root when there is none. */
export async function follow(name: string): Promise<void> {
  const { id } = await api.call('notes.resolve', { name });
  if (id) return go('notes', id);
  await api.call('entities.save', { collection: 'notes', id: name, props: {}, body: '', ifHash: null }).catch(() => {});
  go('notes', name);
}
