[README.md](https://github.com/user-attachments/files/35983925/README.md)
# Server Monitoring Dashboard

Дашборд мониторинга серверов поверх веб-сервера аппаратных мониторов.

## Поддерживаемые источники данных

- **LibreHardwareMonitor** (LHM)
- **OpenHardwareMonitor** (OHM)

Оба монитора отдают одинаковый формат `GET http://<host>:<port>/data.json`,
парсер общий — формат определяется автоматически, отдельной настройки нет.

### Что нужно на целевом сервере

1. Запущенный LibreHardwareMonitor (или OpenHardwareMonitor) **от имени администратора**.
2. Включённый `Options → Remote Web Server` (порт по умолчанию **8085**).
3. Доступность порта с машины дашборда (фаервол).

Проверка: `http://<host>:8085/data.json` должен вернуть JSON.

## Запуск

```bat
start.bat
```

или

```bash
node server.js
```

- Дашборд: **http://localhost:3001**
- Порт меняется переменной окружения `PORT`.

## API

| Эндпоинт | Описание |
|---|---|
| `GET /api/sensors?host=IP:PORT` | Список датчиков с хоста (кэш 4 с) |
| `GET /api/ping?host=IP:PORT` | Проверка доступности хоста |

Ответ датчика: `component`, `componentType` (cpu/gpu/memory/disk/motherboard/network/other),
`group`, `name`, `value`, `unit`, `type`
(temperature/load/fan/control/power/clock/voltage/data/throughput/factor).

## Возможности дашборда

- Плитки серверов с статусом (ОК / НАГРЕВ / КРИТ. / ОФЛАЙН), температурой CPU,
  загрузкой CPU/RAM, спарклайном истории.
- **Группы серверов** (до 5) — своя сетка колонок у каждой группы,
  глобальная сетка для серверов без группы.
- Drag&drop: перетаскивание плиток в группы, переупорядочивание групп и плиток.
- Настройка видимости датчиков по каждому серверу + копирование шаблона на все серверы.
- Экспорт/импорт настроек в JSON (хранение — `localStorage`).

## Файлы

- `index.html` — весь фронтенд
- `server.js` — Express-бэкенд, прокси и парс `data.json`
- `start.bat` — запуск
