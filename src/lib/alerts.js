// Error alerts to a chat webhook (Slack, Discord, Teams relay, or anything that accepts a JSON POST).
// Off unless ALERT_WEBHOOK_URL is set. It sends only the error text, route and request id (never bodies, cookies or emails),
// sends the same problem at most once every few minutes so a failure loop cannot flood the channel, and never throws.
export function createAlerter({ url, service = 'TerraVoltix API', env = 'production', cooldownMs = 5 * 60 * 1000, now = Date.now, post } = {}) {
  const lastSent = new Map();
  const send = post ?? ((u, body) => fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(5000) }));
  return {
    enabled: Boolean(url),
    async alert(title, detail = {}) {
      if (!url) return false;
      try {
        const key = `${title}|${detail.route ?? ''}|${detail.error ?? ''}`.slice(0, 300);
        const t = now();
        if (t - (lastSent.get(key) ?? -Infinity) < cooldownMs) return false;
        lastSent.set(key, t);
        if (lastSent.size > 200) for (const [k, v] of lastSent) if (t - v > cooldownMs) lastSent.delete(k);
        const lines = [`:rotating_light: ${service} (${env}): ${title}`, ...Object.entries(detail).filter(([, v]) => v != null && v !== '').map(([k, v]) => `${k}: ${String(v).slice(0, 400)}`)];
        const text = lines.join('\n');
        await send(url, { text, content: text });
        return true;
      } catch {
        return false; // an alert that fails must never take a request down
      }
    },
  };
}
