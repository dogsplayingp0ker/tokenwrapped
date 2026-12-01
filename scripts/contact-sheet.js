#!/usr/bin/env node
// Dev tool: renders every slide side by side (animations jumped to their end state) for design review.
// usage: node scripts/contact-sheet.js <wrapped.json> <out.html> [fromSlide] [toSlide]
import fs from "node:fs";
import { render } from "../src/render.js";

const [, , input, out, from = "0", to = "99"] = process.argv;
const payload = JSON.parse(fs.readFileSync(input, "utf8"));
const W = process.env.DESKTOP ? 1280 : 360, H = process.env.DESKTOP ? 720 : 640;
const page = render(payload)
  .replace("</style>", `.stage{width:${W}px!important;height:${H}px!important;border-radius:0!important;box-shadow:none!important}
body{height:auto!important;display:block!important;overflow:hidden}
*,*::before,*::after{animation-duration:0s!important;animation-delay:0s!important;transition:none!important}</style>`)
  .replace('<script type="application/json"', `<script>location.hash="#__N__p";${process.env.THEME ? `document.documentElement.dataset.theme="${process.env.THEME}";` : ""}${process.env.ACCENT ? `localStorage.setItem("tw-accent","${process.env.ACCENT}");` : ""}</script><script type="application/json"`);
const esc = (s) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
let frames = "";
for (let i = +from; i <= +to; i++) {
  if (!page.includes("__N__")) break;
  frames += `<figure><iframe width="${W}" height="${H}" srcdoc="${esc(page.replace("__N__", i))}"></iframe><figcaption>${i}</figcaption></figure>`;
}
const scale = +(process.env.SCALE || 1);
fs.writeFileSync(out, `<!doctype html><meta charset="utf-8"><style>body{margin:0;padding:4px 0;display:flex;flex-wrap:wrap;gap:10px;font:11px monospace}
figure{margin:0;width:${W * scale}px}figure>div{width:${W * scale}px;height:${H * scale}px;overflow:hidden;border-radius:8px}
iframe{border:0;display:block;transform:scale(${scale});transform-origin:0 0}figcaption{opacity:.6;margin-top:3px}</style>${frames.replace(/<iframe/g, "<div><iframe").replace(/<\/iframe>/g, "</iframe></div>")}`);
console.log("wrote", out);
