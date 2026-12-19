#!/usr/bin/env node
/**
 * Создание монитора UptimeRobot через API v2.
 *
 * Использование:
 *   node scripts/setup-uptimerobot.js [--url https://<service>.onrender.com]
 *
 * - Без --url URL берётся из .deploy-output.json (создан scripts/deploy-render.js).
 * - Монитор пингует <url>/ping каждые 300 секунд (5 минут) — free-план Render
 *   засыпает при бездействии, пинг держит сервис активным.
 * - API-ключ берётся из UPTIMEROBOT_API_KEY (.env) и не логируется.
 * - Если монитор с таким URL уже существует — создаётся не будет.
 */
require('dotenv').config();

const fs = require('fs');
const path = require('path');

const API_BASE = 'https://api.uptimerobot.com/v2';
const OUTPUT_FILE = path.join(__dirname, '..', '.deploy-output.json');
const MONITOR_INTERVAL_SECONDS = 300; // 5 минут

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (argv[i] === '--url') args.url = argv[i + 1];
  }
  return args;
}

/** Читаем URL сервиса из .deploy-output.json */
function readServiceUrl() {
  if (!fs.existsSync(OUTPUT_FILE)) {
    throw new Error(
      `Файл ${OUTPUT_FILE} не найден. Сначала выполните: node scripts/deploy-render.js\n` +
      'или передайте URL вручную: node scripts/setup-uptimerobot.js --url https://<service>.onrender.com'
    );
  }
  const data = JSON.parse(fs.readFileSync(OUTPUT_FILE, 'utf8'));
  if (!data.serviceUrl) {
    throw new Error('В .deploy-output.json нет поля serviceUrl.');
  }
  return data.serviceUrl;
}

async function apiRequest(endpoint, body) {
  const res = await fetch(`${API_BASE}/${endpoint}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-cache'
    },
    body: JSON.stringify(body)
  });
  let data;
  try {
    data = await res.json();
  } catch (e) {
    throw new Error(`UptimeRobot API ${res.status}: некорректный ответ сервера`);
  }
  if (!res.ok) {
    throw new Error(`UptimeRobot API ${res.status} ${res.statusText}: ${JSON.stringify(data)}`);
  }
  if (data.stat === 'fail') {
    const err = data.error || {};
    throw new Error(`UptimeRobot API ошибка: ${err.type || 'unknown'} — ${err.message || JSON.stringify(data)}`);
  }
  return data;
}

/** Проверка: нет ли уже монитора с таким URL */
async function findExistingMonitor(apiKey, url) {
  try {
    const data = await apiRequest('getMonitors', {
      api_key: apiKey,
      logs: 0
    });
    const monitors = (data.monitors || []).filter((m) => m.url === url);
    return monitors.length > 0 ? monitors[0] : null;
  } catch (e) {
    // Не критично: если не удалось проверить — просто создадим монитор
    console.warn(`Не удалось проверить существующие мониторы: ${e.message}`);
    return null;
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const apiKey = process.env.UPTIMEROBOT_API_KEY;

  if (!apiKey) {
    console.error('Ошибка: UPTIMEROBOT_API_KEY не задан в .env');
    process.exit(1);
  }

  let baseServiceUrl;
  try {
    baseServiceUrl = args.url || readServiceUrl();
  } catch (err) {
    console.error('❌ ' + err.message);
    process.exit(1);
    return;
  }

  const pingUrl = `${baseServiceUrl.replace(/\/$/, '')}/ping`;

  try {
    const existing = await findExistingMonitor(apiKey, pingUrl);
    if (existing) {
      console.log(`Монитор для ${pingUrl} уже существует (id: ${existing.id}). Ничего не создаю.`);
      return;
    }

    console.log(`Создаю монитор UptimeRobot: ${pingUrl} (интервал ${MONITOR_INTERVAL_SECONDS} сек)…`);
    const data = await apiRequest('newMonitor', {
      api_key: apiKey,
      url: pingUrl,
      type: 1, // Monitor type: Uptime Monitoring
      friendly_name: 'Wishlist bot keep-alive',
      monitoringInterval: MONITOR_INTERVAL_SECONDS
    });

    let monitor = data.monitor || {};
    // newMonitor не всегда возвращает полные поля — дочитываем монитор по URL
    if ((!monitor.url || monitor.status === undefined) && monitor.id) {
      try {
        const found = await findExistingMonitor(apiKey, pingUrl);
        if (found) monitor = found;
      } catch (e) {
        /* не критично: покажем что есть */
      }
    }
    const STATUS_NAMES = {
      0: 'ожидает первого пинга',
      1: 'аптайм',
      2: 'сейчас проверяется',
      8: 'медленно отвечает',
      9: 'недоступен'
    };
    const statusText =
      STATUS_NAMES[monitor.status] !== undefined
        ? STATUS_NAMES[monitor.status]
        : monitor.status === undefined
          ? 'неизвестно (проверьте в дашборде)'
          : String(monitor.status);
    console.log('✅ Монитор создан!');
    console.log(`ID: ${monitor.id}`);
    console.log(`URL: ${monitor.url || pingUrl}`);
    console.log(`Интервал: ${monitor.monitoringInterval || MONITOR_INTERVAL_SECONDS} секунд`);
    console.log(`Статус: ${statusText}`);
  } catch (err) {
    console.error('❌ Ошибка UptimeRobot API:', err.message);
    process.exit(1);
  }
}

main();
