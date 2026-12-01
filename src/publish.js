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

export async function publish(payload) {
  const res = await fetch(`${API}/publish`, {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": "tokenwrapped-cli" },
    body: JSON.stringify(payload),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `publish failed (${res.status})`);
  return body; // { url, slug, deleteToken }
}

export async function unpublish(slug, deleteToken) {
  const res = await fetch(`${API}/w/${encodeURIComponent(slug)}`, { method: "DELETE", headers: { authorization: `Bearer ${deleteToken}` } });
  if (!res.ok) throw new Error(`delete failed (${res.status})`);
}
