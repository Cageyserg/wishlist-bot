#!/usr/bin/env node
/**
 * Деплой wishlist-bot на Render через API (https://api.render.com/v1).
 *
 * Использование:
 *   node scripts/deploy-render.js --repo https://github.com/<user>/<repo> [--name wishlist-bot] [--branch main]
 *
 * - Ключ API берётся из RENDER_API_KEY (.env).
 * - Env-переменные бота берутся из .env и отправляются в сервис.
 * - Если сервис с таким именем уже существует — ничего не создаётся,
 *   выводится его URL (идемпотентность).
 * - Секреты не логируются: печатаются только имена переменных.
 *
 * Результат (id/имя/URL сервиса) сохраняется в .deploy-output.json,
 * его читает scripts/setup-uptimerobot.js.
 */
require('dotenv').config();

const fs = require('fs');
const path = require('path');

const API_BASE = 'https://api.render.com/v1';
const OUTPUT_FILE = path.join(__dirname, '..', '.deploy-output.json');

// Env-переменные, которые передаём в сервис (значения из .env)
const ENV_KEYS = [
  'BOT_TOKEN',
  'MONGODB_URI',
  'MONGO_USER',
  'MONGO_PASS',
  'MONGO_PRIVATE_KEY',
  'MONGO_PUBLIC_KEY',
  'MINI_APP_URL'
];

function parseArgs(argv) {
  const args = { name: 'wishlist-bot', branch: 'main' };
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    const value = argv[i + 1];
    if (key === '--repo') args.repo = value;
    else if (key === '--name') args.name = value;
    else if (key === '--branch') args.branch = value;
  }
  return args;
}

function headers() {
  return {
    Authorization: `Bearer ${process.env.RENDER_API_KEY}`,
    'Content-Type': 'application/json'
  };
}

/** Человекочитаемая ошибка Render API */
async function apiError(res) {
  let detail = '';
  try {
    const data = await res.json();
    detail = JSON.stringify(data, null, 2);
  } catch (e) {
    detail = await res.text().catch(() => '');
  }
  return `Render API ${res.status} ${res.statusText}: ${detail}`;
}

/**
 * Возвращает ID воркспейса (ownerId) — обязателен при создании сервиса.
 * Новый API Render: GET /v1/owners → [{ owner: { id, name, type } }].
 */
async function getOwnerId() {
  const res = await fetch(`${API_BASE}/owners`, { headers: headers() });
  if (!res.ok) throw new Error(await apiError(res));
  const owners = await res.json();
  const first = Array.isArray(owners) ? owners[0] : null;
  const id = first && (first.owner ? first.owner.id : first.id);
  if (!id) throw new Error('GET /v1/owners не вернул ни одного воркспейса — проверьте RENDER_API_KEY.');
  return id;
}

/** Ищет сервис по имени в списке сервисов аккаунта */
async function findServiceByName(name) {
  const res = await fetch(`${API_BASE}/services?limit=100`, { headers: headers() });
  if (!res.ok) {
    throw new Error(await apiError(res));
  }
  const services = await res.json(); // массив { service: {...} } или [{...}]
  const list = Array.isArray(services) ? services : [];
  for (const entry of list) {
    const svc = entry.service || entry;
    if (svc && svc.name === name) return svc;
  }
  return null;
}

/**
 * Создаёт Web Service по новой схеме Render API (POST /v1/services):
 * верхний уровень: type/name/ownerId/repo/branch/envVars/autoDeployTrigger,
 * конфигурация рантайма — во вложенном serviceDetails (webServiceDetailsPOST).
 * План free задаётся в serviceDetails.plan.
 */
