// PostHog for tokenwrapped.com — same project and setup as agentsready.dev:
// US region, events go through /ingest on our own domain (ad blockers don't drop them),
// every event tagged site=tokenwrapped.com so the shared project can tell the sites apart.
export const POSTHOG_KEY = "phc_qYxpnVmSmqXXh2QRRjfFvaYv9yYCsXqyA88Mjh7C9w7q"; // public, write-only project token
const INGEST = "https://us.i.posthog.com";
const ASSETS = "https://us-assets.i.posthog.com";

// PostHog's standard loader (array.js comes from /ingest/static, i.e. our own origin).
const LOADER = `!function(t,e){var o,n,p,r;e.__SV||(window.posthog=e,e._i=[],e.init=function(i,s,a){function g(t,e){var o=e.split(".");2==o.length&&(t=t[o[0]],e=o[1]),t[e]=function(){t.push([e].concat(Array.prototype.slice.call(arguments,0)))}}(p=t.createElement("script")).type="text/javascript",p.crossOrigin="anonymous",p.async=!0,p.src=s.api_host+"/static/array.js",(r=t.getElementsByTagName("script")[0]).parentNode.insertBefore(p,r);var u=e;for(void 0!==a?u=e[a]=[]:a="posthog",u.people=u.people||[],u.toString=function(t){var e="posthog";return"posthog"!==a&&(e+="."+a),t||(e+=" (stub)"),e},u.people.toString=function(){return u.toString(1)+".people (stub)"},o="init capture register register_once register_for_session unregister identify reset get_distinct_id set_config opt_in_capturing opt_out_capturing".split(" "),n=0;n<o.length;n++)g(u,o[n]);e._i.push([i,s,a])},e.__SV=1)}(document,window.posthog||[]);`;

const BASE = { api_host: "/ingest", ui_host: "https://us.posthog.com", defaults: "2025-05-24", person_profiles: "identified_only",
  persistence: "memory", disable_session_recording: true };   // no cookies, no recordings

/** kind: "landing" | "wrap" | "demo" */
export function analyticsSnippet(kind) {
  const wrap = kind !== "landing";
  const opts = wrap ? { ...BASE, autocapture: false, capture_pageview: false } : { ...BASE, capture_pageview: true };
  // On personal wraps the URL contains someone's name/handle: replace it before anything is sent.
  const scrub = kind === "wrap"
    ? `before_send:function(e){try{var p=e&&e.properties;if(p){["$current_url","$initial_current_url"].forEach(function(k){if(p[k])p[k]=location.origin+"/wrap"});["$pathname","$initial_pathname"].forEach(function(k){if(p[k])p[k]="/wrap"});["$referrer","$initial_referrer"].forEach(function(k){delete p[k]})}}catch(_){}return e},`
    : "";
  const init = JSON.stringify(opts).slice(0, -1) + "," + scrub + `loaded:function(c){c.register({site:"tokenwrapped.com",page_kind:"${kind}"});${wrap ? `c.capture("wrap_viewed",{is_demo:${kind === "demo"}})` : ""}}}`;
  return `<script>${LOADER}posthog.init("${POSTHOG_KEY}",${init});</script>`;
}

/** Reverse proxy for /ingest/* (PostHog's recommended setup). Returns null if the path isn't ours. */
export async function proxyIngest(req, url) {
  if (!url.pathname.startsWith("/ingest/")) return null;
  const rest = url.pathname.slice("/ingest".length);
  const target = (rest.startsWith("/static/") ? ASSETS : INGEST) + rest + url.search;
  const headers = new Headers(req.headers);
  headers.delete("cookie"); headers.delete("host");
  const ip = req.headers.get("cf-connecting-ip"); if (ip) headers.set("x-forwarded-for", ip);
  const res = await fetch(target, { method: req.method, headers, body: ["GET", "HEAD"].includes(req.method) ? undefined : req.body, redirect: "follow" });
  const out = new Response(res.body, res);
  out.headers.delete("set-cookie");
  return out;
}

/** Server-side event (no person, no cookies). Never throws. */
export function serverEvent(ctx, event, properties = {}) {
  const p = fetch(`${INGEST}/i/v0/e/`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ api_key: POSTHOG_KEY, event, distinct_id: "tokenwrapped-server",
      properties: { site: "tokenwrapped.com", $process_person_profile: false, ...properties } }),
  }).catch(() => {});
  try { ctx?.waitUntil?.(p); } catch {}
}
