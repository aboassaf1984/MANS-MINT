// Runtime configuration. Business rules (thresholds, SLA, weights…) live in the
// `settings` table, not here. This file only holds infrastructure settings.
const env = process.env;

export const config = {
  env: env.NODE_ENV || 'development',
  port: Number(env.PORT || 3000),
  dbFile: env.DB_FILE || 'data/maintenance.db',
  uploadDir: env.UPLOAD_DIR || 'data/uploads',
  maxUploadBytes: Number(env.MAX_UPLOAD_BYTES || 8 * 1024 * 1024),
  authSecret: env.AUTH_SECRET || 'dev-only-secret-change-me',
  tokenTtlHours: Number(env.TOKEN_TTL_HOURS || 12),
  // Saudi Arabia has no DST: Asia/Riyadh is a fixed UTC+3.
  timeZone: 'Asia/Riyadh',
  tzOffsetMinutes: 180,
  publicBaseUrl: env.PUBLIC_BASE_URL || env.RENDER_EXTERNAL_URL || 'http://localhost:3000',
  workers: env.DISABLE_WORKERS !== '1',
  email: {
    transport: env.EMAIL_TRANSPORT || 'log', // log | smtp
    host: env.SMTP_HOST,
    port: Number(env.SMTP_PORT || 465),
    user: env.SMTP_USER,
    pass: env.SMTP_PASS,
    from: env.EMAIL_FROM || 'maintenance@mansour.example',
  },
  whatsapp: {
    // WhatsApp Business Cloud API. Without a token, messages are logged (dry run).
    token: env.WHATSAPP_TOKEN,
    phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID,
    apiBase: env.WHATSAPP_API_BASE || 'https://graph.facebook.com/v20.0',
    templatePrefix: env.WHATSAPP_TEMPLATE_PREFIX || 'mm_',
  },
  ai: {
    // Claude via the Anthropic API. Leave ANTHROPIC_API_KEY empty to run without AI suggestions.
    apiKey: env.ANTHROPIC_API_KEY,
    model: env.AI_MODEL || 'claude-opus-5-5',
  },
  integration: {
    // Shared secret used to sign outbound events and verify inbound ones
    // (Project Management module, master data service, procurement).
    secret: env.INTEGRATION_SECRET || 'dev-integration-secret',
    outboundUrl: env.INTEGRATION_OUTBOUND_URL, // optional push target
  },
};

if (config.env === 'production') {
  for (const k of ['AUTH_SECRET', 'INTEGRATION_SECRET']) {
    if (!env[k]) throw new Error(`${k} must be set in production`);
  }
}
