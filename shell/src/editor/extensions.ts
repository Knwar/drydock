// The note editor's schema: Tiptap's starter kit plus tables, task lists,
// images and [[wiki-links]], all reading and writing Markdown. Chosen over
// BlockNote on Markdown round-trip fidelity (docs/phase-1.md).
import { InputRule, mergeAttributes, Node, PasteRule, type AnyExtension } from '@tiptap/core';
import Image from '@tiptap/extension-image';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { TableKit } from '@tiptap/extension-table';
import { Markdown } from '@tiptap/markdown';
import StarterKit from '@tiptap/starter-kit';

const WIKI = /^\[\[([^\]|#\n]+)(#[^\]|\n]*)?(?:\|([^\]\n]*))?\]\]/;

const wikiAttrs = (m: string[] | RegExpMatchArray) => ({ target: m[1].trim(), anchor: m[2] ?? null, label: m[3] ?? null });

/** [[Target]], [[Target#heading]] or [[Target|label]]: an inline link to another note. */
export const WikiLink = Node.create({
  name: 'wikiLink',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return { target: { default: '' }, anchor: { default: null }, label: { default: null } };
  },

  parseHTML() {
    return [{ tag: '[data-wiki]', getAttrs: (el) => ({ target: (el as HTMLElement).dataset.wiki, label: (el as HTMLElement).dataset.label ?? null }) }];
  },

  renderHTML({ node, HTMLAttributes }) {
    // a span, not an <a href>: the editor follows the link itself (NoteView), so the browser never opens it on its own
    return ['span', mergeAttributes(HTMLAttributes, { 'data-wiki': node.attrs.target, role: 'link', class: 'wiki', title: node.attrs.target }), node.attrs.label || node.attrs.target];
  },

  // typing or pasting [[Target]] makes the link; Markdown parsing alone only covers loading a note.
  // The whole [[…]] span is replaced (Tiptap's nodeInputRule would keep part of it).
  addInputRules() {
    const type = this.type;
    return [
      new InputRule({
        find: /\[\[([^\]|#\n]+)(#[^\]|\n]*)?(?:\|([^\]\n]*))?\]\]$/,
        handler: ({ state, range, match }) => {
          state.tr.replaceWith(range.from, range.to, type.create(wikiAttrs(match)));
        },
      }),
    ];
  },

  addPasteRules() {
    const type = this.type;
    return [
      new PasteRule({
        find: /\[\[([^\]|#\n]+)(#[^\]|\n]*)?(?:\|([^\]\n]*))?\]\]/g,
        handler: ({ state, range, match }) => {
          state.tr.replaceWith(range.from, range.to, type.create(wikiAttrs(match)));
        },
      }),
    ];
  },

  markdownTokenName: 'wikiLink',
  markdownTokenizer: {
    name: 'wikiLink',
    level: 'inline',
    start: (src) => src.indexOf('[['),
    tokenize(src) {
      const m = WIKI.exec(src);
      if (!m) return undefined;
      return { type: 'wikiLink', raw: m[0], ...wikiAttrs(m) };
    },
  },
  parseMarkdown(token) {
    return { type: 'wikiLink', attrs: { target: token.target, anchor: token.anchor, label: token.label } };
  },
  renderMarkdown(node) {
    const a = node.attrs ?? {};
    return `[[${a.target}${a.anchor ?? ''}${a.label ? `|${a.label}` : ''}]]`;
  },
});

export const extensions = (): AnyExtension[] => [StarterKit, TableKit, TaskList, TaskItem.configure({ nested: true }), Image, WikiLink, Markdown];
