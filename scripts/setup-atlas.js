#!/usr/bin/env node
/**
 * Настройка Network Access в MongoDB Atlas через Admin API (Digest auth).
 *
 * Использование:
 *   node scripts/setup-atlas.js [--ip 0.0.0.0/0]
 *
 * - Пары ключей берутся из .env: MONGO_PUBLIC_KEY (username), MONGO_PRIVATE_KEY (password).
 * - Находит group id (GET /api/atlas/v1.0/groups), затем проверяет существующие
 *   записи Network Access (GET .../accessList) и идемпотентно добавляет IP
 *   (POST .../accessList), если его ещё нет.
 * - Секреты не логируются: печатаются только id/имя группы и IP-записи.
 *
 * Digest-авторизация реализована вручную (fetch не поддерживает Digest из коробки).
 */
require('dotenv').config();

const crypto = require('crypto');

const API_BASE = 'https://cloud.mongodb.com/api/atlas/v1.0';

function parseArgs(argv) {
  const args = { ip: '0.0.0.0/0' };
  for (let i = 0; i < argv.length; i += 2) {
    if (argv[i] === '--ip') args.ip = argv[i + 1];
  }
  return args;
}

function md5(value) {
  return crypto.createHash('md5').update(value).digest('hex');
}

/** Разбор заголовка WWW-Authenticate: Digest realm="...", nonce="...", ... */
function parseDigestChallenge(header) {
  const challenge = {};
  const re = /(\w+)=(?:"([^"]+)"|([^,\s]+))/g;
  let match;
  while ((match = re.exec(header)) !== null) {
    challenge[match[1]] = match[2] !== undefined ? match[2] : match[3];
  }
  return challenge;
}

/** Вычисление заголовка Authorization для Digest auth (qop=auth, MD5) */
function digestAuthHeader(method, uri, user, pass, challenge) {
  const realm = challenge.realm || '';
  const nonce = challenge.nonce || '';
  const algorithm = (challenge.algorithm || 'MD5').toUpperCase();
  const qop = challenge.qop; // может отсутствовать

  const ha1 = md5(`${user}:${realm}:${pass}`);
  const ha2 = md5(`${method}:${uri}`);

  let response;
  let extra = '';
  if (qop) {
    const cnonce = crypto.randomBytes(16).toString('hex');
    const nc = '00000001';
    response = md5(`${ha1}:${nonce}:${nc}:${cnonce}:${qop}:${ha2}`);
    extra = `, qop=${qop}, nc=${nc}, cnonce="${cnonce}"`;
  } else {
    response = md5(`${ha1}:${nonce}:${ha2}`);
  }

  return `Digest username="${user}", realm="${realm}", nonce="${nonce}", uri="${uri}", algorithm=${algorithm}${extra}, response="${response}"`;
}

/** Запрос к Atlas API: первый проход без авторизации, при 401 — повтор с Digest */
async function atlasRequest(method, apiPath, body) {
  const user = process.env.MONGO_PUBLIC_KEY;
  const pass = process.env.MONGO_PRIVATE_KEY;
  if (!user || !pass) {
    throw new Error('MONGO_PUBLIC_KEY / MONGO_PRIVATE_KEY не заданы в .env');
  }

  const url = `${API_BASE}${apiPath}`;
  const doFetch = (authHeader) => {
    const headers = {};
    if (authHeader) headers.Authorization = authHeader;
    if (body) headers['Content-Type'] = 'application/json';
    return fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  };

  let res = await doFetch(null);
  if (res.status === 401) {
    const challengeHeader = res.headers.get('www-authenticate');
    if (!challengeHeader || !/^Digest/i.test(challengeHeader)) {
      const text = await res.text().catch(() => '');
      throw new Error(`Atlas API 401, не Digest challenge: ${challengeHeader || '(нет заголовка)'} ${text}`);
    }
    const challenge = parseDigestChallenge(challengeHeader);
    const uri = new URL(url).pathname + (new URL(url).search || '');
    const auth = digestAuthHeader(method, uri, user, pass, challenge);
    res = await doFetch(auth);
  }

  let data = null;
  const text = await res.text();
  if (text) {
    try { data = JSON.parse(text); } catch (e) { data = text; }
  }

  if (!res.ok) {
    const detail = typeof data === 'object' ? JSON.stringify(data) : String(data);
    throw new Error(`Atlas API ${res.status} ${method} ${apiPath}: ${detail}`);
  }
  return data;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  try {
    // 1. Находим группу (Atlas отдаёт пагинированный объект {results: [...]} или массив)
    console.log('Ищу группы в Atlas…');
    const groupsResp = await atlasRequest('GET', '/groups');
    const groups = Array.isArray(groupsResp) ? groupsResp : (groupsResp && groupsResp.results) || [];
    if (groups.length === 0) {
      throw new Error('В аккаунте нет ни одной группы (cluster).');
    }
    const group = groups[0]; // единственная группа проекта
    console.log(`Группа: ${group.name} (id: ${group.id}), всего групп: ${groups.length}`);

    // 2. Проверяем существующие записи Network Access.
    // ВАЖНО: CIDR-записи в GET отдаются как {cidrBlock: "0.0.0.0/0"} без ipAddress;
    // одиночные IP — и ipAddress, и cidrBlock ("x.x.x.x/32"). Сравниваем по обоим полям.
    const list = await atlasRequest('GET', `/groups/${group.id}/accessList`);
    const entries = (list && list.results) || [];
    console.log('Текущие записи Network Access:');
    for (const entry of entries) {
      console.log(`  - ${entry.cidrBlock || entry.ipAddress} (${entry.comment || 'без комментария'})`);
    }

    const existing = entries.find((e) => e.cidrBlock === args.ip || e.ipAddress === args.ip);
    if (existing) {
      console.log(`✅ IP ${args.ip} уже в allowlist — изменение не требуется (идемпотентно).`);
      return;
    }

    // 3. Добавляем новую запись.
    // ВАЖНО: POST /groups/{gid}/accessList принимает тело-МАССИВ записей
    // ([{ipAddress, comment}, ...]), а не объект {entry: {...}} — иначе 400 INVALID_JSON.
    console.log(`Добавляю ${args.ip} в Network Access…`);
    const created = await atlasRequest('POST', `/groups/${group.id}/accessList`, [
      {
        ipAddress: args.ip,
        comment: 'wishlist-bot: доступ с Render и локальных машин'
      }
    ]);
    const entry = Array.isArray(created) ? created[0] : created;
    console.log('✅ Запись создана:');
    console.log(`  IP: ${entry.cidrBlock || entry.ipAddress || args.ip}`);
    console.log(`  Comment: ${entry.comment || ''}`);
    console.log('Изменение вступит в силу в течение 1–2 минут.');
  } catch (err) {
    console.error('❌ Ошибка Atlas API:', err.message);
    process.exit(1);
  }
}

main();
