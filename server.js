const express = require('express');
const app = express();
const port = process.env.PORT || 3001;

app.use(express.json());
app.use(express.static(__dirname));

// Кэш по хостам: host -> { ts, data }
const cache = new Map();
const CACHE_MS = 4000;

// ===== Классификация компонента =====
// hwId — поле HardwareId из LibreHardwareMonitor ("/intelcpu/0", "/nic/...");
// у OpenHardwareMonitor его нет, тогда классифицируем по имени.
function classifyComponent(name, hwId) {
    if (hwId) {
        const h = String(hwId).toLowerCase();
        if (/^\/(intelcpu|amdcpu|cpu)\b/.test(h)) return 'cpu';
        if (/^\/(nvidia|amd|atigpu|gpu)\b/.test(h)) return 'gpu';
        if (/^\/(ram|vram|memory)\b/.test(h)) return 'memory';
        if (/^\/(hdd|ssd|nvme|storage)\b/.test(h)) return 'disk';
        if (/^\/motherboard\b/.test(h)) return 'motherboard';
        if (/^\/nic\b/.test(h)) return 'network';
    }
    if (!name) return 'other';
    if (/ryzen|intel|core i\d|core ultra|athlon|xeon|threadripper|epyc|\bcpu\b/i.test(name)) return 'cpu';
    if (/memory|ram/i.test(name)) return 'memory';
    if (/radeon|geforce|nvidia|graphics|\bgpu\b|arc a\d/i.test(name)) return 'gpu';
    if (/hard disk|wdc|wd\d|wuh|seagate|toshiba|ssd|nvme|\(.*gb\)|\(.*tb\)/i.test(name)) return 'disk';
    if (/asrock|asus|gigabyte|msi|motherboard|nuvoton|\bite\b|super ?io/i.test(name)) return 'motherboard';
    if (/ethernet|\bnic\b|\braid\b|hba/i.test(name)) return 'network';
    return 'other';
}

// ===== Группа -> тип сенсора (fallback, если у узла нет поля Type) =====
function groupToType(group, unit) {
    const g = (group || '').toLowerCase();
    if (g.includes('temperature')) return 'temperature';
    if (g.includes('load')) return 'load';
    if (g.includes('fan') && !g.includes('control')) return 'fan';
    if (g.includes('control')) return 'control';
    if (g.includes('power')) return 'power';
    if (g.includes('clock')) return 'clock';
    if (g.includes('voltage')) return 'voltage';
    if (g.includes('data')) return 'data';
    if (g.includes('throughput') || g.includes('network')) return 'throughput';
    if (g.includes('factor')) return unit === '%' ? 'load' : 'factor';
    return 'other';
}

// ===== Поле Type (LibreHardwareMonitor / OpenHardwareMonitor) -> тип сенсора =====
const TYPE_MAP = {
    temperature: 'temperature',
    load: 'load',
    fan: 'fan',
    control: 'control',
    power: 'power',
    clock: 'clock',
    voltage: 'voltage',
    data: 'data',
    smalldata: 'data',
    throughput: 'throughput',
    level: 'control',
    current: 'other',
    timespan: 'other'
};

function resolveType(node, group, unit) {
    const t = (node && node.Type ? String(node.Type) : '').toLowerCase();
    if (t) {
        if (t === 'factor') return unit === '%' ? 'load' : 'factor';
        if (TYPE_MAP[t]) return TYPE_MAP[t];
    }
    return groupToType(group, unit);
}

// ===== Парсинг строки значения: "46,8 °C" -> { value:46.8, unit:"°C" } =====
// Понимает оба формата: "46.8 °C" (en), "46,8 °C" (ru), "1.234,56 MB" (тысячи + запятая)
function parseValue(str) {
    if (str === null || str === undefined) return null;
    let s = String(str).trim();
    if (!s || s === '-' || s === '—' || s === 'N/A') return null;
    s = s.replace(/[\s\u00A0\u202F]/g, ''); // убрать пробелы-разделители тысяч

    const hasComma = s.includes(',');
    const hasDot = s.includes('.');
    if (hasComma && hasDot) {
        // последний разделитель — десятичный
        s = s.lastIndexOf(',') > s.lastIndexOf('.')
            ? s.replace(/\./g, '').replace(',', '.')
            : s.replace(/,/g, '');
    } else if (hasComma && /,\d{3}(,\d{3})+/.test(s)) {
        // несколько запятых — разделители тысяч ("1,234,567")
        s = s.replace(/,/g, '');
    } else if (hasComma) {
        // одна запятая — десятичная часть ("11,874 V" = 11.874)
        s = s.replace(',', '.');
    }

    const m = s.match(/^(-?\d+(?:\.\d+)?)(.*)$/);
    if (!m) return null;
    const value = parseFloat(m[1]);
    if (isNaN(value)) return null;
    return { value, unit: (m[2] || '').trim() };
}

