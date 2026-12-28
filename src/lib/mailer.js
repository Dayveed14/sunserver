// Resend's REST API called directly. The official SDK pulled in an HTML-to-text renderer we never use (and its
// known-vulnerable parser chain); sending is a single JSON POST, so we make it ourselves with a timeout.
const resendClient = (apiKey) => ({
  emails: {
    async send(payload) {
      try {
        const res = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(15000),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) return { data: null, error: { message: body.message ?? `Resend answered ${res.status}`, statusCode: res.status } };
        return { data: body, error: null };
      } catch (e) {
        return { data: null, error: { message: e.name === 'TimeoutError' ? 'Resend did not answer in time' : (e.message ?? 'Could not reach Resend') } };
      }
    },
  },
});

const escapeHtml = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function createMailer({ apiKey, from, isProd }) {
  const client = apiKey ? resendClient(apiKey) : null;

  return {
    async sendOtp({ to, name, code, ttlMinutes }) {
      const subject = `${code} is your TerraVoltix verification code`;
      const text =
        `Hi ${name},\n\nYour TerraVoltix verification code is ${code}.\n` +
        `It expires in ${ttlMinutes} minutes. If you didn't try to sign up, you can ignore this email.\n`;
      const html = `
        <div style="font-family:Arial,Helvetica,sans-serif;max-width:420px;margin:0 auto;padding:24px;color:#10141f">
          <p style="font-size:15px;margin:0 0 16px">Hi ${escapeHtml(name)},</p>
          <p style="font-size:15px;margin:0 0 20px">Use this code to verify your email and finish creating your TerraVoltix account:</p>
          <p style="font-size:34px;font-weight:700;letter-spacing:8px;margin:0 0 20px;color:#0b5d3b">${escapeHtml(code)}</p>
          <p style="font-size:13px;color:#5b6172;margin:0">It expires in ${ttlMinutes} minutes. If you didn't try to sign up, you can ignore this email.</p>
        </div>`;

      if (!client) {
        if (isProd) throw new Error('RESEND_API_KEY is not configured');
        console.log(`[mail:dev] Verification code for ${to}: ${code}`);
        return { delivered: false };
      }

      const { error } = await client.emails.send({ from, to: [to], subject, html, text });
      if (error) throw new Error(error.message ?? 'Resend rejected the email');
      return { delivered: true };
    },

    async sendPasswordReset({ to, name, link, ttlMinutes }) {
      const subject = 'Reset your TerraVoltix password';
      const text =
        `Hi ${name},\n\nSomeone asked to reset the password for your TerraVoltix account. Open this link to choose a new one:\n${link}\n\n` +
        `It works once and expires in ${ttlMinutes} minutes. If this wasn't you, ignore this email: your password stays the same.\n`;
      const html = `
        <div style="font-family:Arial,Helvetica,sans-serif;max-width:460px;margin:0 auto;padding:24px;color:#10141f">
          <p style="font-size:15px;margin:0 0 16px">Hi ${escapeHtml(name)},</p>
          <p style="font-size:15px;margin:0 0 20px">Someone asked to reset the password for your TerraVoltix account.</p>
          <p style="margin:0 0 20px"><a href="${escapeHtml(link)}" style="background:#0b5d3b;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:700;display:inline-block">Choose a new password</a></p>
          <p style="font-size:13px;color:#5b6172;margin:0">The link works once and expires in ${ttlMinutes} minutes. If this wasn't you, ignore this email: your password stays the same.</p>
        </div>`;

      if (!client) {
        if (isProd) throw new Error('RESEND_API_KEY is not configured');
        console.log(`[mail:dev] Password reset link for ${to}: ${link}`);
        return { delivered: false };
      }
      const { error } = await client.emails.send({ from, to: [to], subject, html, text });
      if (error) throw new Error(error.message ?? 'Resend rejected the email');
      return { delivered: true };
    },

    // Order and delivery updates. `lines` are short paragraphs; `button` is an optional { label, url }.
    async sendNotification({ to, subject, heading, lines = [], button }) {
      const text = `${heading}\n\n${lines.join('\n')}${button ? `\n\n${button.label}: ${button.url}` : ''}\n`;
      const html = `
        <div style="font-family:Arial,Helvetica,sans-serif;max-width:520px;margin:0 auto;padding:24px;color:#10141f">
          <h2 style="font-size:20px;margin:0 0 16px">${escapeHtml(heading)}</h2>
          ${lines.map((l) => `<p style="font-size:15px;line-height:1.55;margin:0 0 12px">${escapeHtml(l)}</p>`).join('')}
          ${button ? `<p style="margin:20px 0 0"><a href="${escapeHtml(button.url)}" style="background:#0b5d3b;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:700;display:inline-block">${escapeHtml(button.label)}</a></p>` : ''}
          <p style="font-size:12px;color:#5b6172;margin:24px 0 0">TerraVoltix</p>
        </div>`;
      if (!client) {
        if (isProd) throw new Error('RESEND_API_KEY is not configured');
        console.log(`[mail:dev] To ${to}: ${subject}\n  ${lines.join('\n  ')}${button ? `\n  ${button.label}: ${button.url}` : ''}`);
        return { delivered: false };
      }
      // Resend allows only a few sends a second, and a paid order sends several in a row (customer, admin, each vendor).
      // A rate-limited send is tried again after a short wait instead of being lost.
      let error;
      for (let attempt = 0; attempt < 4; attempt += 1) {
        ({ error } = await client.emails.send({ from, to: Array.isArray(to) ? to : [to], subject, html, text }));
        const limited = error && (error.statusCode === 429 || /rate.?limit|too many/i.test(`${error.name ?? ''} ${error.message ?? ''}`));
        if (!limited) break;
        await new Promise((r) => setTimeout(r, 700 * (attempt + 1)));
      }
      if (error) throw new Error(error.message ?? 'Resend rejected the email');
      return { delivered: true };
    },
  };
}
