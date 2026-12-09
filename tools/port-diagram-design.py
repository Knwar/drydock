"""Port diagram-design's skill into Drydock's brief-diagrams package (one-off).

Copies only what a drawing needs (SKILL.md, the references, the light template,
the icon sheet and the light examples), removes what runs code or reaches the
network (scripts, issue filing, onboarding, profiles, import/export, motion,
Google Fonts), and rewrites SKILL.md's steps that ran those scripts.
Usage: python3 -I port.py <repo>/skills/diagram-design <repo-root> <out-dir>
"""
from __future__ import annotations
import re
import shutil
import sys
from pathlib import Path

src, root, out = Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3])
if out.exists():
    shutil.rmtree(out)
(out / "references").mkdir(parents=True)
(out / "assets").mkdir()

DROP_REFS = {"onboarding.md", "profiles.md", "export.md", "export-registry.md", "import-drawio.md", "import-mermaid.md",
             "import-excalidraw.md", "import-plantuml.md", "animation.md", "doctor.md", "primitive-terminal.md"}
refs = sorted(p.name for p in (src / "references").iterdir() if p.suffix == ".md" and p.name not in DROP_REFS)
assets = sorted(p.name for p in (src / "assets").iterdir()
                if p.name in ("template.html", "icons.html")
                or (p.name.startswith("example-") and not re.search(r"-(dark|full|animated|terminal)\.html$", p.name)))

FONT_LINK = re.compile(r'\s*<link[^>]*fonts\.(googleapis|gstatic)\.com[^>]*>', re.I)
FONT_IMPORT = re.compile(r"@import\s+url\([^)]*fonts\.(googleapis|gstatic)\.com[^)]*\);?", re.I)
gone = DROP_REFS | {"SKILL-scripts"}
LINK = re.compile(r"\[([^\]]+)\]\((?:references/)?([\w.-]+\.md)(#[^)]*)?\)")


def unlink_dropped(text: str) -> str:
    """A link to a file Drydock leaves out becomes its plain text."""
    return LINK.sub(lambda m: m.group(1) if m.group(2) in gone else m.group(0), text)


for name in refs:
    (out / "references" / name).write_text(unlink_dropped((src / "references" / name).read_text("utf-8")), "utf-8")
removed_fonts = 0
for name in assets:
    text = (src / "assets" / name).read_text("utf-8")
    text, a = FONT_LINK.subn("", text)
    text, b = FONT_IMPORT.subn("", text)
    removed_fonts += a + b
    if "<script" in text:
        raise SystemExit(f"{name} has a script: not expected in a kept asset")
    (out / "assets" / name).write_text(text, "utf-8")

skill = (src / "SKILL.md").read_text("utf-8")


def replace(old_start: str, old_end: str | None, new: str) -> None:
    """Replace from the line starting old_start up to (not including) the line starting old_end."""
    global skill
    i = skill.index(old_start)
    j = skill.index(old_end, i) if old_end else len(skill)
    skill = skill[:i] + new + skill[j:]


def sub(old: str, new: str) -> None:
    global skill
    assert skill.count(old) == 1, old[:60]
    skill = skill.replace(old, new)


# the description: what Drydock's copy does (no import, no onboarding)
m = re.search(r"^description: (.*)$", skill, re.M)
desc = m.group(1)
desc = re.sub(r", with \.drawio, Mermaid, \.excalidraw, and PlantUML import, plus lifecycle phase maps, block decomposition trees, and onboarding guidance\.$",
              ", plus lifecycle phase maps and block decomposition trees.", desc)
desc = desc.replace(" diagrams as HTML/SVG/PNG", " diagrams as HTML with inline SVG")
skill = skill.replace(m.group(0), f"description: {desc}")