async function createService({ name, repo, branch }) {
  const envVars = ENV_KEYS
    .filter((key) => process.env[key])
    .map((key) => ({ key, value: process.env[key] }));

  if (envVars.length === 0) {
    throw new Error('В .env нет ни одной передаваемой переменной (BOT_TOKEN и др.) — проверьте файл.');
  }

  const ownerId = await getOwnerId();
  console.log(`Воркспейс (ownerId): ${ownerId}`);

  const body = {
    type: 'web_service',
    name,
    ownerId,
    repo,
    branch,
    envVars,
    autoDeployTrigger: 'commit',
    serviceDetails: {
      runtime: 'node',
      plan: 'free',
      // Команды сборки/запуска для нативного Node-рантайма
      envSpecificDetails: {
        buildCommand: 'npm install',
        startCommand: 'npm start'
      }
    }
  };

  console.log(`Создаю Web Service "${name}" на Render…`);
  console.log(`Репозиторий: ${repo} (ветка ${branch})`);
  console.log(`Env-переменные: ${envVars.map((v) => v.key).join(', ')} (значения скрыты)`);

  const res = await fetch(`${API_BASE}/services`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify(body)
  });

  if (!res.ok) {
    const msg = await apiError(res);
    // Если API не принимает plan=free — повторяем без него (план по умолчанию)
    if (res.status === 400 && /plan/i.test(msg)) {
      console.warn('Render отклонил plan=free — повторяю запрос с планом по умолчанию…');
      delete body.serviceDetails.plan;
      const retry = await fetch(`${API_BASE}/services`, {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify(body)
      });
      if (!retry.ok) throw new Error(await apiError(retry));
      return retry.json();
    }
    throw new Error(msg);
  }
  return res.json();
}

/**
 * URL сервиса: API отдаёт поле slug (например "wishlist-bot-rjzj");
 * поле url появляется только после первого успешного деплоя.
 */
function serviceUrlFor(service, name) {
  if (service.url) return service.url;
  if (service.slug) return `https://${service.slug}.onrender.com`;
  return `https://${name}.onrender.com`;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (!process.env.RENDER_API_KEY) {
    console.error('Ошибка: RENDER_API_KEY не задан в .env');
    process.exit(1);
  }
  if (!args.repo) {
    console.error(
      'Ошибка: укажите GitHub-репозиторий: --repo https://github.com/<user>/<repo>\n' +
      'Создайте пустой репозиторий на GitHub, загрузите туда код wishlist-bot и повторите запуск.'
    );
    process.exit(1);
  }

  try {
    // Идемпотентность: если сервис уже есть — не создаём дубликат
    const existing = await findServiceByName(args.name);
    if (existing) {
      console.log(`Сервис "${args.name}" уже существует (id: ${existing.id}).`);
      const url = serviceUrlFor(existing, args.name);
      console.log(`URL: ${url}`);
      fs.writeFileSync(OUTPUT_FILE, JSON.stringify({
        serviceId: existing.id,
        name: existing.name,
        serviceUrl: url
      }, null, 2));
      console.log(`Результат сохранён в ${OUTPUT_FILE}`);
      return;
    }

    // Новый API возвращает 201 как { service: {...}, deploy: {...} }
    const created = await createService(args);
    const service = created.service || created;
    const serviceUrl = serviceUrlFor(service, args.name);

    console.log('✅ Web Service создан!');
    console.log(`Имя: ${service.name} (id: ${service.id})`);
    console.log(`URL: ${serviceUrl}`);
    console.log('Первый деплой может занять несколько минут.');
    console.log('ВАЖНО: добавьте IP Render в Atlas → Network Access (см. README.md),');
    console.log('иначе MongoDB отклонит соединение с Render.');

    fs.writeFileSync(OUTPUT_FILE, JSON.stringify({
      serviceId: service.id,
      name: service.name,
      serviceUrl
    }, null, 2));
    console.log(`Результат сохранён в ${OUTPUT_FILE}`);
    console.log('Далее: node scripts/setup-uptimerobot.js');
  } catch (err) {
    console.error('❌ Ошибка деплоя:', err.message);
    process.exit(1);
  }
}

main();
