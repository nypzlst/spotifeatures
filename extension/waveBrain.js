// NAME: SpotiFeatures Wave Brain
// AUTHOR: SpotiFeatures
// DESCRIPTION: «Супер-волна» — алгоритм подбора для «Моей волны»: карта вкуса, обучение на твоих реакциях, разнообразие.

// Чистая математика без обращений к Spotify: треки и сигналы приходят из myWave.js, поэтому всё проверяется
// тестами и симулятором (tools/wave-sim.js). Если файла нет, волна работает на обычном подборе.
//
// Оценка трека складывается из признаков (см. FEATURES), вес каждого — вероятностный: «сколько в среднем даёт и
// насколько я в этом уверен». Веса считаются по последним реакциям (байесовская логистическая регрессия), а при подборе
// вес берётся с разбросом по неуверенности (Thompson sampling): чего волна о тебе не знает, то она и пробует.
(function waveBrain() {
    "use strict";
    if (window.SFWaveBrain) return;

    const DAY_MS = 86400000;
    const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));

    // Признаки: стартовый вес, границы и насколько люди в нём расходятся (чем больше, тем быстрее вес уходит за твоими
    // реакциями). Границы не дают случайной серии перевернуть смысл признака: любимый артист никогда не станет минусом
    const FEATURES = [
        ["base", 0.4, -4, 4, 1.5],
        ["artist", 2.2, 0, 5, 0.8],      // любимый артист (минус артиста считается отдельно и обучением не гасится)
        ["circle", 0.7, 0, 2.5, 0.4],    // новый артист встречается в тех же радио, что и твои любимые
        ["consensus", 0.2, 0, 2, 0.3],   // трек советуют сразу несколько радио, и высоко в списке
        ["like", 0.5, 0, 2.5, 0.4],      // похож по жанрам и звуку на твои лайки
        ["react", 0.6, 0, 2.5, 0.5],     // как ты реагировал на похожую музыку: дослушивал или пропускал
        ["session", 0.5, 0, 2.5, 0.4],   // похож на то, что заходит прямо сейчас
        ["seed", 0.6, 0, 2.5, 0.4],      // пришёл от трека, чьё радио тебе обычно нравится
        ["loud", 0, -2, 2, 0.5],         // громче остальных: одному это плюс, другому минус
        ["fresh", -0.6, -2.5, 1.5, 0.6], // артист тебе незнаком
        ["related", -0.1, -1.5, 1, 0.3], // из радио похожего артиста
        ["genre", -0.3, -1.5, 1, 0.3],   // из жанрового плейлиста
    ];
    const SIZE = FEATURES.length;
    const INDEX = Object.fromEntries(FEATURES.map(([name], i) => [name, i]));
    // У каждого пресета своя память и своя доля места: активный «Рейв» не вытесняет «Чилл»
    const SAMPLES_MAX = { mood: 400, all: 800 };   // реакций, по которым считаются веса
    const OTHER_MOOD = 0.3;        // реакция из чужого настроения: подсказка на старте, а не вкус этого пресета
    const POINTS = 20;             // очков за единицу «логита» — в одной шкале с фильтрами волны
    const BOLDNESS = 0.4;          // доля неуверенности, которая идёт в пробы: больше — чаще мимо, меньше — волна замыкается
    const UNKNOWN_NEAR = 0.8;
    const SAMPLE_TRUST = 2;
    const RELATED_SHARE = 0.5;     // из мест для новых артистов — похожим на твоих
    const EXAMPLES_MAX = { mood: 300, all: 600 };
    const EXAMPLE_HALF_LIFE = 60;  // дней
    const SEEDS_MAX = 600;
    const TOP_NEIGHBOURS = 6;
    const SESSION_DECAY = 0.8;
    const SESSION_MAX = 10;
    const SESSION_GAP_MS = 3 * 3600 * 1000; // после перерыва настроение уже другое

    // Что значит реакция: y — понравилось ли, w — насколько это весомо, mood — как сильно меняет «прямо сейчас»
    const OUTCOMES = {
        finish: { y: 1, w: 1, mood: 1, keep: 0.6 },
        like: { y: 1, w: 2, mood: 1.5, keep: 2 },
        more: { y: 1, w: 2, mood: 2, keep: 2 },
        save: { y: 1, w: 2, mood: 1.5, keep: 2 }, // сохранил в плейлист
        middle: { y: 0, w: 0.5, mood: -0.4 },
        skip: { y: 0, w: 1, mood: -1, keep: -0.8 },
        dislike: { y: 0, w: 2, mood: -1.5, keep: -1.5 },
    };

    // ---- Похожесть треков ----
    // Числа звука: сырая громкость волны, а не место в списке (tr.energy пересчитывается для каждой подборки заново)
    function sound(tr) {
        const bpm = tr.bpm > 0 ? Math.log2(tr.bpm) : null;
        return [
            typeof tr.waveEnergy === "number" ? tr.waveEnergy : typeof tr.energy === "number" ? tr.energy : null,
            bpm === null ? null : bpm - Math.floor(bpm), // 87 и 174 BPM — одно и то же
            typeof tr.vocalShare === "number" ? tr.vocalShare : null,
            typeof tr.bassRatio === "number" ? tr.bassRatio : null,
        ];
    }
    const TEMPO_AT = 1;
    // Пространство считается по конкретной подборке: редкая метка говорит о треке больше, чем «pop» у каждого второго
    function buildSpace(tracks) {
        const df = new Map();
        let tagged = 0;
        for (const t of tracks) {
            if (!t.tags?.length) continue;
            tagged++;
            for (const name of new Set(t.tags.map((x) => x.text))) df.set(name, (df.get(name) || 0) + 1);
        }
        const rows = tracks.map(sound);
        const spread = [0, 1, 2, 3].map((k) => {
            const v = rows.map((r) => r[k]).filter((x) => x !== null);
            if (v.length < 3) return 1;
            const m = v.reduce((a, x) => a + x, 0) / v.length;
            return Math.max(k === TEMPO_AT ? 0.08 : 0.02, Math.sqrt(v.reduce((a, x) => a + (x - m) ** 2, 0) / v.length));
        });
        const cache = new Map();
        const ids = new Map();
        const idOf = (name) => ids.get(name) ?? ids.set(name, ids.size).get(name);
        // Метки трека — номера и веса, длина вектора приведена к 1: сравнение сводится к сложению нескольких чисел
        const vector = (tr) => {
            let v = cache.get(tr);
            if (v) return v;
            const tags = new Map();
            let norm = 0;
            for (const { text, weight } of tr.tags || []) {
                const x = Math.max(0.05, weight) * Math.log(1 + (tagged + 1) / ((df.get(text) || 0) + 1));
                if (x > (tags.get(text) || 0)) tags.set(text, x);
            }
            for (const x of tags.values()) norm += x * x;
            norm = Math.sqrt(norm);
            v = { ids: Array.from(tags.keys(), idOf), values: Array.from(tags.values(), (x) => x / norm), sound: sound(tr) };
            cache.set(tr, v);
            return v;
        };
        // Кандидатов под тысячу, примеров сотни: метки одного трека раскладываем по номерам и сравниваем со всеми разом
        let opened = null, slots = [];
        const open = (v) => {
            if (opened === v) return;
            if (opened) for (const id of opened.ids) slots[id] = 0;
            while (slots.length < ids.size) slots.push(0);
            v.ids.forEach((id, i) => { slots[id] = v.values[i]; });
            opened = v;
        };
        const unknownIsNull = tagged > tracks.length * 0.3;
        // 0 — ничего общего, 1 — то же самое, null — сравнить нечего
        const similarity = (a, b) => {
            const y = vector(b), x = vector(a);
            let sum = 0, known = 0;
            for (let k = 0; k < spread.length; k++) {
                if (x.sound[k] === null || y.sound[k] === null) continue;
                let d = Math.abs(x.sound[k] - y.sound[k]);
                if (k === TEMPO_AT) d = Math.min(d, 1 - d);
                sum += (d / spread[k]) ** 2;
                known++;
            }
            const close = known ? Math.exp(-sum / known / 2) : null;
            // Без меток судим только по звуку. Но если у остальных метки есть, то «не знаем» — это не «похож»
            if (!x.ids.length || !y.ids.length) return close === null || unknownIsNull ? null : close;
            open(x);
            let cos = 0;
            for (let i = 0; i < y.ids.length; i++) cos += y.values[i] * (slots[y.ids[i]] || 0);
            return close === null ? cos : 0.7 * cos + 0.3 * close;
        };
        return { similarity };
    }

    // Отклонение от среднего по подборке, −1…1: важно не «насколько похож», а «похож сильнее остальных»
    function standardize(values) {
        const known = values.filter((v) => v !== null);
        if (known.length < 2) return values.map(() => 0);
        const m = known.reduce((a, x) => a + x, 0) / known.length;
        const sd = Math.sqrt(known.reduce((a, x) => a + (x - m) ** 2, 0) / known.length);
        return values.map((v) => (v === null || sd < 1e-6 ? 0 : clamp((v - m) / sd / 2, -1, 1)));
    }

    // Близость к нескольким ближайшим примерам, а не к «среднему вкусу»: любишь и метал, и лоу-фай — это два
    // разных вкуса, а не что-то среднее между ними
    function closeness(tr, examples, similarity) {
        const best = [];
        let nearest = null, nearestSim = 0;
        for (const e of examples) {
            if (e.tr.uri === tr.uri) continue;
            const s = similarity(tr, e.tr);
            if (s === null) continue;
            const v = s * (0.6 + 0.4 * Math.min(2, e.w));
            if (s > nearestSim) { nearestSim = s; nearest = e.tr; }
            if (best.length < TOP_NEIGHBOURS) { best.push(v); best.sort((a, b) => a - b); }
            else if (v > best[0]) { best[0] = v; best.sort((a, b) => a - b); }
        }
        if (!best.length) return { value: null, nearest: null, sim: 0 };
        // Мало примеров — меньше доверия: делим всегда минимум на 3
        return { value: best.reduce((a, x) => a + x, 0) / Math.max(3, best.length), nearest, sim: nearestSim };
    }

    // Как реагировал на похожее: среднее по реакциям вокруг трека, ближние весят больше. Скипы бывают и у любимых
    // жанров, поэтому важна не близость к скипам, а чего рядом больше. −1…1; мало данных рядом — ближе к нулю
    const REACT_SHARPNESS = 4;
    const REACT_DOUBT = 0.6;
    function reaction(tr, reacts, average, similarity) {
        let sum = 0, total = REACT_DOUBT;
        for (const e of reacts) {
            if (e.tr.uri === tr.uri) continue;
            const s = similarity(tr, e.tr);
            if (!s) continue;
            const v = Math.pow(s, REACT_SHARPNESS) * Math.min(2, e.w);
            sum += v * (e.y - average);
            total += v;
        }
        return clamp(sum / total, -1, 1);
    }

    // Обратная матрица (Гаусс — Жордан). Матрица маленькая и всегда положительно определена: на диагонали стартовая уверенность
    function invert(M) {
        const n = M.length, A = M.map((r, i) => [...r, ...r.map((_, j) => (i === j ? 1 : 0))]);
        for (let i = 0; i < n; i++) {
            const q = A[i][i];
            for (let k = i; k < 2 * n; k++) A[i][k] /= q;
            for (let j = 0; j < n; j++) {
                const f = A[j][i];
                if (j !== i && f) for (let k = i; k < 2 * n; k++) A[j][k] -= f * A[i][k];
            }
        }
        return A.map((r) => r.slice(n));
    }

    function create({ now = () => Date.now(), random = () => Math.random() } = {}) {
        const gauss = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
        let samples, models, examples, seeds, session, seen, duel;
        function reset() {
            samples = [];         // реакции, по которым считаются веса: { x, y, w, ts, mood }
            models = new Map();   // настроение -> { weights, spread } — пересчитывается, когда понадобится
            examples = new Map(); // uri -> { y, mood, ts } — y: насколько понравилось (минус — нет)
            seeds = new Map();    // от чего оттолкнулись -> { good, bad, ts }
            session = [];         // последние реакции: { tr, s, mood, ts }
            seen = 0;
            duel = { super: [0, 0], classic: [0, 0] }; // понравилось / нет
        }
        reset();

        function dump() {
            const round = (x) => Number(x.toFixed(4));
            const last = (map, max) => Array.from(map.entries()).sort((a, b) => a[1].ts - b[1].ts).slice(-max);
            return {
                v: 2, seen, duel,
                features: FEATURES.map((f) => f[0]),
                samples: samples.map((e) => [e.x.map((v) => Number(v.toFixed(2))), e.y, e.w, e.ts, e.mood]),
                examples: last(examples, EXAMPLES_MAX.all).map(([u, e]) => [u, e.y, e.mood, e.ts]),
                seeds: last(seeds, SEEDS_MAX).map(([u, s]) => [u, round(s.good), round(s.bad), s.ts]),
            };
        }
        function restore(d) {
            reset();
            if (!d || (d.v !== 1 && d.v !== 2)) return;
            seen = Number(d.seen) || 0;
            for (const e of Object.keys(duel)) if (Array.isArray(d.duel?.[e]) && d.duel[e].every(Number.isFinite)) duel[e] = [d.duel[e][0] || 0, d.duel[e][1] || 0];
            // Признаки поменялись — старые реакции к ним не подходят; примеры и радио остаются
            const same = Array.isArray(d.features) && d.features.join() === FEATURES.map((f) => f[0]).join();
            for (const e of same && Array.isArray(d.samples) ? d.samples : []) {
                const [x, y, w, ts, mood] = Array.isArray(e) ? e : [];
                if (Array.isArray(x) && x.length === SIZE && x.every(Number.isFinite) && (y === 0 || y === 1) && w > 0 && Number.isFinite(ts)) samples.push({ x, y, w, ts, mood: String(mood || "mix") });
            }
            samples = samples.slice(-SAMPLES_MAX.all);
            for (const [u, y, mood, ts] of Array.isArray(d.examples) ? d.examples : []) {
                if (typeof u === "string" && Number.isFinite(y) && Number.isFinite(ts)) examples.set(u, { y, mood: String(mood || "mix"), ts });
            }
            for (const [u, good, bad, ts] of Array.isArray(d.seeds) ? d.seeds : []) {
                if (typeof u === "string" && Number.isFinite(good) && Number.isFinite(bad) && Number.isFinite(ts)) seeds.set(u, { good, bad, ts });
            }
        }

        // Кому пора уступить место: настроение, где записей больше своей доли, а если тесно всем — самое большое
        function crowded(list, max) {
            const count = new Map();
            for (const e of list) count.set(e.mood, (count.get(e.mood) || 0) + 1);
            const [mood, n] = Array.from(count).reduce((a, b) => (b[1] > a[1] ? b : a), ["", 0]);
            return n > max.mood || list.length > max.all ? mood : null;
        }
        // Радио, удачное для «Рейва», ничего не говорит о «Чилле»
        const general = (mood) => mood === "mix" || mood === "here"; // «Волна отсюда» — тоже весь твой вкус
        const sameMood = (a, b) => a === b || (general(a) && general(b));
        const seedKey = (key, mood) => (general(mood) ? key : `${mood}|${key}`);

        // ---- Обучение ----
        // Веса — самые правдоподобные при всех последних реакциях сразу (байесовская логистическая регрессия, метод
        // Ньютона). Признаки связаны: у любимого артиста и жанр любимый. Поэтому решаем для всех вместе, а не двигаем
        // каждый вес отдельно, иначе заслугу одного получили бы все. Волна сама ставит лучшее, и признаки у всех
        // сыгравших высокие; это берёт на себя base — общий уровень
        function fit(mood = "mix") {
            if (models.has(mood)) return models.get(mood);
            const ts = now();
            const used = samples.map((e) => ({ ...e, w: e.w * (sameMood(e.mood, mood) ? 1 : OTHER_MOOD) * Math.pow(0.5, Math.max(0, ts - e.ts) / DAY_MS / EXAMPLE_HALF_LIFE) }));
            const start = FEATURES.map((f) => f[1]), pull = FEATURES.map((f) => 1 / (f[4] * f[4]));
            let weights = start.slice(), spread = null;
            for (let step = 0; step < 12; step++) {
                const H = Array.from({ length: SIZE }, (_, a) => Array.from({ length: SIZE }, (_, b) => (a === b ? pull[a] : 0)));
                const g = weights.map((v, a) => -pull[a] * (v - start[a]));
                for (const { x, y, w } of used) {
                    const p = 1 / (1 + Math.exp(-x.reduce((sum, v, k) => sum + v * weights[k], 0)));
                    const h = w * Math.max(0.02, p * (1 - p)), e = w * (y - p);
                    for (let a = 0; a < SIZE; a++) {
                        if (!x[a]) continue;
                        g[a] += e * x[a];
                        for (let b = 0; b < SIZE; b++) H[a][b] += h * x[a] * x[b];
                    }
                }
                spread = invert(H);
                const move = spread.map((r) => clamp(r.reduce((sum, v, k) => sum + v * g[k], 0), -1, 1));
                weights = weights.map((v, k) => clamp(v + move[k], FEATURES[k][2], FEATURES[k][3]));
                if (Math.max(...move.map(Math.abs)) < 0.005) break;
            }
            const model = { weights, spread };
            models.set(mood, model);
            return model;
        }
        function learn(tr, kind, mood = "mix") {
            const o = OUTCOMES[kind];
            if (!o || !tr?.uri) return false;
            const ts = now();
            seen++;
            if (tr.engine && !tr.counted) { // «Сравнить вслепую»: один трек — один голос
                tr.counted = true;
                duel[tr.engine][o.y ? 0 : 1]++;
            }
            if (tr.brain?.x) {
                samples.push({ x: tr.brain.x.slice(), y: o.y, w: o.w, ts, mood });
                const full = crowded(samples, SAMPLES_MAX);
                if (full !== null) samples.splice(samples.findIndex((e) => e.mood === full), 1);
                models.clear();
            }
            for (const key of new Set((tr.from || []).map((f) => seedKey(f.key, mood)))) {
                const s = seedStats(key, ts);
                const share = o.w / (tr.from.length || 1);
                seeds.delete(key); // самые свежие — в конце, старые вытесняются
                seeds.set(key, { good: s.good + (o.y ? share : 0), bad: s.bad + (o.y ? 0 : share), ts });
                if (seeds.size > SEEDS_MAX) seeds.delete(seeds.keys().next().value);
            }
            if (o.keep) {
                const old = examples.get(tr.uri);
                // Прямой ответ важнее пропуска
                if (!(old && Math.abs(old.y) > 1 && Math.abs(o.keep) < 1)) {
                    examples.delete(tr.uri);
                    examples.set(tr.uri, { y: o.keep, mood, ts });
                    trimExamples(ts);
                }
            }
            session.push({ tr, s: o.mood, mood, ts });
            if (session.length > SESSION_MAX) session.shift();
            return true;
        }
        // Первыми забываем слабые и старые: сотня дослушанных треков не должна вытеснить «Больше такого»
        const exampleWeight = (e, ts) => Math.max(0.6, Math.abs(e.y)) * Math.pow(0.5, Math.max(0, ts - e.ts) / DAY_MS / EXAMPLE_HALF_LIFE);
        function trimExamples(ts) {
            for (let full; (full = crowded(Array.from(examples.values()), EXAMPLES_MAX)) !== null;) {
                let worst = null, least = Infinity;
                for (const [uri, e] of examples) { if (e.mood !== full) continue; const v = exampleWeight(e, ts); if (v < least) { least = v; worst = uri; } }
                examples.delete(worst);
            }
        }
        // Два пропуска подряд похожей музыки: настроение сменилось, и треки впереди пора пересобрать
        function sessionTurned(mood = "mix") {
            const last = session.filter((e) => e.mood === mood).slice(-3);
            const bad = last.filter((e) => e.s <= -1);
            if (bad.length < 2 || last[last.length - 1].s > -1) return false;
            if (bad.some((e) => !e.tr.tags?.length)) return false; // жанр неизвестен — по одному звуку не судим
            const pair = bad.slice(-2);
            if (pair.some((e) => e.told)) return false; // из-за этого пропуска уже перестраивали: каждый следующий — не повод
            const sim = buildSpace(last.map((e) => e.tr)).similarity(pair[1].tr, pair[0].tr);
            if (sim === null || sim < 0.45) return false;
            for (const e of pair) e.told = true;
            return true;
        }

        // ---- Отправные точки ----
        function seedStats(key, ts = now()) {
            const s = seeds.get(key);
            if (!s) return { good: 0, bad: 0 };
            const k = Math.pow(0.5, Math.max(0, ts - s.ts) / DAY_MS / EXAMPLE_HALF_LIFE);
            return { good: s.good * k, bad: s.bad * k };
        }
        function seedLuck(key, mood = "mix") { // −0.5…0.5: насколько хорошо заходило то, что пришло отсюда
            const s = seedStats(seedKey(key, mood));
            return (s.good + 2) / (s.good + s.bad + 4) - 0.5;
        }
        // Старт волны: из подходящих (меньше cost — лучше) берём разные по звучанию, чтобы охватить разные стороны вкуса
        function pickSeeds(list, count, taken = [], mood = "mix") {
            const { similarity } = buildSpace(list.map((x) => x.tr).concat(taken));
            const left = list.map(({ tr, cost }) => {
                const s = seedStats(seedKey(tr.uri, mood));
                const n = s.good + s.bad + 4;
                const mean = (s.good + 2) / n;
                return { tr, cost: cost - 8 * (mean + gauss() * Math.sqrt((mean * (1 - mean)) / (n + 1)) - 0.5) };
            });
            const out = [];
            const chosen = taken.slice();
            const artists = new Set(taken.map((t) => String(t.artists?.[0] || "").toLowerCase()));
            while (out.length < count && left.length) {
                let best = 0, bestCost = Infinity;
                left.forEach((x, i) => {
                    const near = chosen.reduce((m, t) => Math.max(m, similarity(x.tr, t) || 0), 0);
                    const again = artists.has(String(x.tr.artists?.[0] || "").toLowerCase()) ? 30 : 0;
                    const c = x.cost + 6 * near + again;
                    if (c < bestCost) { bestCost = c; best = i; }
                });
                const [x] = left.splice(best, 1);
                artists.add(String(x.tr.artists?.[0] || "").toLowerCase());
                chosen.push(x.tr);
                out.push(x.tr);
            }
            return out;
        }

        // ---- Оценка ----
        // items: { tr, points, artist, fresh } — points: попадание в твои фильтры и недавние повторы (не обучается),
        // artist: 0…1 любовь к артисту, circle: 0…1 — насколько его окружение твоё.
        // likes: { tr, w } — что нравится; reacts: { tr, y, w } — как реагировал, y от −1 до 1
        // sample: likes — это образец из «Похоже на…», а не вкус целиком: одного примера достаточно, и весит он больше
        function rank(items, { likes = [], reacts = [], mood = "mix", explore = 1, sample = false } = {}) {
            const ts = now();
            const { weights, spread } = fit(mood);
            const recent = session.filter((e) => e.mood === mood && ts - e.ts < SESSION_GAP_MS);
            const space = buildSpace([...items.map((x) => x.tr), ...likes.map((e) => e.tr), ...reacts.map((e) => e.tr), ...recent.map((e) => e.tr)]);
            const near = items.map(({ tr }) => closeness(tr, likes, space.similarity));
            const liked = likes.reduce((a, e) => a + Math.min(1, e.w), 0);
            const trust = sample ? SAMPLE_TRUST : liked / (liked + 6); // пара лайков — ещё не портрет
            const like = standardize(near.map((n) => n.value)).map((v) => v * trust);
            const reactWeight = reacts.reduce((a, e) => a + e.w, 0);
            const average = reactWeight ? reacts.reduce((a, e) => a + e.y * e.w, 0) / reactWeight : 0;
            // Круг — только про новых артистов: знакомого ты уже оценил сам, и окружение лишь спорило бы с этим
            const circles = standardize(items.map((x) => (x.fresh && typeof x.circle === "number" ? x.circle : null)));
            const loud = standardize(items.map(({ tr }) => sound(tr)[0]));
            const moods = items.map(() => 0);
            recent.forEach((e, k) => {
                const strength = e.s * Math.pow(SESSION_DECAY, recent.length - 1 - k);
                standardize(items.map(({ tr }) => space.similarity(tr, e.tr))).forEach((v, i) => { moods[i] += v * strength; });
            });
            const scored = items.map(({ tr, points, artist = 0, fresh = false, guest = false }, i) => {
                const from = tr.from || [];
                const x = new Array(FEATURES.length).fill(0);
                x[INDEX.base] = 1;
                x[INDEX.artist] = clamp(artist, 0, 1);
                x[INDEX.consensus] = from.length ? clamp(from.reduce((a, f) => a + 10 / (10 + f.rank), 0) - 0.6, -0.5, 1.5) : 0;
                x[INDEX.like] = like[i];
                x[INDEX.react] = reaction(tr, reacts, average, space.similarity);
                x[INDEX.circle] = circles[i];
                x[INDEX.session] = clamp(moods[i] / 2, -1.5, 1.5);
                x[INDEX.seed] = from.length ? 2 * from.reduce((a, f) => a + seedLuck(f.key, mood), 0) / from.length : 0;
                x[INDEX.loud] = loud[i];
                x[INDEX.fresh] = fresh ? 1 : 0;
                x[INDEX.related] = tr.fromRelated ? 1 : 0;
                x[INDEX.genre] = tr.fromGenre ? 1 : 0;
                const mean = x.reduce((a, v, k) => a + v * weights[k], 0);
                let doubt = 0; // общий уровень (k = 0) на порядок не влияет
                for (let a = 1; a < SIZE; a++) if (x[a]) for (let b = 1; b < SIZE; b++) doubt += x[a] * x[b] * spread[a][b];
                doubt = Math.sqrt(Math.max(0, doubt));
                tr.brain = { x, why: explain(x, near[i], from, weights) };
                return { tr, fresh, guest, score: (points || 0) + POINTS * (mean + BOLDNESS * explore * doubt * gauss()) };
            });
            scored.sort((a, b) => b.score - a.score);
            return { scored, similarity: space.similarity };
        }
        function explain(x, near, from, weights) {
            const why = [];
            if (from.length >= 2) why.push([x[INDEX.consensus] * weights[INDEX.consensus], `совпало в ${from.length} радио`]);
            if (near.nearest?.name && near.sim >= 0.5) why.push([x[INDEX.like] * weights[INDEX.like], `похоже на «${near.nearest.name}»`]);
            if (x[INDEX.artist] > 0.2) why.push([x[INDEX.artist] * weights[INDEX.artist], "артист тебе нравится"]);
            why.push([x[INDEX.circle] * weights[INDEX.circle], "из круга твоих артистов"]);
            why.push([x[INDEX.react] * weights[INDEX.react], "похожее ты дослушиваешь"]);
            why.push([x[INDEX.session] * weights[INDEX.session], "в духе того, что заходит сейчас"]);
            why.push([x[INDEX.seed] * weights[INDEX.seed], "от трека, чьё радио тебе заходит"]);
            why.push([x[INDEX.loud] * weights[INDEX.loud], x[INDEX.loud] > 0 ? "ты любишь погромче" : "ты любишь потише"]);
            const best = why.filter(([v]) => v > 0.12).sort((a, b) => b[0] - a[0]).slice(0, 2).map(([, text]) => text);
            if (x[INDEX.fresh]) best.push("новый артист");
            return best.join(" · ") || "проба: узнаю твой вкус";
        }

        // ---- Подборка целиком ----
        // Лучший трек сам по себе — не всегда лучший следующий: похожее на уже выбранное теряет очки (MMR), а
        // новым артистам отдана постоянная доля мест share, и часть этих мест — из радио похожих артистов: сами они
        // проигрывают радио от твоих треков, а круг расширяют именно они. Разбирается верх списка, остальное — по рейтингу
        // guests (пресеты): гости — артисты из твоих лайков, которые в этом пресете ещё не проверены. Их не больше этой доли
        function compose({ scored, similarity }, { count = 60, share = 0, edge = 20, recent = [], diversity = 22, guests = 1, guestRoom = 0 } = {}) {
            const size = Math.max(120, count * 3);
            // Верх списка могут целиком занять знакомые — новых добираем снизу, иначе их доля пропадёт
            const below = share > 0 ? scored.slice(size).filter((x) => x.fresh) : [];
            const far = Array.from(new Set([...below.slice(0, count), ...below.filter((x) => x.tr.fromRelated).slice(0, count)]));
            const head = scored.slice(0, size).concat(far).map((x) => ({ ...x, near: 0 }));
            const inFar = new Set(far);
            const tail = scored.slice(size).filter((x) => !inFar.has(x));
            // Похожесть неизвестна (нет меток) — считаем обычной: иначе треки, о которых ничего не известно, выглядели бы
            // самыми разнообразными и вытесняли те, что точно подходят под фильтр
            const push = (tr) => { for (const x of head) x.near = Math.max(x.near * 0.93, similarity(x.tr, tr) ?? UNKNOWN_NEAR); };
            recent.forEach(push);
            const lastArtists = recent.slice(-3).map((t) => String(t.artists?.[0] || "").toLowerCase());
            const value = (x) => x.score - diversity * x.near - (lastArtists.includes(String(x.tr.artists?.[0] || "").toLowerCase()) ? 18 : 0);
            const top = (fresh, related = false) => head.reduce((best, x) => {
                if (x.used || Boolean(x.fresh) !== fresh || (related && !x.tr.fromRelated) || (x.guest && dueGuest < 0.999)) return best;
                const v = value(x);
                return !best || v > best.v ? { x, v } : best;
            }, null);
            const out = [];
            let due = 0, dueRelated = 0, dueGuest = clamp(guestRoom - guests, 0, 1);
            while (out.length < Math.min(count, head.length)) {
                dueGuest = Math.min(1, dueGuest + guests);
                const a = top(true), b = top(false);
                if (!a && !b) break; // остались одни гости
                due += share;
                const takeNew = a && (!b || (share > 0 ? due > 0.999 || a.v > b.v + edge : a.v > b.v));
                if (takeNew && share > 0) due = Math.max(0, due - 1);
                if (takeNew) dueRelated += RELATED_SHARE;
                const wide = takeNew && share > 0 && dueRelated > 0.999 ? top(true, true) : null;
                const { x } = wide || (takeNew ? a : b);
                if (x.fresh && x.tr.fromRelated) dueRelated = Math.max(0, dueRelated - 1);
                if (x.guest) dueGuest = 0;
                x.used = true;
                out.push(x.tr);
                push(x.tr);
                lastArtists.push(String(x.tr.artists?.[0] || "").toLowerCase());
                if (lastArtists.length > 3) lastArtists.shift();
            }
            const rest = head.filter((x) => !x.used).concat(tail);
            return out.concat((guests < 1 ? rest.filter((x) => !x.guest).concat(rest.filter((x) => x.guest)) : rest).map((x) => x.tr));
        }

        // Порядок внутри порции: плавные переходы по громкости и темпу, один артист не идёт подряд
        function sequence(list, prev = null) {
            if (list.length < 3) return list.slice();
            const { similarity } = buildSpace(prev ? [prev, ...list] : list);
            const artists = (t) => (t?.artists || []).map((a) => String(a).toLowerCase());
            const left = list.map((tr, i) => ({ tr, i }));
            const out = [];
            let last = prev;
            while (left.length) {
                let best = 0, bestCost = Infinity;
                left.forEach((x, k) => {
                    let cost = 0.12 * x.i; // сильные треки всё же ближе к началу
                    if (last) {
                        const step = typeof last.energy === "number" && typeof x.tr.energy === "number" ? Math.abs(last.energy - x.tr.energy) : 0.2;
                        cost += 2 * step + 0.5 * (1 - (similarity(last, x.tr) || 0));
                        if (artists(x.tr).some((a) => artists(last).includes(a))) cost += 10;
                    }
                    if (cost < bestCost) { bestCost = cost; best = k; }
                });
                last = left.splice(best, 1)[0].tr;
                out.push(last);
            }
            return out;
        }

        // Прямые ответы и пропуски из прошлых волн. Чужому настроению верим меньше: не подошло «Чиллу» — не значит плохое
        // own — только ответы этого пресета. В «Микс» находки пресетов приходят через плейлист, а тут весят мало
        function remembered(mood, { own = false } = {}) {
            const ts = now();
            return Array.from(examples.entries()).filter(([, e]) => !own || e.mood === mood).map(([uri, e]) => {
                const other = !sameMood(e.mood, mood) && e.mood !== "mix";
                return { uri, y: clamp(e.y, -1, 1), strong: Math.abs(e.y) > 1, w: exampleWeight(e, ts) * (other ? OTHER_MOOD : 1) };
            }).filter((e) => e.w >= 0.1);
        }
        // Что волна о тебе поняла: признаки, вес которых заметно ушёл от стартового
        function insights(mood = "mix") {
            const names = { artist: "любимые артисты", consensus: "совпадения в разных радио", circle: "круг твоих артистов", like: "похожее на лайки", react: "похожее на дослушанное", session: "настроение момента", seed: "проверенные отправные точки", loud: "громкость", fresh: "новые артисты", related: "радио похожих артистов", genre: "жанровые плейлисты" };
            const { weights } = fit(mood);
            return FEATURES.map(([name, start], i) => ({ name, label: names[name], change: weights[i] - start }))
                .filter((f) => f.label && Math.abs(f.change) >= 0.12).sort((a, b) => Math.abs(b.change) - Math.abs(a.change));
        }

        return {
            rank, compose, sequence, pickSeeds, learn, sessionTurned, remembered, insights, seedLuck, dump, restore, reset,
            get seen() { return seen; },
            get duel() { return duel; },
            weights: (mood) => Object.fromEntries(FEATURES.map(([name], i) => [name, fit(mood).weights[i]])),
        };
    }

    window.SFWaveBrain = { version: 1, create, buildSpace, FEATURES: FEATURES.map((f) => f[0]) };
})();
