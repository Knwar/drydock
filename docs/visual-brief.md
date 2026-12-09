# Visual brief

A workspace's Brief is the agreed description of a project: what it is, for
whom, what is in scope and what is not. This page covers how the Brief is
shown, and the add-on that adds a diagram to it.

## The Brief page (core)

`shell/src/views/BriefView.tsx`, parsed by `shell/src/lib/brief.ts`:

- a status bar: Approved, Waiting for your approval or Being written; when it
  last changed; Edit; Approve the Brief;
- what changed since you last read it (by section, kept in this browser), with
  Mark as read; a first reading is marked read silently;
- the title and intro, then each `##` section as a card. Scope and Out of
  scope sit side by side; Open questions list each question with an Answer
  button, which sends the answer to the PM in the workspace's thread;
- the `workspace.brief` slot above the text. With nothing placed there, the
  Brief is its text alone.

The core gives add-ons two things for this:

- `workspaces.brief` (granted, needs read access to `workspaces`): the Brief's
  text, its workspace's name and phase, a hash of the text and when it last
  changed;
- the `workspace.brief.after` event: the Brief was `written`, `submitted` for
  approval or `approved`, and by whom.

## The Visual brief add-on (`packages/brief-diagrams`)

Bundled, off until you turn it on in Settings › Add-ons (it asks to put a
question to a model).

**When it draws.** Once, when the PM first submits the Brief for approval (or
it is approved with nothing drawn). A project read from existing code
(Discovery) gets *How it is built* (an architecture diagram); a new one
(Kickoff) gets *What it does, and for whom* (a user journey). After that only
when you ask: Redraw on the diagram, or ask the PM (tool
`brief-diagrams.draw`). A Brief that changed since its drawing says so on the
diagram; it is never redrawn on its own.

**How it draws.** One record per diagram in `brief_diagrams`, kept in the
workspace's folder (`.drydock/`). Queuing saves it as `queued`; its own
`entity.save.after` handler draws it: one `host.ask` with no tools, given the
skill (`skills/diagram-design`), its style guide, primitives and layout
budget, the type guide, the template, one example and the Brief. The reply is
made safe (`src/clean.ts`: no script, frame, form, handler, remote link, font
or CSS import), its layout checked (`src/layout.ts`: boxes overlapping, label
masks under boxes, slanted connectors, connectors through boxes, text outside
the viewBox), and if the check finds problems, asked once more to fix them.
What is still found is listed under the diagram. A failed redraw keeps the
last drawing and says why.

**How it is shown.** `ui/brief.html` in the slot and `ui/diagram.html` full
screen. The drawing is recoloured from the style guide's fixed light palette
to your theme's tokens (a grey accent keeps a warm focal colour), set in your
theme's fonts, and shown in a frame with an empty `sandbox` (nothing in it
runs) inside the package page (which cannot reach the network).

**Where the skill comes from.** Drydock's copy of
[diagram-design](https://github.com/cathrynlavery/diagram-design) (MIT) at
commit 6b8ce86, ported by `tools/port-diagram-design.py` and logged in
`PORTING.md`: static light diagrams only, no scripts, no web fonts, no export
or issue reporting. The layout check is a TypeScript port of part of its
`verify_geometry.py`; it is quiet on every example the skill ships
(`test/brief-diagrams-check.test.ts`).

To update the skill, run the port script on a newer checkout, read the diff,
and run the tests.