// ===== Обход дерева датчиков (OHM / LHM) =====
function walk(node, stack, out, hwId) {
    const texts = [...stack, node.Text];
    // «Первый» HardwareId в цепочке: LHM вкладывает суб-узлы (IPMI /lpc/...)
    // внутрь motherboard — классифицируем по верхнему аппаратному узлу.
    const curHw = hwId || node.HardwareId || '';
    if (node.Children && node.Children.length > 0) {
        for (const c of node.Children) walk(c, texts, out, curHw);
        return;
    }
    if (node.Value === undefined || node.Value === '') return;

    const parsed = parseValue(node.Value);
    if (!parsed) return;

    const name = (texts[texts.length - 1] || '').trim();
    const group = (texts[texts.length - 2] || '').trim();
    // Component — третий уровень: [Sensor, Machine, Component, ...]
    const component = (texts[2] || texts[1] || 'System').trim();
    // Fallback: путь SensorId у LHM ("/intelcpu/0/power/0" -> "/intelcpu/0")
    const sensorHw = curHw || ((node.SensorId || node.Identifier) ? String(node.SensorId || node.Identifier).split('/').slice(0, 3).join('/') : '');

    out.push({
        component,
        componentType: classifyComponent(component, sensorHw),
        group,
        name,
        value: parsed.value,
        unit: parsed.unit,
        type: resolveType(node, group, parsed.unit),
        hwId: sensorHw
    });
}

// ===== Запрос и парсинг data.json (OpenHardwareMonitor / LibreHardwareMonitor) =====
async function fetchSensors(host) {
    const url = `http://${host}/data.json`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
        const res = await fetch(url, { signal: controller.signal });
        if (!res.ok) throw new Error(`HTTP ${res.status} от ${host}`);
        const json = await res.json();
        const sensors = [];
        walk(json, [], sensors);
        // Стабильный id: два диска одной модели / повторяющиеся имена не сливаются
        const seen = new Map();
        sensors.forEach(s => {
            const base = [s.hwId, s.group, s.name].filter(Boolean).join('|');
            const n = (seen.get(base) || 0) + 1;
            seen.set(base, n);
            s.id = n > 1 ? `${base}#${n}` : base;
        });
        return sensors;
    } finally {
        clearTimeout(timer);
    }
}

// ===== API: датчики с указанного хоста =====
app.get('/api/sensors', async (req, res) => {
    const host = (req.query.host || '127.0.0.1:8085').toString();
    if (!/^[\w.\-:]+$/.test(host)) {
        return res.status(400).json({ error: 'Некорректный адрес хоста' });
    }

    const now = Date.now();
    const cached = cache.get(host);
    if (cached && now - cached.ts < CACHE_MS) {
        return res.json({ host, ...cached.data, cached: true });
    }

    try {
        const sensors = await fetchSensors(host);
        const data = { sensors, timestamp: new Date().toISOString() };
        cache.set(host, { ts: now, data });
        res.json({ host, ...data, cached: false });
    } catch (e) {
        res.status(502).json({
            host,
            error: `Не удалось получить данные с ${host}: ${e.message}`
        });
    }
});

// ===== Проверка доступности хоста =====
app.get('/api/ping', async (req, res) => {
    const host = (req.query.host || '').toString();
    if (!/^[\w.\-:]+$/.test(host)) return res.status(400).json({ ok: false, error: 'bad host' });
    try {
        const sensors = await fetchSensors(host);
        res.json({ ok: true, count: sensors.length });
    } catch (e) {
        res.json({ ok: false, error: e.message });
    }
});

app.get('/', (req, res) => {
    res.sendFile('index.html', { root: __dirname });
});

app.listen(port, () => {
    console.log(`Дашборд мониторинга: http://localhost:${port}`);
    console.log('Источник данных: веб-сервер OpenHardwareMonitor / LibreHardwareMonitor (/data.json)');
});