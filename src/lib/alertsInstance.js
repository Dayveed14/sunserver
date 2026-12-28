import { env } from '../config/env.js';
import { createAlerter } from './alerts.js';

// One shared alerter for the process (off unless ALERT_WEBHOOK_URL is set).
export const alerts = createAlerter({ url: env.alertWebhookUrl, env: env.nodeEnv });