replace("## 0. First-time setup", "## 1. Philosophy", """## 0. In Drydock

This is Drydock's copy of Diagram Design (MIT, Cathryn Lavery), with what runs code or reaches the network left out. In Drydock:

- **The style is fixed.** Use the light values in [`references/style-guide.md`](references/style-guide.md) exactly; never ask the user to customize it. Drydock recolours a diagram to the user's theme (light or dark, their accent) when it shows it, by those exact values, so a colour outside the style guide stays as written.
- **Static only.** No motion, no JavaScript, no external images, fonts or links: Drydock removes them.
- **There are no scripts** (no self check, geometry check, import, export or issue reports). Where a reference mentions `scripts/…`, a dark, full, terminal or motion template, onboarding or profiles, skip that part. Drydock runs its own layout check after drawing and says what to fix.
- **One file.** The diagram is one HTML document from `assets/template.html`: the eyebrow, the `h1`, and the `<svg>`.

---

""")
sub("Use [`references/animation.md`](references/animation.md) only when motion is requested or materially clarifies ordered change; static re", "Drydock draws static diagrams only; static re")
sub("; when animation is chosen, load `animation.md`.", ".")
sub("- Optional explanatory motion → [animation.md](references/animation.md)\n", "")
sub(" From the installed skill directory, verify with `python3 scripts/verify_geome", " Drydock's layout check reports it.KEEP")
skill = re.sub(r" Drydock's layout check reports it\.KEEP[^\n]*", " Drydock's layout check reports it.", skill)
skill = re.sub(r"\| Max motion \(optional\)[^\n]*\n", "", skill)
replace("- [ ] From the installed skill directory, did `python3 scripts/self_check.py", "- [ ] Arrows drawn before boxes", """- [ ] The accessible-SVG contract (§12) holds: `role="img"`, `aria-labelledby`, `<title>` first, filled and prefixed `<title>` / `<desc>` IDs, and everything inside the viewBox?
- [ ] All six §6 connector rules hold, and no box overlaps another? Drydock's layout check reports what it finds; fix each finding as it says.
""")
skill = re.sub(r"- \[ \] If animated, does the complete static[^\n]*\n", "", skill)
skill = re.sub(r"- \[ \] Brand match uses exact public families[^\n]*\n", "", skill)
replace("Every diagram ships in three variants", "### To create a new diagram", """Every diagram starts from `assets/template.html` (minimal light; Drydock recolours it for the user's theme). The light `example-<type>.html` files show each type done well.

**Consultant special** (quadrant only): `example-quadrant-consultant.html`, a BCG/McKinsey-style 2×2 scenario matrix. See [type-quadrant.md](references/type-quadrant.md#consultant-special-22-scenario-matrix).

**Sketchy variant** (optional): a hand-drawn stroke filter for essays, not technical docs. See [primitive-sketchy.md](references/primitive-sketchy.md).

""")
replace("1. Copy the variant closest to what you want", "7. Run the §9 taste gate.", """1. Copy `assets/template.html`.
2. If behavior is load-bearing, choose a semantic pattern; then load the matching type reference linked in the visual-type guide.
3. Replace the eyebrow, h1, and SVG body. Replace `[diagram-slug]` with the file slug and fill `<title>` / `<desc>`.
4. Keep it static: no script.
5. Check the geometry yourself against §6 and §7 before you finish: boxes that overlap, a label mask under a box drawn after it, a slanted connector, a connector through a box it does not attach to, text outside the viewBox. Drydock's layout check reports these too, naming the parts by their labels with the measured overlap or distance; apply each fix as written (move the box's text and its connectors with it).
6. Fix by restructuring before nudging coordinates: change the flow direction, regroup, shorten labels, merge parallel edges.
""")
replace("## 11. Importing an Existing Diagram", "### Output dials", "## 11. Output dials\n\n")
sub("### Output dials — format, size, detail level, audience\n\nSet these four import decisions **before** drawing.", "Set these four decisions **before** drawing.")
sub("- Embedded CSS (no external except Google Fonts)", "- Embedded CSS (nothing external: no fonts, images or links)")
sub("- Static by default; minimal inline JavaScript only for explicit animation controls/state", "- Static: no JavaScript")
skill = re.sub(r"\nRenders correctly in any modern browser\. Motion-enabled output[^\n]*\n", "\nRenders correctly in any modern browser.\n", skill)
replace("### Exporting to PNG / SVG / PDF", "---\n\n## 13.", "")
replace("## 13. Reporting a Problem With the Skill", None, "")
sub(" (nested `<title>` excepted — see [animation.md](references/animation.md))", "")
sub(" To apply a brand, edit `style-guide.md` or run the URL-based flow in [`references/onboarding.md`](references/onboarding.md).", " In Drydock the skin is fixed and recoloured to the user's theme when shown (§0).")
sub("The static templates (`template.html`, `template-dark.html`, `template-full.html`) already define the background and the `arrow`, `arrow-accent`, and `arrow-link` markers; `template-motion.html` defines only its own prefixed marker, so add the others from primitives-core.md when a motion diagram needs them.", "The template (`template.html`) already defines the background and the `arrow`, `arrow-accent`, and `arrow-link` markers.")
skill = skill.rstrip().rstrip("-").rstrip() + "\n"
skill = unlink_dropped(skill)

# nothing left that runs a script or names a dropped file
left = re.findall(r"python3|scripts/|report_issue|DIAGRAM_DESIGN_AUTO_REPORT|template-motion|template-full|template-dark|template-terminal|onboarding\.md|profiles\.md|export\.md|animation\.md", skill.split("## 1. Philosophy", 1)[1])
if left:
    raise SystemExit(f"SKILL.md still mentions: {sorted(set(left))}")
(out / "SKILL.md").write_text(skill, "utf-8")

# the style guide: Drydock's note on top; links to onboarding become text
style = (out / "references" / "style-guide.md").read_text("utf-8")
style = re.sub(r"\nTo generate your own from a website URL, see onboarding\.md\.\n", "\n", style)
style = style.replace("# Style Guide\n", "# Style Guide\n\n> **In Drydock:** draw with the **light** values below, exactly. Drydock maps them to the user's theme when it shows a diagram (dark themes included), so never use the dark column or other colours for the same roles.\n", 1)
style, n = re.subn(r"### Font stack\n\n```html\n<link[^\n]*fonts\.googleapis[^\n]*\n```\n", "### Font stack\n\nIn Drydock there is no font `<link>`: the stacks below fall through to the system's faces, and Drydock sets the families to the user's theme when it shows a diagram.\n", style)
assert n == 1, "font stack"
style, n = re.subn(r"Font source: `web`", "Font source: `system` (always, in Drydock)", style)
assert n == 1, "font source"
style = re.sub(r"- Export with `python3 scripts/export_svg\.py[^\n]*\n", "", style)
(out / "references" / "style-guide.md").write_text(style, "utf-8")

shutil.copy(root / "LICENSE", out / "LICENSE")
shutil.copy(root / "THIRD_PARTY_LICENSES.md", out / "THIRD_PARTY_LICENSES.md")
files = sum(1 for _ in out.rglob("*") if _.is_file())
print(f"references {len(refs)}, assets {len(assets)}, font links removed {removed_fonts}, files {files}")
