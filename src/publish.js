// Uploads only the computed payload (stats + insights) — never transcripts, never prompts.
// The server re-validates it and renders it with its own copy of the template.
export const API = process.env.TOKENWRAPPED_API || "https://tokenwrapped.com/api";

import { sanitizePayload } from "./validate.js";

/** Exactly what the server would accept — computed locally so the user can see it before it leaves. */
export function publishable(payload, { hideProjects = false } = {}) {
  const p = sanitizePayload(payload);
  if (hideProjects) {
    p.stats.projects = [];
    if (p.stats.biggestDay) p.stats.biggestDay.project = null;
    if (p.stats.longestSession) p.stats.longestSession.project = null;
  }
  return p;
}

/** extra: { handle?, replace?: { slug, deleteToken } }. Throws an Error with .taken/.suggestion on a 409. */
export async function publish(payload, extra = {}) {
  const res = await fetch(`${API}/publish`, {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": "tokenwrapped-cli" },
    body: JSON.stringify({ ...payload, ...extra }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(body.error || `publish failed (${res.status})`); e.taken = !!body.taken; e.suggestion = body.suggestion; throw e; }
  return body; // { url, slug, deleteToken, replaced? }
}

export const toHandle = (s) => String(s || "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 30);

export async function unpublish(slug, deleteToken) {
  const res = await fetch(`${API}/w/${encodeURIComponent(slug)}`, { method: "DELETE", headers: { authorization: `Bearer ${deleteToken}` } });
  if (!res.ok) throw new Error(`delete failed (${res.status})`);
}
