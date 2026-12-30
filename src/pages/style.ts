/** The look the pages under /dashboard share: colour tokens, header, chips, card and table. */
export const PAGE_STYLE = `:root{color-scheme:light;--plane:#f9f9f7;--surface:#fcfcfb;--ink:#0b0b0b;--ink-2:#52514e;--muted:#898781;
  --grid:#e1e0d9;--border:rgba(11,11,11,.10);--series:#2a78d6;--crit:#d03b3b;--warn:#fab219;--code:#f1f0ec}
@media (prefers-color-scheme:dark){:root:where(:not([data-theme="light"])){color-scheme:dark;--plane:#0d0d0d;
  --surface:#1a1a19;--ink:#fff;--ink-2:#c3c2b7;--muted:#898781;--grid:#2c2c2a;--border:rgba(255,255,255,.10);
  --series:#3987e5;--code:#111110}}
:root[data-theme="dark"]{color-scheme:dark;--plane:#0d0d0d;--surface:#1a1a19;--ink:#fff;--ink-2:#c3c2b7;
  --muted:#898781;--grid:#2c2c2a;--border:rgba(255,255,255,.10);--series:#3987e5;--code:#111110}
*{box-sizing:border-box}
body{margin:0;background:var(--plane);color:var(--ink);font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
.wrap{max-width:1180px;margin:0 auto;padding:32px 16px 72px}
header{display:flex;flex-wrap:wrap;gap:16px;align-items:baseline;justify-content:space-between;margin-bottom:18px}
h1{font-size:19px;font-weight:600;margin:0}
h1 a{color:var(--muted);font-weight:400;text-decoration:none}
.range{display:flex;gap:2px;background:var(--surface);border:1px solid var(--border);border-radius:8px;padding:2px}
.range button{appearance:none;border:0;background:none;color:var(--ink-2);font:inherit;font-size:13px;padding:5px 11px;border-radius:6px;cursor:pointer}
.range button[aria-pressed=true]{background:var(--plane);color:var(--ink);font-weight:600}
.bar{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:0 0 18px}
.chip{appearance:none;font:inherit;padding:5px 12px;border:1px solid var(--border);border-radius:20px;font-size:13px;
  font-weight:600;color:var(--muted);background:var(--surface);cursor:pointer}
.chip.on{background:var(--ink);color:var(--surface);border-color:var(--ink)}
.card{background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:6px 18px 12px;overflow-x:auto}
table{width:100%;border-collapse:collapse;font-size:14px}
th{text-align:left;font-size:12px;font-weight:600;color:var(--muted);padding:12px 10px 8px 0;white-space:nowrap}
td{padding:9px 10px 9px 0;border-top:1px solid var(--grid);vertical-align:top}
td.n,th.n{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.sub{color:var(--muted);font-size:12px}
.note{font-size:13px;color:var(--ink-2);border-left:3px solid var(--warn);padding:8px 12px;margin:0 0 16px;background:var(--surface);border-radius:6px}
.empty{color:var(--muted);padding:18px 0}
footer{color:var(--muted);font-size:12px;margin-top:22px;line-height:1.7}
`;
