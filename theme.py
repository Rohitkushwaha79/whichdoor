"""How the screens look: colours for light and dark, and our few layout rules.

The idea is a corridor. Each job is a door, and only open doors let light in. Blue is for actions,
warm yellow is for that light, and the posting's own words are always in a serif, so they never look
like the app talking.
"""

from prefab_ui.themes import Theme

LIGHT = """
--radius: 0.75rem;
--background: #f4f5f9; --foreground: #161b2e; --card: #ffffff; --card-foreground: #161b2e;
--popover: #ffffff; --popover-foreground: #161b2e; --primary: #26408f; --primary-foreground: #ffffff;
--secondary: #e9ecf5; --secondary-foreground: #1b2547; --muted: #eceef4; --muted-foreground: #565e76;
--accent: #e9ecf5; --accent-foreground: #161b2e; --border: #e0e3ec; --input: #c3c8d8; --ring: #26408f;
--destructive: #a3301b; --success: #17603c; --warning: #8a6100; --info: #26408f;
--open: #17603c; --open-soft: #e3f2e9; --closed: #96301d; --closed-soft: #fbe9e5;
--unsure: #595372; --unsure-soft: #edecf4; --light: #ffc63d; --marker: #fff0bd; --leaf: #3154b4;
"""

DARK = """
--background: #10141f; --foreground: #eef0f6; --card: #1a2031; --card-foreground: #eef0f6;
--popover: #1a2031; --popover-foreground: #eef0f6; --primary: #ffcb52; --primary-foreground: #1c1602;
--secondary: #262e44; --secondary-foreground: #eef0f6; --muted: #232a3d; --muted-foreground: #a8b0c5;
--accent: #262e44; --accent-foreground: #eef0f6; --border: #2e364a; --input: #4a5470; --ring: #ffcb52;
--destructive: #ffa390; --success: #7fd6a4; --warning: #ffc842; --info: #ffcb52;
--open: #7fd6a4; --open-soft: #17332a; --closed: #ffa390; --closed-soft: #3d201c;
--unsure: #c0bbdc; --unsure-soft: #2b2a40; --light: #ffc842; --marker: #54420f; --leaf: #4f72d6;
"""

