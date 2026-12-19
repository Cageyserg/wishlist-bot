# Wishlist & Anonymous Messages — Telegram-бот

Бот для ведения вишлистов и приёма анонимных сообщений. Стек: **Node.js + Telegraf + MongoDB (Mongoose) + Express** (keep-alive эндпоинт). Деплой — **Render (Web Service, free)** + **UptimeRobot** (пинг каждые 5 минут).

## Структура проекта

```
wishlist-bot/
├── bot.js                    # точка входа: Express + Telegraf + MongoDB
├── package.json
├── .env                      # секреты (НЕ коммитится)
├── models/
│   ├── User.js               # пользователи Telegram
│   ├── WishlistItem.js       # элементы вишлиста
│   └── AnonymousMessage.js   # анонимные сообщения + треды ответов
├── src/
│   ├── keyboards.js          # inline-клавиатуры
│   ├── services/             # ensureUser, getMe, отрисовка сообщений
│   └── handlers/             # menu, wishlist (FSM), profile, anonymous, notifications
└── scripts/
    ├── deploy-render.js      # создание Web Service через Render API
    └── setup-uptimerobot.js  # создание монитора через UptimeRobot API
```

## Локальный запуск

1. Установите Node.js 18+ и зависимости:

   ```bash
   npm install
   ```

2. Проверьте `.env` (уже заполнен):

   | Переменная | Назначение |
   |---|---|
   | `BOT_TOKEN` | токен бота от @BotFather |
   | `MONGODB_URI` | строка подключения Atlas (Cluster0, база `uboesezk`) |
   | `MONGO_USER` / `MONGO_PASS` | пользователь/пароль БД |
   | `MONGO_PRIVATE_KEY` / `MONGO_PUBLIC_KEY` | служебные ключи проекта |
   | `RENDER_API_KEY` | ключ Render API для деплой-скрипта |
   | `UPTIMEROBOT_API_KEY` | ключ UptimeRobot API для монитора |

3. Запустите:

   ```bash
   npm start
   ```

   Бот подключится к Telegram и Atlas, Express поднимется на порту `10000` (`GET /ping` → `pong`).

## ⚠️ ОБЯЗАТЕЛЬНЫЙ шаг: Network Access в MongoDB Atlas

**Сейчас в allowlist Atlas только один IP: `159.195.124.250`.** С Render бот подключаться не сможет — Atlas отклонит соединение.

Перед деплоем:

1. Откройте [MongoDB Atlas](https://cloud.mongodb.com) → ваш кластер **Cluster0**.
2. Перейдите в **Network Access** (левое меню) → **Add IP Address**.
3. Выберите **Allow access from anywhere** и введите:

   ```
   0.0.0.0/0
   ```

   (либо конкретные IP Render, если они вам известны; для free-плана Render IP плавает, поэтому practic­нее `0.0.0.0/0` — доступ к БД дополнительно защищён логином/паролем из строки подключения).
4. **Confirm** / Save. Изменение применяется 1–2 минуты.

Без этого шага `bot.js` на Render упадёт с ошибкой подключения к MongoDB (`Server selection timed out` / `IP not whitelisted`).

## Деплой на Render — вручную через дашборд

1. Создайте репозиторий на GitHub и загрузите туда код (без `.env` и `node_modules` — они в `.gitignore`).
2. Войдите в [Render Dashboard](https://dashboard.render.com) → **New +** → **Web Service**.
3. Подключите GitHub-репозиторий `wishlist-bot`.
4. Настройки сервиса:
   - **Name**: `wishlist-bot` (или другое уникальное имя — по нему строится URL `<name>.onrender.com`);
   - **Region**: ближайший (например, Frankfurt);
   - **Branch**: `main`;
   - **Runtime**: Node;
   - **Build Command**: `npm install`;
   - **Start Command**: `npm start`;
   - **Instance Type**: **Free**.
5. В разделе **Environment Variables** добавьте все переменные из таблицы выше (BOT_TOKEN, MONGODB_URI, MONGO_USER, MONGO_PASS, MONGO_PRIVATE_KEY, MONGO_PUBLIC_KEY).
6. **Create Web Service**. Дождитесь первого деплоя (несколько минут).
7. Откройте `https://<name>.onrender.com/ping` — должен вернуться `pong`.

## Деплой на Render — через API (скрипт)

Скрипт `scripts/deploy-render.js` создаёт Web Service автоматически: привязывает GitHub-репозиторий, задаёт env-переменные из `.env` и free-план.

```bash
node scripts/deploy-render.js --repo https://github.com/<user>/<repo> [--name wishlist-bot] [--branch main]
```

- Ключ API берётся из `RENDER_API_KEY` (.env).
- Если сервис с таким именем уже существует — дубликат не создаётся, выводится его URL.
- Результат (id, имя, URL) сохраняется в `.deploy-output.json` — его использует скрипт UptimeRobot.
- Значения секретов не логируются, печатаются только имена переменных.
- Ошибки API выводятся с HTTP-статусом и телом ответа.

Вручную тот же запрос к API:

```bash
curl -X POST https://api.render.com/v1/services \
  -H "Authorization: Bearer ***}" \
  -H "Content-Type: application/json" \
  -d '{
    "type": "web_service",
    "name": "wishlist-bot",
    "repo": "https://github.com/<user>/<repo>",
    "branch": "main",
    "plan": "free",
    "envVars": [
      { "key": "BOT_TOKEN", "value": "***" },
      { "key": "MONGODB_URI", "value": "mongodb+srv://..." }
    ]
  }'
```

## Настройка UptimeRobot

Free-план Render засыпает при бездействии; UptimeRobot пингует `/ping` каждые 5 минут и держит сервис активным.

### Через API (скрипт)

```bash
node scripts/setup-uptimerobot.js
# или вручную:
node scripts/setup-uptimerobot.js --url https://<name>.onrender.com
```

Скрипт создаёт монитор типа **Uptime Monitoring** на URL `https://<name>.onrender.com/ping` с интервалом **300 секунд**. Ключ — из `UPTIMEROBOT_API_KEY` (.env), не логируется. Если монитор с таким URL уже есть — создаваться не будет.

### Вручную через дашборд

1. [UptimeRobot](https://uptimerobot.com) → **Add New Monitor**.
2. **Monitor Type**: Uptime Monitoring; **Friendly Name**: `Wishlist bot keep-alive`.
3. **URL (https)**: `https://<name>.onrender.com/ping`.
4. **Monitoring Interval**: 5 minutes.
5. **Create Monitor**.

## Проверка после деплоя

1. `https://<name>.onrender.com/ping` → `pong`.
2. В логах Render: «Подключение к MongoDB установлено», «Telegram-бот запущен».
3. Бот отвечает на `/start` и показывает главное меню.
4. В UptimeRobot монитор становится зелёным после первого пинга.

## Типичные проблемы

| Симптом | Причина / решение |
|---|---|
| `Server selection timed out` при старте на Render | Не добавлен IP в Atlas → Network Access (см. выше) |
| Render засыпает, бот «отваливается» | Монитор UptimeRobot не создан или URL неверный |
| `BOT_TOKEN не задан` | Не добавлены env-переменные в сервисе Render |
| Ошибка 401 от Render API | Неверный/отозванный `RENDER_API_KEY` |
