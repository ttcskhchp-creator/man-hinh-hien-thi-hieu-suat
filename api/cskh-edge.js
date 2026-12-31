/**
 * Vercel Edge Proxy (Zero-Dependency) — /api/cskh-edge (Schema-Verified CSKH)
 * Phục vụ đọc cskh_reports + cskh_settings cho 50+ user chung 1 Edge Cache + ETag 304
 */
const crypto = require('crypto');

const DEFAULT_URL = 'https://mcbdazrdhdrinnpuxdys.supabase.co';
const DEFAULT_KEY = 'sb_publishable_4CWN9Ny-tu5oSEhlSuzJ_w__mP8oRhm';

function cleanEnv(v) { return String(v || '').trim().replace(/^["']+|["']+$/g, ''); }

function buildHeaders(key, extra = {}) {
  const h = { apikey: key, Accept: 'application/json', ...extra };
  if (!/^sb_(secret|publishable)_/i.test(key)) h.Authorization = `Bearer ${key}`;
  return h;
}

function matchEtag(req, res, tag) {
  const quoted = `"${tag}"`;
  res.setHeader('ETag', quoted);
  const inm = String((req.headers && req.headers['if-none-match']) || '').trim();
  return Boolean(inm && (inm === quoted || inm.replace(/^W\//, '') === quoted));
}

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, If-None-Match');
  res.setHeader('Access-Control-Expose-Headers', 'ETag, X-CHP-Edge-Proxy');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return res.status(405).json({ ok: false, error: 'Method Not Allowed' });

  const u = new URL(String(req.url || '/'), 'https://local.vercel.app');
  const qGet = (k) => String((req.query && req.query[k]) || u.searchParams.get(k) || '').trim();
  const fromDate = qGet('from');
  const toDate = qGet('to');
  const limit = Math.min(366, Math.max(1, parseInt(qGet('limit') || '60', 10) || 60));

  const baseUrl = (cleanEnv(process.env.CSKH_SUPABASE_URL) || DEFAULT_URL).replace(/\/+$/, '');
  const key = cleanEnv(process.env.CSKH_SUPABASE_KEY) || DEFAULT_KEY;

  try {
    let reportQuery = `cskh_reports?select=report_date,kpi_metrics,categories_data,units_data,zalo_details,survey_data,bucket_path,updated_at&order=report_date.desc&limit=${limit}`;
    if (/^\d{4}-\d{2}-\d{2}$/.test(fromDate)) reportQuery += `&report_date=gte.${fromDate}`;
    if (/^\d{4}-\d{2}-\d{2}$/.test(toDate)) reportQuery += `&report_date=lte.${toDate}`;

    const [repRes, setRes] = await Promise.all([
      fetch(`${baseUrl}/rest/v1/${reportQuery}`, { headers: buildHeaders(key) }),
      fetch(`${baseUrl}/rest/v1/cskh_settings?select=id,alert_rules,incidents,updated_at&order=id.asc&limit=5`, { headers: buildHeaders(key) })
    ]);

    if (!repRes.ok) return res.status(502).json({ ok: false, error: `CSKH REST HTTP ${repRes.status}` });
    const reports = await repRes.json().catch(() => []);
    const settings = setRes.ok ? await setRes.json().catch(() => []) : [];

    const payload = {
      ok: true,
      reports: Array.isArray(reports) ? reports : [],
      settings: Array.isArray(settings) ? settings : []
    };

    const sig = crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 16);
    res.setHeader('Cache-Control', 'public, max-age=120, s-maxage=300, stale-while-revalidate=600');
    res.setHeader('X-CHP-Edge-Proxy', 'cskh-edge-v1');
    if (matchEtag(req, res, `cskh-${sig}`)) return res.status(304).end();
    return res.status(200).json({ ...payload, server_time: new Date().toISOString() });
  } catch (_) {
    return res.status(502).json({ ok: false, error: 'Lỗi máy chủ proxy CSKH.' });
  }
};