# Prefab ships a fixed set of CSS classes, so our own rules are written here.
CSS = """
:root { --posting: "Sitka Text", "Iowan Old Style", "Palatino Linotype", Georgia, serif; }
html, body { background: var(--background); }
body, #root { font-family: "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif; }
#root { max-width: 74rem !important; margin: 0 auto; padding: 0 1rem !important; }

/* ---------- Layout ---------- */
.pf-app-root { padding: 0 !important; }
.wd-app { padding-bottom: 7rem; }
.wd-bar { display: flex; align-items: center; gap: 0.75rem; padding: 0.9rem 0 0.25rem; }
.wd-brand { font-size: 1.35rem; font-weight: 750; letter-spacing: -0.02em; line-height: 1.2; }
.wd-layout { display: grid; grid-template-columns: minmax(0, 22rem) minmax(0, 1fr); gap: 1.25rem; align-items: start; }
@media (max-width: 820px) { .wd-layout { grid-template-columns: minmax(0, 1fr); } }
.wd-pair { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0.75rem; }
.wd-pair button { width: 100%; }
.wd-grow { flex: 1; min-width: 0; }
.wd-text { white-space: pre-line; overflow-wrap: anywhere; }
.wd-panel { overflow: visible !important; padding: 1.1rem !important; gap: 0.9rem !important; box-shadow: 0 1px 2px rgb(20 26 50 / 0.06) !important; }
.wd-heading { font-size: 1.05rem !important; font-weight: 700; line-height: 1.35 !important; }
.wd-label { font-size: 0.7rem; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: var(--muted-foreground); }
.wd-drop [role="button"] { flex-direction: row; justify-content: flex-start; text-align: left; gap: 0.75rem; padding: 0.8rem; }
.pf-accordion-item { border: 0 !important; }
.pf-accordion-trigger { padding: 0.3rem 0 !important; }
/* The main button stays in view while you fill the form. */
.wd-go { position: sticky; bottom: 0; z-index: 10; background: var(--card); padding: 0.6rem 0; }
.wd-go button { width: 100%; height: 3rem; font-size: 1rem; font-weight: 700; }

/* ---------- The door ---------- */
.wd-door { --w: 2.4rem; --angle: 0deg; position: relative; flex: none; width: var(--w); height: calc(var(--w) * 1.55);
           perspective: calc(var(--w) * 4); }
.wd-light, .wd-leaf { position: absolute; inset: 0; border-radius: 3px 3px 0 0; }
.wd-light { background: var(--muted); border: 2px solid var(--input); border-bottom: 0; }
.wd-leaf { inset: 2px 2px 0; transform-origin: left center; transform: rotateY(var(--angle));
           background: linear-gradient(90deg, rgb(0 0 0 / 0.2), transparent 45%), var(--door, var(--leaf));
           animation: wd-swing 0.7s 0.15s cubic-bezier(0.3, 0.7, 0.3, 1) backwards; }
.wd-leaf::after { content: ""; position: absolute; right: 12%; top: 52%; width: 13%; aspect-ratio: 1; border-radius: 50%;
                  background: #ffe7a6; }
.wd-door.wd-open { --angle: -58deg; }
.wd-door.wd-unsure { --angle: -24deg; --door: #8d8aa3; }
.wd-door.wd-closed { --door: #b4503c; }
.wd-door.wd-open .wd-light, .wd-door.wd-unsure .wd-light { background: linear-gradient(#fff3cf, var(--light)); }
.wd-door.wd-small { --w: 1.35rem; }
.wd-door.wd-big { --w: 3.6rem; }
@keyframes wd-swing { from { transform: rotateY(0deg); } }
@media (prefers-reduced-motion: reduce) { .wd-leaf { animation: none; } }

.wd-logo { width: 2.75rem; height: 2.75rem; flex: none; }
.wd-filter { display: flex; flex-wrap: wrap; gap: 0.4rem; scroll-margin-top: 1rem; }
.wd-filter button { border-radius: 999px; }

/* ---------- Welcome ---------- */
.wd-welcome { padding: 2rem 1.5rem !important; text-align: center; align-items: center; gap: 1rem !important; }
.wd-hall { display: flex; gap: 1.5rem; justify-content: center; align-items: flex-end; }
.wd-title-big { font-size: 1.5rem; font-weight: 750; letter-spacing: -0.02em; line-height: 1.25; }
.wd-steps { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 0.75rem; width: 100%; }
@media (max-width: 600px) { .wd-steps { grid-template-columns: minmax(0, 1fr); } }
.wd-how { background: var(--muted); border-radius: var(--radius); padding: 0.85rem; text-align: left; }
.wd-number { display: inline-flex; width: 1.6rem; height: 1.6rem; flex: none; align-items: center; justify-content: center;
             border-radius: 50%; background: var(--primary); color: var(--primary-foreground); font-size: 0.8rem; font-weight: 700; }

/* ---------- Totals ---------- */
.wd-tiles { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 0.75rem; }
.wd-tile { background: var(--card); border: 1px solid var(--border); border-top: 4px solid var(--tone);
           border-radius: var(--radius); padding: 0.7rem 0.9rem; }
.wd-count { font-size: 2rem; font-weight: 750; line-height: 1.1; color: var(--tone); }
.wd-open { --tone: var(--open); --tone-soft: var(--open-soft); }
.wd-closed { --tone: var(--closed); --tone-soft: var(--closed-soft); }
.wd-unsure { --tone: var(--unsure); --tone-soft: var(--unsure-soft); }

/* ---------- A job ---------- */
.wd-job { padding: 1.1rem !important; gap: 0.75rem !important; border-left: 4px solid var(--tone, var(--border)) !important; }
.wd-job-head { display: flex; gap: 0.9rem; align-items: flex-start; }
.wd-pill { display: inline-block; align-self: flex-start; border-radius: 999px; padding: 0.15rem 0.65rem; font-size: 0.75rem;
           font-weight: 700; background: var(--tone-soft); color: var(--tone); overflow-wrap: anywhere; }
.wd-job-title { font-size: 1.1rem !important; font-weight: 700; line-height: 1.35 !important; overflow-wrap: anywhere; }
.wd-quote { font-family: var(--posting); font-size: 0.95rem; line-height: 1.55; overflow-wrap: anywhere;
            background: var(--muted); border-radius: 0.5rem; padding: 0.5rem 0.75rem; }
.wd-blocks { background: var(--closed-soft); border-radius: 0.6rem; padding: 0.7rem 0.8rem; }
.wd-blocks .wd-quote { background: var(--card); }
.wd-actions { display: flex; flex-wrap: wrap; gap: 0.5rem; align-items: center; }
.wd-open-link { display: inline-flex; align-items: center; height: 2rem; padding: 0 0.9rem; border-radius: 0.5rem;
                background: var(--primary); color: var(--primary-foreground) !important; font-size: 0.875rem; font-weight: 600; text-decoration: none !important; }

/* ---------- Steps ---------- */
.wd-step { display: flex; gap: 0.75rem; align-items: flex-start; }
.wd-code { font-family: ui-monospace, "Cascadia Code", Consolas, monospace; font-size: 0.75rem; background: var(--muted);
           border-radius: 0.35rem; padding: 0.05rem 0.4rem; }
.wd-json { white-space: pre-wrap; overflow-wrap: anywhere; font-family: ui-monospace, Consolas, monospace; font-size: 0.75rem;
           max-height: 20rem; overflow: auto; }

/* ---------- Dashboard ---------- */
.wd-dash { padding: 1rem; }
.wd-tiles.wd-four { grid-template-columns: repeat(4, minmax(0, 1fr)); }
@media (max-width: 600px) { .wd-tiles.wd-four { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
.wd-applied { --tone: var(--primary); }

/* ---------- One screen: the page stays still, and each side scrolls by itself ---------- */
#root { max-width: 96rem !important; }
.wd-bar { padding: 0.6rem 0 0; }
.wd-logo { width: 2.1rem; height: 2.1rem; }
.wd-side, .wd-main { position: relative; min-width: 0; padding: 2px 4px 1rem 2px; scrollbar-width: thin; }
.wd-side > *, .wd-main > * { flex-shrink: 0; }
@media (min-width: 821px) {
  .wd-app { height: calc(100vh - 1.1rem); overflow: hidden; padding-bottom: 0; }
  .wd-layout { flex: 1; min-height: 0; grid-template-rows: minmax(0, 1fr); align-items: stretch; }
  .wd-side, .wd-main { min-height: 0; overflow-y: auto; }
}
.wd-panel { padding: 0.9rem !important; gap: 0.65rem !important; }
.wd-inline label { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
.wd-command input { height: 2.9rem; border-radius: 999px; padding: 0 1.2rem; background: var(--card); }
.wd-command button[type="submit"] { height: 2.9rem; border-radius: 999px; padding: 0 1.4rem; }
.wd-summary { background: linear-gradient(100deg, var(--open-soft), var(--card) 70%); border: 1px solid var(--border);
              border-radius: var(--radius); padding: 0.55rem 0.9rem; }
.wd-summary .wd-label { margin-right: 0.6rem; }
.wd-summary .wd-text, .wd-why { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 1; overflow: hidden; }
.wd-summary:hover .wd-text, .wd-job:hover .wd-why { -webkit-line-clamp: unset; }
.wd-toolbar { display: flex; flex-wrap: wrap; gap: 0.75rem; align-items: center; justify-content: space-between; }
.wd-whatif { flex: 1; max-width: 24rem; min-width: 14rem; }
.wd-filter button { white-space: pre; border-bottom: 3px solid var(--tone, var(--primary)); }
.wd-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 24rem), 1fr)); gap: 0.75rem; align-items: start; }
.wd-grid > div:not(.wd-job) { display: contents; }
.wd-job { padding: 0.85rem !important; gap: 0.55rem !important; transition: transform 0.15s, box-shadow 0.15s; }
.wd-job:hover { transform: translateY(-2px); box-shadow: 0 10px 24px rgb(14 20 45 / 0.14) !important; }
.wd-leaf { transition: transform 0.25s; }
.wd-job:hover .wd-leaf { transform: rotateY(calc(var(--angle) - 14deg)); }
.wd-job .wd-door { --w: 1.9rem; }
.wd-job-title { font-size: 1rem !important; }
.wd-quote { font-size: 0.85rem; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 1; overflow: hidden; }
.wd-job:hover .wd-quote { -webkit-line-clamp: unset; }
.wd-blocks { padding: 0.5rem 0.6rem; }
@media (prefers-reduced-motion: reduce) { .wd-job, .wd-leaf { transition: none; } .wd-job:hover { transform: none; } }

/* ---------- Floating things ---------- */
.wd-ask { position: sticky; top: 0.5rem; z-index: 20; border: 2px solid var(--light) !important; }
.wd-dock { position: fixed; right: 1rem; bottom: 1rem; left: 1rem; z-index: 30; display: flex; flex-direction: column;
           align-items: flex-end; gap: 0.5rem; pointer-events: none; }
.wd-toast { pointer-events: auto; width: 100%; max-width: 26rem; padding: 0.8rem 1rem !important;
            box-shadow: 0 8px 30px rgb(10 14 30 / 0.25) !important; }
"""

# Prefab changes to dark only when an app that hosts it says so. In a normal browser tab, this follows the computer.
FOLLOW_THE_COMPUTER = "@media (prefers-color-scheme: dark) { html:root { color-scheme: dark; %s } }" % DARK

THEME = Theme(light_css=LIGHT, dark_css=DARK, css=CSS + FOLLOW_THE_COMPUTER, gradient=False)
