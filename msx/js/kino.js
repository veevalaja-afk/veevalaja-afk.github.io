/******************************************************************************
 * «Кинозал» для Media Station X — копия Android-приложения «Кинозал» (ES5).
 * Медиатека («видеопортал», как в OTT-Player): все запросы — POST JSON на адрес портала,
 * тело = {key, …поля запроса}. Адрес и ключ приходят только по коду: зашифрованный файл
 * msx/codes/<id>.txt (тот же формат, что у кодов IPTV Player; внутри {n, t:"portal", u, k}).
 * В приложении видно только название; новый код — только после удаления текущего.
 ******************************************************************************/
(function () {
    "use strict";

    var BASE = window.location.href.replace(/[?#].*$/, "").replace(/[^\/]*$/, "");
    var SELF = window.location.href.replace(/[?#].*$/, "");
    var KVIDEO = BASE + "kvideo.html";
    /** «Мультик» (mult.html) — тот же «Кинозал», но только мультфильмы: свой каталог, поиск, история и возраст. */
    var MULT = /\/mult[^\/]*\.html$/.test(SELF);
    var APP_NAME = MULT ? "Мультик" : "Кинозал", NS = MULT ? "mult." : "kino.";
    var BG = BASE + (MULT ? "img/mult-bg.png" : "img/bg.png");
    var LOGO = BASE + (MULT ? "img/mult-logo.png" : "img/kino-logo.png");
    var C = { card: "#262E42", panel: "rgba(22,29,46,0.92)", accent: "#E53935", bar: "#E53935", barBack: "#4A5470" };
    if (MULT) C = { card: "#2B3A73", panel: "rgba(24,32,74,0.92)", accent: "#FFB300", bar: "#FFB300", barBack: "#4A5AA0" };
    var CLOCK = "{ico:access-time} {now:time:hh:mm}";
    var PER_SCREEN = 60; // постеров на один экран (2 страницы ответа по 30), дальше — плитка «Ещё»

    function req(id) { return "request:interaction:" + id + "@" + SELF; }
    function act(action, data) { TVXInteractionPlugin.executeAction(action, data); }
    function info(t) { TVXInteractionPlugin.info(t); }
    function warn(t) { TVXInteractionPlugin.warn(t); }
    function ok(t) { TVXInteractionPlugin.success(t); }
    /** Фигурные скобки и «|» в MSX — служебные. */
    function esc(s) { return String(s == null ? "" : s).replace(/[{}]/g, "").replace(/\|/g, "/"); }
    function two(n) { return (n < 10 ? "0" : "") + n; }
    function time(s) {
        s = Math.max(0, Math.floor(s || 0));
        return s >= 3600 ? Math.floor(s / 3600) + ":" + two(Math.floor(s / 60) % 60) + ":" + two(s % 60) : Math.floor(s / 60) + ":" + two(s % 60);
    }
    function clone(o) { return JSON.parse(JSON.stringify(o)); }
    function merge(a, b) { var r = clone(a || {}), k; for (k in (b || {})) if (b.hasOwnProperty(k)) r[k] = b[k]; return r; }

    /* ----------------------------- Хранилище ------------------------------ */
    var Store = {
        get: function (k, def) { try { var v = localStorage.getItem(NS + k); return v == null ? def : JSON.parse(v); } catch (e) { return def; } },
        set: function (k, v) { try { localStorage.setItem(NS + k, JSON.stringify(v)); return true; } catch (e) { return false; } },
        del: function (k) { try { localStorage.removeItem(NS + k); } catch (e) { } }
    };
    function portal() { return Store.get("portal", null); }
    /** Позиция просмотра (пишет видеоплагин kvideo.js): {p: секунды или -1 = досмотрено, d: длительность}. */
    function pos(fid) { return Store.get("pos." + fid, null); }
    function progress(fid) {
        var x = pos(fid);
        if (!x) return null;
        if (x.p < 0) return 1;
        return x.d > 0 && x.p > 0 ? x.p / x.d : null;
    }
    function history() { return Store.get("history", []); }
    /** «Продолжить просмотр»: в «Мультике» — только то, что разрешено по возрасту. */
    function shownHistory() {
        var h = history(), out = [], i;
        if (!MULT) return h;
        for (i = 0; i < h.length; i++) if (Cat.allowed(h[i])) out.push(h[i]);
        return out;
    }
    function inHistory(fid) { var h = history(), i; for (i = 0; i < h.length; i++) if (h[i].fid === fid) return true; return false; }
    function addHistory(it) {
        var h = history(), out = [slim(it)], i;
        for (i = 0; i < h.length && out.length < 40; i++) if (h[i].fid !== it.fid) out.push(h[i]);
        Store.set("history", out);
    }
    /** Убрать из истории и сбросить отметки просмотра (свои и всех серий). */
    function removeHistory(fid) {
        var h = history(), out = [], i, eps = Store.get("eps." + fid, []);
        for (i = 0; i < h.length; i++) if (h[i].fid !== fid) out.push(h[i]);
        Store.set("history", out);
        for (i = 0; i < eps.length; i++) Store.del("pos." + eps[i]);
        Store.del("pos." + fid); Store.del("ep." + fid); Store.del("eps." + fid);
    }
    function slim(it) {
        return { type: it.type, title: it.title, img: it.img || "", fid: it.fid, year: it.year || 0, fhd: !!it.fhd, "4k": !!it["4k"], hdr: !!it.hdr, agelimit: it.agelimit || 0 };
    }

    /* ------------- Часы поверх видео (как в IPTV Player, рисует kvideo.js) ------------- */
    var CLOCK_POS = ["tl", "tr", "bl", "br"];
    var CLOCK_NAMES = { tl: "слева вверху", tr: "справа вверху", bl: "слева внизу", br: "справа внизу" };
    function clockOn() { return Store.get("clock", false) === true; }
    function clockPos() { var p = Store.get("clockpos", "tr"); return CLOCK_POS.indexOf(p) < 0 ? "tr" : p; }
    function clockParam() { return clockOn() ? "&clk=" + clockPos() : ""; }

    /* ------------------------ Код (как в IPTV Player) ---------------------- */
    var Code = (function () {
        var K = [0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
            0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
            0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
            0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
            0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
            0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
            0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
            0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2];
        var IV = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
        var W = new Array(64);
        function block(st, w) {
            var a = st[0], b = st[1], c = st[2], d = st[3], e = st[4], f = st[5], g = st[6], h = st[7], i, t1, t2, x, y;
            for (i = 0; i < 16; i++) W[i] = w[i] | 0;
            for (i = 16; i < 64; i++) {
                x = W[i - 15]; y = W[i - 2];
                W[i] = (((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3)) + W[i - 16] +
                    (((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10)) + W[i - 7] | 0;
            }
            for (i = 0; i < 64; i++) {
                t1 = h + (((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))) + ((e & f) ^ (~e & g)) + K[i] + W[i] | 0;
                t2 = (((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))) + ((a & b) ^ (a & c) ^ (b & c)) | 0;
                h = g; g = f; f = e; e = d + t1 | 0; d = c; c = b; b = a; a = t1 + t2 | 0;
            }
            st[0] = st[0] + a | 0; st[1] = st[1] + b | 0; st[2] = st[2] + c | 0; st[3] = st[3] + d | 0;
            st[4] = st[4] + e | 0; st[5] = st[5] + f | 0; st[6] = st[6] + g | 0; st[7] = st[7] + h | 0;
        }
        function sha(bytes, st0, pre) {
            var st = (st0 || IV).slice(), n = bytes.length, total = n + (pre || 0), len = ((n + 9 + 63) >> 6) << 6,
                w = new Array(16), i, j, p, v;
            for (p = 0; p < len; p += 64) {
                for (j = 0; j < 16; j++) {
                    v = 0;
                    for (i = 0; i < 4; i++) {
                        var k = p + j * 4 + i, byte = k < n ? bytes[k] : k === n ? 0x80 : 0;
                        v = (v << 8) | byte;
                    }
                    w[j] = v;
                }
                if (p + 64 === len) { w[14] = Math.floor(total / 0x20000000); w[15] = (total * 8) | 0; }
                block(st, w);
            }
            return st;
        }
        function wordsToBytes(st) {
            var out = [], i;
            for (i = 0; i < st.length; i++) out.push((st[i] >>> 24) & 255, (st[i] >>> 16) & 255, (st[i] >>> 8) & 255, st[i] & 255);
            return out;
        }
        function strBytes(s) { var b = [], i; s = unescape(encodeURIComponent(s)); for (i = 0; i < s.length; i++) b.push(s.charCodeAt(i)); return b; }
        function bw(b) { var w = [], i; for (i = 0; i < 16; i++) w.push((b[i * 4] << 24) | (b[i * 4 + 1] << 16) | (b[i * 4 + 2] << 8) | b[i * 4 + 3]); return w; }
        function pbkdf2(pass, salt, iter) {
            var key = pass.length > 64 ? wordsToBytes(sha(pass)) : pass, ip = [], op = [], i, j, u, t, inner, outer, wb = new Array(16);
            for (i = 0; i < 64; i++) { ip.push((key[i] || 0) ^ 0x36); op.push((key[i] || 0) ^ 0x5c); }
            inner = IV.slice(); block(inner, bw(ip)); outer = IV.slice(); block(outer, bw(op));
            u = sha(wordsToBytes(sha(salt.concat([0, 0, 0, 1]), inner, 64)), outer, 64);
            t = u.slice();
            for (i = 1; i < iter; i++) {
                for (j = 0; j < 8; j++) wb[j] = u[j];
                wb[8] = 0x80000000; wb[9] = wb[10] = wb[11] = wb[12] = wb[13] = wb[14] = 0; wb[15] = 768;
                var s1 = inner.slice(); block(s1, wb);
                for (j = 0; j < 8; j++) wb[j] = s1[j];
                var s2 = outer.slice(); block(s2, wb);
                u = s2;
                for (j = 0; j < 8; j++) t[j] ^= u[j];
            }
            return wordsToBytes(t);
        }
        function hex(b) { var s = "", i; for (i = 0; i < b.length; i++) s += (b[i] < 16 ? "0" : "") + b[i].toString(16); return s; }
        return {
            derive: function (code) {
                var dk = pbkdf2(strBytes(code), strBytes("veeiptv-code-v1"), 20000);
                return { id: hex(dk.slice(0, 16)), key: dk.slice(16) };
            },
            open: function (key, text) {
                var raw = atob(text.replace(/\s+/g, "")), nonce = [], pre = key.slice(), out = [], i, b, ks, n;
                for (i = 0; i < 16; i++) nonce.push(raw.charCodeAt(i));
                pre = pre.concat(nonce);
                n = raw.length - 16;
                for (b = 0; b * 32 < n; b++) {
                    ks = wordsToBytes(sha(pre.concat([(b >>> 24) & 255, (b >>> 16) & 255, (b >>> 8) & 255, b & 255])));
                    for (i = 0; i < 32 && b * 32 + i < n; i++) out.push(String.fromCharCode(raw.charCodeAt(16 + b * 32 + i) ^ ks[i]));
                }
                var plain = decodeURIComponent(escape(out.join("")));
                if (plain.substring(0, 4) !== "VEE1") throw new Error("код не подошёл");
                return JSON.parse(plain.substring(4));
            }
        };
    })();

    /* -------------------------------- Сеть -------------------------------- */
    function xhr(method, url, body, cb) {
        var done = false, x;
        function fin(err, text) { if (!done) { done = true; cb(err, text); } }
        try {
            x = new XMLHttpRequest();
            x.open(method, url, true);
            x.timeout = 30000;
            if (body != null) x.setRequestHeader("Content-Type", "application/json");
            x.onreadystatechange = function () {
                if (x.readyState !== 4) return;
                if (x.status >= 200 && x.status < 300) fin(null, x.responseText);
                else fin(x.status ? "ошибка сервера " + x.status : "нет связи с сервером");
            };
            x.ontimeout = function () { fin("сервер не отвечает"); };
            x.send(body);
        } catch (e) { fin(e.message); }
    }
    /** Запрос к медиатеке: r — поля запроса (cmd, fid, offset, filter…). */
    function api(r, cb) {
        var p = portal();
        if (!p) return cb("плейлист не добавлен");
        xhr("POST", p.u, JSON.stringify(merge({ key: p.k }, r)), function (err, text) {
            var d;
            if (err) return cb(err);
            try { d = JSON.parse(text); } catch (e) { return cb("неверный ответ сервера"); }
            if (d.type === "error") return cb(d.description || "ошибка сервера");
            cb(null, d);
        });
    }

    var Root = null; // { cats:[{title, request}], genres:[…], years:[…] }
    /** Своя категория портала «Продолжить просмотр» (список на сервере, удалить из него нельзя) — у нас своя история. */
    function serverHistory(c) {
        return (c.request && c.request.fid === 10001) || /^\s*продолжить просмотр\s*$/i.test(c.title || "");
    }
    function loadRoot(cb) {
        if (Root) return cb(null);
        api({}, function (err, d) {
            var i, g, k, items, opts;
            if (err) return cb(err);
            Root = { cats: [], genres: [], years: [] };
            items = d.items || [];
            for (i = 0; i < items.length; i++) if (items[i].type === "category" && !serverHistory(items[i]) && (!MULT || /мульт|аниме/i.test(items[i].title))) Root.cats.push({ title: items[i].title, request: items[i].request });
            g = (d.controls && d.controls.filters) || [];
            for (i = 0; i < g.length; i++) {
                opts = [];
                for (k = 0; k < (g[i].items || []).length; k++) opts.push({ title: g[i].items[k].title, request: g[i].items[k].request });
                if (opts.length && opts[0].request.genre != null) Root.genres = opts;
                else if (opts.length && opts[0].request.years != null) Root.years = opts;
            }
            cb(null);
        });
    }
    /** Один экран списка: до PER_SCREEN постеров начиная с запроса r (страницы по 30 через type=next). */
    function loadScreen(r, cb) {
        var all = [], count = -1;
        function page(q, left) {
            api(q, function (err, d) {
                var i, it, next = null, items;
                if (err) return all.length ? cb(null, all, count, null) : cb(err);
                items = d.items || [];
                if (count < 0 && d.count != null) count = d.count;
                for (i = 0; i < items.length; i++) {
                    it = items[i];
                    if (it.type === "next") next = it.request;
                    else if (it.type === "stream" || it.type === "multistream") all.push(it);
                }
                next = next ? merge(r, next) : null;
                if (next && left > 1) return page(next, left - 1);
                cb(null, all, count, next);
            });
        }
        page(r, Math.ceil(PER_SCREEN / 30));
    }

    /* ------------------------------ Постеры ------------------------------- */
    /**
     * Управление «телефон» (как в IPTV Player): касания поверх видео достаются только MSX, поэтому на телефоне
     * показываем его панель с кнопками, а свою (kvideo.js) — нет. Не выбрано в настройках — определяем сами.
     */
    function touchMode() {
        var v = Store.get("touch", null), scr = window.screen || {};
        if (v === true || v === false) return v;
        return /Mobile/i.test(navigator.userAgent) && navigator.maxTouchPoints > 0 && Math.min(scr.width, scr.height) <= 500;
    }
    function touchName() { return touchMode() ? "телефон (касания)" : "пульт"; }
    /** Кнопки панели MSX на телефоне: качество и звук, перемотка на минуту, для сериала — соседние серии. */
    function touchButtons(p, series) {
        p["control:timeout"] = "6";
        p["button:content:display"] = "false";
        p["button:speed:display"] = "true";
        p["button:speed:icon"] = "tune";
        p["button:speed:action"] = "player:commit:message:set";
        p["button:rewind:icon"] = "fast-rewind"; p["button:rewind:action"] = "player:seek:-60";
        p["button:forward:icon"] = "fast-forward"; p["button:forward:action"] = "player:seek:+60";
        p["button:prev:display"] = p["button:next:display"] = series ? "true" : "false";
    }

    /* ------------------------- Каталог «Мультика» ---------------------------
     * Искать только по мультфильмам медиатека не умеет, поэтому держим их списки в памяти (≈2500 штук,
     * порциями по 300) и ищем сами. Раздел открывается после первой порции, для поиска догружаем всё.
     * Возраст — по отметке медиатеки; у части взрослых мультфильмов её нет (0) — они перечислены в ADULT.
     */
    var AGES = [6, 12, 99], AGE_NAMES = { 6: "до 6 лет", 12: "до 12 лет", 99: "все мультфильмы" };
    function age() { var a = Store.get("age", 12); return AGE_NAMES[a] ? a : 12; }
    var Cat = {
        PART: 300, TTL: 6 * 3600 * 1000, st: [],
        ADULT: /хазбин|адский босс|бивис|король и шут|киберпанк|ведьмак|крабат|мортал комбат|очень странные дела|секретный уровень|dragon age|уэнделл и уайлд|хранители: часть|призрак в доспехах|лакадейзи|нижние палубы|долгий хэллоуин|карающий рок|кризис на бесконечных|бэтмен-ниндзя против|смерть и возвращение супермена|звездный охотник|война рохирримов|ван пис|скотный двор|рэй ганн|^что если|симпсоны|гриффины|южный парк|рик и морти|футурама/,
        norm: function (s) { return String(s || "").toLowerCase().replace(/ё/g, "е"); },
        allowed: function (it) {
            var a = parseInt(it.agelimit, 10) || 0, max = age();
            if (max === 99) return true;
            if (a === 60) a = 6; // опечатка в медиатеке
            return a <= max && !this.ADULT.test(this.norm(it.title));
        },
        reset: function () { this.st = []; },
        get: function (i) {
            var s = this.st[i], now = new Date().getTime();
            if (s && !s.busy && now - s.at > this.TTL) s = null; // телевизор не выключают неделями — новинки тоже нужны
            if (!s) s = this.st[i] = { list: [], ids: {}, req: merge(Root.cats[i].request, { offset: 0, limit: this.PART }), done: false, busy: false, wait: [], at: now };
            return s;
        },
        shown: function (i) {
            var l = this.get(i).list, out = [], k;
            for (k = 0; k < l.length; k++) if (this.allowed(l[k])) out.push(l[k]);
            return out;
        },
        /** Чтобы в разделе i было не меньше n разрешённых (или весь раздел). */
        need: function (i, n, cb) {
            var s = this.get(i);
            if (s.done || this.shown(i).length >= n) return cb(null);
            s.wait.push({ n: n, cb: cb });
            this.load(i, s);
        },
        load: function (i, s) {
            var self = this;
            if (s.busy) return;
            s.busy = true;
            api(s.req, function (err, d) {
                var items = d && d.items || [], next = null, k, it, w, keep, have;
                s.busy = false;
                if (err) { w = s.wait; s.wait = []; for (k = 0; k < w.length; k++) w[k].cb(err); return; }
                for (k = 0; k < items.length; k++) {
                    it = items[k];
                    if (it.type === "next") next = it.request;
                    else if ((it.type === "stream" || it.type === "multistream") && !s.ids[it.fid]) { s.ids[it.fid] = 1; s.list.push(slim(it)); }
                }
                if (next && items.length > 1) s.req = merge(merge(s.req, next), { limit: self.PART }); else s.done = true;
                w = s.wait; keep = []; have = 0;
                for (k = 0; k < s.list.length; k++) if (self.allowed(s.list[k])) have++;
                s.wait = keep;
                for (k = 0; k < w.length; k++) if (s.done || have >= w[k].n) w[k].cb(null); else keep.push(w[k]);
                if (s.wait.length) self.load(i, s);
            });
        },
        /** Весь каталог (для поиска). */
        all: function (cb) {
            var left = Root.cats.length, bad = null, i;
            if (!left) return cb("в медиатеке нет мультфильмов");
            function one(err) { if (err) bad = err; if (!--left) cb(bad); }
            for (i = 0; i < Root.cats.length; i++) this.need(i, Infinity, one);
        },
        /** Все слова запроса есть в названии; сначала — где название с запроса начинается. */
        find: function (query) {
            var words = this.norm(query).split(/[^0-9a-zа-я]+/), q, first = [], rest = [], seen = {}, i, k, w, l, t, hit;
            words = words.filter(function (x) { return x; });
            q = words.join(" ");
            for (i = 0; q && i < Root.cats.length; i++) {
                l = this.shown(i);
                for (k = 0; k < l.length; k++) {
                    if (seen[l[k].fid]) continue;
                    t = this.norm(l[k].title).replace(/[^0-9a-zа-я]+/g, " ").replace(/^ /, "");
                    hit = true;
                    for (w = 0; w < words.length; w++) if (t.indexOf(words[w]) < 0) { hit = false; break; }
                    if (hit) { seen[l[k].fid] = 1; (t.indexOf(q) === 0 ? first : rest).push(l[k]); }
                }
            }
            return first.concat(rest);
        }
    };

    function quality(it) {
        return it["4k"] && it.hdr ? "4K HDR" : it["4k"] ? "4K" : it.hdr ? "HDR" : it.fhd ? "FHD" : "";
    }
    /** Держим в памяти то, что показано: по fid — данные для карточки и истории. */
    var Known = {};
    function posterItem(it, longOk) {
        var q = quality(it), p = it.type === "stream" ? progress(it.fid) : null, sub = [];
        Known[it.fid] = it;
        if (it.year) sub.push(it.year);
        if (it.type === "multistream") sub.push("сериал");
        var x = {
            image: it.img || null, imageFiller: "cover",
            titleFooter: "{txt:msx-white:" + esc(it.title) + "}" + (sub.length ? "{br}{txt:msx-white-soft:" + sub.join(" · ") + "}" : ""),
            stamp: q || null, stampColor: "rgba(0,0,0,0.75)",
            action: "content:" + req("det." + it.fid)
        };
        if (!it.img) { x.icon = "movie"; x.image = null; }
        if (p != null) { x.progress = Math.min(1, p); x.progressColor = C.bar; x.progressBackColor = C.barBack; }
        if (longOk && !touchMode()) { x.action = "interaction:commit"; x.data = { a: "ok", fid: it.fid }; }
        return x;
    }
    function grid(headline, list, count, next, more, emptyText, hint) {
        var items = [], i;
        for (i = 0; i < list.length; i++) items.push(posterItem(list[i], more === "history"));
        if (next && more && more !== "history") items.push({
            icon: "arrow-forward", title: "Ещё", titleFooter: "следующие " + PER_SCREEN, color: C.card,
            action: "content:" + req(more + "." + encodeURIComponent(JSON.stringify(next)).replace(/\./g, "%2E"))
        });
        if (!items.length) return {
            type: "list", headline: headline, extension: CLOCK, cache: false,
            template: { type: "control", layout: "0,0,12,1" },
            items: [{ type: "space", icon: "info", label: emptyText || "Ничего не найдено" }]
        };
        return {
            type: "list", headline: headline + (hint ? "   {txt:msx-white-soft:" + hint + "}" : ""), extension: (count >= 0 ? count + "    " : "") + CLOCK, cache: false,
            template: { type: "separate", layout: "0,0,2,3", color: C.card, imageFiller: "cover", progress: -1, progressColor: C.bar, progressBackColor: C.barBack },
            items: items
        };
    }

    /* --------------------------- Меню и экраны ---------------------------- */
    var Filter = { g: -1, y: -1 };
    function filterOn() { return Filter.g >= 0 || Filter.y >= 0; }
    function menu() {
        var p = portal(), m = [], i;
        if (!p) {
            return {
                logo: LOGO, logoSize: "large", headline: APP_NAME, cache: false, extension: CLOCK, background: BG, style: "flat-separator", menu: [
                    { icon: "vpn-key", label: "Ввести код плейлиста", data: req("kbd.code") },
                    { icon: "help-outline", label: "О программе", data: req("about") }
                ]
            };
        }
        m.push({ icon: "search", label: "Поиск", data: req("kbd.search") });
        if (!MULT) m.push({ icon: "tune", label: filterOn() ? "Фильтр ✓" : "Фильтр", data: req("filter") });
        m.push({ icon: "history", label: "Продолжить просмотр", data: req("hist") });
        if (Root) {
            m.push({ type: "separator", label: "Категории" });
            for (i = 0; i < Root.cats.length; i++) m.push({ icon: MULT ? "animation" : "movie", label: catTitle(i), data: req("cat." + i), focus: MULT && i === 0 });
        } else m.push({ icon: "error", label: "Медиатека недоступна", data: errorContent(rootError || "нет связи") });
        m.push({ type: "separator" });
        m.push({ icon: "playlist-play", label: "Плейлист", extensionLabel: esc(p.n), data: req("pl") });
        m.push({ icon: "settings", label: "Настройки", data: req("settings") });
        m.push({ icon: "help-outline", label: "О программе", data: req("about") });
        return { logo: LOGO, logoSize: "large", headline: APP_NAME, cache: false, extension: CLOCK, background: BG, style: "flat-separator", menu: m };
    }
    var rootError = null;
    function catTitle(i) { var t = esc(Root.cats[i].title); return MULT ? t.charAt(0).toUpperCase() + t.substring(1) : t; }
    function errorContent(text) {
        return {
            type: "list", headline: "Ошибка", extension: CLOCK, background: BG,
            template: { type: "control", layout: "0,0,12,1" },
            items: [
                { icon: "error", label: esc(text) },
                { icon: "refresh", label: "Повторить", action: "reload" }
            ]
        };
    }
    function playlistContent() {
        var p = portal();
        return {
            type: "list", headline: "Плейлист", extension: CLOCK, cache: false,
            template: { type: "control", layout: "0,0,12,1" },
            items: [
                { type: "space", label: "Название: «" + esc(p ? p.n : "") + "»" },
                { type: "space", label: "{col:msx-white-soft}Другой плейлист можно добавить только после удаления этого.{col}" },
                { icon: "delete", label: "Удалить плейлист", action: "content:" + req("pldel") }
            ]
        };
    }
    function settingsContent() {
        return {
            type: "list", headline: "Настройки", extension: CLOCK, cache: false,
            template: { type: "control", layout: "0,0,12,1" },
            items: (MULT ? [
                { id: "age", icon: "child-care", label: "Возраст", extensionLabel: AGE_NAMES[age()], action: "interaction:commit", data: { a: "age" } }
            ] : []).concat([
                { id: "clock", icon: "schedule", label: "Часы на экране плеера", extensionLabel: clockOn() ? "вкл" : "выкл", action: "interaction:commit", data: { a: "clock" } },
                { id: "clockpos", icon: "open-with", label: "Где показывать часы", extensionLabel: CLOCK_NAMES[clockPos()], action: "interaction:commit", data: { a: "clockpos" } },
                { id: "touch", icon: "touch-app", label: "Управление", extensionLabel: touchName(), action: "interaction:commit", data: { a: "touch" } }
            ])
        };
    }
    function aboutContent() {
        return {
            type: "list", headline: "О программе", extension: CLOCK,
            template: { type: "control", layout: "0,0,12,1" },
            items: [
                { type: "space", label: MULT ? "Мультик для Media Station X — только мультфильмы медиатеки." : "Кинозал для Media Station X — фильмы и сериалы медиатеки." },
                { type: "space", label: MULT ? "Поиск — только по мультфильмам. Возраст (до 6, до 12 лет или все) — в «Настройках»." :
                    "Слева: поиск, фильтр (жанр и годы), «Продолжить просмотр», категории." },
                touchMode() ? { type: "space", label: "Плеер: тап по видео — кнопки; {ico:tune} — качество и звук, «Назад» — выход." } :
                { type: "space", label: "Плеер: OK — пауза, ◄ ► — перемотка (держать — быстрее), ▲ ▼ — качество и звук, Назад — выход." },
                { type: "space", label: "Качество по умолчанию — максимальное. Место остановки запоминается, серии идут подряд." },
                { type: "space", label: "Часы поверх фильма: «Настройки» — включить и выбрать угол экрана." },
                { type: "space", label: "Убрать из истории: " + (touchMode() ? "" : "удерживать OK на постере в «Продолжить просмотр» или ") + "кнопка в карточке." },
                { type: "space", label: "Плейлист добавляется кодом; видно только его название." }
            ]
        };
    }

    /* ------------------------------ Фильтр -------------------------------- */
    function filterContent() {
        var g = Filter.g >= 0 ? Root.genres[Filter.g].title : "любой", y = Filter.y >= 0 ? Root.years[Filter.y].title : "любой";
        return {
            type: "list", headline: "Фильтр по всей медиатеке", extension: CLOCK, cache: false,
            template: { type: "control", layout: "0,0,8,1" },
            items: [
                { icon: "theaters", label: "Жанр: " + esc(g), action: "content:" + req("pick.g") },
                { icon: "date-range", label: "Год: " + esc(y), action: "content:" + req("pick.y") },
                { icon: "check", label: "Показать", action: "interaction:commit", data: { a: "fshow" } },
                { icon: "clear", label: "Сбросить фильтр", action: "interaction:commit", data: { a: "freset" } }
            ]
        };
    }
    function pickContent(kind) {
        var list = kind === "g" ? Root.genres : Root.years, cur = kind === "g" ? Filter.g : Filter.y, items = [], i;
        items.push({ icon: cur < 0 ? "radio-button-checked" : "radio-button-unchecked", label: "Любой", action: "interaction:commit", data: { a: "fset", w: kind, i: -1 }, focus: cur < 0 });
        for (i = 0; i < list.length; i++) items.push({
            icon: cur === i ? "radio-button-checked" : "radio-button-unchecked", label: esc(list[i].title),
            action: "interaction:commit", data: { a: "fset", w: kind, i: i }, focus: cur === i
        });
        return { type: "list", headline: kind === "g" ? "Жанр" : "Год", extension: CLOCK, cache: false, template: { type: "control", layout: "0,0,6,1" }, items: items };
    }
    function filterRequest() {
        var r = {};
        if (Filter.g >= 0) r = merge(r, Root.genres[Filter.g].request);
        if (Filter.y >= 0) r = merge(r, Root.years[Filter.y].request);
        return r;
    }
    function filterLabel() {
        var s = [];
        if (Filter.g >= 0) s.push(Root.genres[Filter.g].title);
        if (Filter.y >= 0) s.push(Root.years[Filter.y].title);
        return s.join(" · ");
    }

    /* ------------------------------ Карточка ------------------------------ */
    var Det = null; // { item, eps:[…] } — последняя открытая карточка
    function loadDetails(fid, cb) {
        api({ cmd: "flick", fid: fid }, function (err, d) {
            var eps = [], i, it;
            if (err) return cb(err);
            for (i = 0; i < (d.items || []).length; i++) if (d.items[i].type === "stream") eps.push(d.items[i]);
            it = d;
            if (!it.url && d.variants && d.variants.auto) it.url = d.variants.auto;
            if (!it.img && Known[fid]) it.img = Known[fid].img;
            it.fid = it.fid || fid;
            Det = { item: it, eps: eps };
            cb(null, Det);
        });
    }
    function currentEpisode() {
        var last = Store.get("ep." + Det.item.fid, null), i, x;
        for (i = 0; i < Det.eps.length; i++) if (String(Det.eps[i].fid) === String(last)) {
            x = pos(Det.eps[i].fid);
            return x && x.p < 0 && i + 1 < Det.eps.length ? i + 1 : i;
        }
        return 0;
    }
    function detailsContent() {
        var it = Det.item, meta = [], q = quality(it), page1 = [], pages = [], i, x, b, ep, label, txt, dsc, row, col, per, cur;
        if (it.year) meta.push(it.year);
        if (it.duration) meta.push(it.duration >= 60 ? Math.floor(it.duration / 60) + " ч " + (it.duration % 60) + " мин" : it.duration + " мин");
        if (Det.eps.length) meta.push("серий: " + Det.eps.length);
        if (q) meta.push(q);
        if (it.agelimit) meta.push(it.agelimit + "+");
        dsc = esc(it.description || "").replace(/\s+/g, " ");
        var lim = Det.eps.length ? 230 : 520;
        if (dsc.length > lim) dsc = dsc.substring(0, lim).replace(/\s\S*$/, "") + "…";
        txt = "{col:msx-white-soft}" + meta.join("   ·   ") + "{col}{br}{br}" + dsc;
        page1.push({ type: "space", layout: "0,0,3,6", image: it.img || null, imageFiller: "cover", color: C.card, offset: "0,0,-0.2,0" });
        page1.push({ type: "space", layout: "3,0,9," + (Det.eps.length ? 3 : 4), headline: esc(it.title), text: txt, offset: "0.2,0,0,0" });
        b = Det.eps.length ? 3 : 4;
        if (!Det.eps.length) {
            x = pos(it.fid);
            if (x && x.p > 0) {
                page1.push(btn("3," + b + ",4,1", "play-arrow", "Продолжить с " + time(x.p), playAction(0, false), true));
                page1.push(btn("7," + b + ",2,1", "replay", "С начала", playAction(0, true)));
            } else page1.push(btn("3," + b + ",4,1", "play-arrow", x && x.p < 0 ? "Смотреть ещё раз" : "Смотреть", playAction(0, false), true));
        } else {
            cur = currentEpisode(); ep = Det.eps[cur]; x = pos(ep.fid);
            page1.push(btn("3," + b + ",5,1", "play-arrow", esc(ep.title) + (x && x.p > 0 ? " — с " + time(x.p) : ""), playAction(cur, false), true));
        }
        if (inHistory(it.fid)) page1.push(btn((Det.eps.length ? "8," : "9,") + b + "," + (Det.eps.length ? 4 : 3) + ",1", "close", "Убрать из истории",
            { action: "content:" + req("forget." + it.fid) }));
        // Серии: на первой странице — 2 ряда по 3, дальше по 4 в ряд, 6 рядов.
        for (i = 0; i < Det.eps.length; i++) {
            if (i < 6) { row = 4 + Math.floor(i / 3); col = 3 + (i % 3) * 3; per = page1; }
            else {
                var k = i - 6, pi = Math.floor(k / 24);
                if (!pages[pi]) pages[pi] = { items: [] };
                row = Math.floor((k % 24) / 4); col = (k % 4) * 3; per = pages[pi].items;
            }
            ep = Det.eps[i]; x = progress(ep.fid);
            label = (x === 1 ? "{ico:msx-green:check} " : "") + esc(ep.title);
            var e = { type: "default", layout: col + "," + row + ",3,1", title: label, color: C.card, action: playAction(i, false).action, data: playAction(i, false).data };
            if (x != null && x < 1) { e.progress = x; e.progressColor = C.bar; e.progressBackColor = C.barBack; }
            per.push(e);
        }
        return { type: "pages", headline: esc(it.title), extension: CLOCK, cache: false, pages: [{ items: page1 }].concat(pages) };
    }
    function btn(layout, icon, label, a, focus) {
        var o = { type: "button", layout: layout, label: "{ico:" + icon + "} " + label, action: a.action, data: a.data };
        if (focus) o.focus = true;
        return o;
    }
    function playAction(i, fromStart) { return { action: "interaction:commit", data: { a: "play", i: i, s: fromStart ? 1 : 0 } }; }

    /** Запуск: фильм — один ролик; сериал — все серии с выбранной (MSX сам включает следующую). */
    function play(i, fromStart) {
        var it = Det.item, list = Det.eps.length ? Det.eps : [it], items = [], k, x, e, start, touch = touchMode();
        if (!list[i] || !list[i].url) return warn("Нет ссылки на видео");
        addHistory(it);
        // Телефон: все серии, начиная с выбранной, — чтобы ⏮ в панели вела и к предыдущим.
        for (k = touch ? 0 : i; k < list.length; k++) {
            e = list[k]; x = pos(e.fid);
            start = k === i && fromStart ? 0 : x && x.p > 0 ? x.p : 0;
            items.push({
                title: esc(Det.eps.length ? it.title + " — " + e.title : it.title),
                playerLabel: esc(Det.eps.length ? e.title : it.title),
                image: it.img || null,
                action: "video:plugin:" + KVIDEO + "?url=" + encodeURIComponent(e.url) +
                    clockParam() + (MULT ? "&ns=mult" : "") + "&t=" + encodeURIComponent(Det.eps.length ? it.title + " — " + e.title : it.title) +
                    "&fid=" + e.fid + (Det.eps.length ? "&s=" + it.fid : "") + (start ? "&pos=" + start : "") + (k + 1 < list.length ? "&nx=1" : "") +
                    (touch ? "&touch=1" + (k !== i ? "&rp=1" : "") : ""),
                // «Назад» в плеере на Android до страницы не доходит — MSX уводит плеер в фон: закрываем его и обновляем карточку.
                // Панель MSX не показываем: у плеера своя (kvideo.js), две накладывались друг на друга.
                properties: {
                    "trigger:load": "player:hide", // при запуске MSX открывает панель сам: убираем, не дожидаясь загрузки плеера
                    "trigger:background": "interaction:commit:message:kexit",
                    "trigger:player": "player:commit:message:pl",
                    "trigger:foreground": "player:commit:message:fg"
                }
            });
            if (touch) {
                x = items[items.length - 1];
                x.playerLabel = x.title;
                touchButtons(x.properties, list.length > 1);
            }
        }
        items[touch ? i : 0].focus = true;
        act("playlist:data", { items: items });
    }
    /** Меню целиком другое (плейлист добавлен/удалён): reload:menu MSX не выполняет из полноэкранного раздела. */
    function newMenu() { act("menu:" + req("menu." + new Date().getTime())); } // уникальный id — иначе MSX берёт меню из кэша
    var exitAt = 0;
    function playerExit() {
        var now = new Date().getTime();
        if (now - exitAt < 1500) return; // и плагин, и MSX могут прислать «выход» — хватит одного раза
        exitAt = now;
        act("player:eject");
        setTimeout(function () { act("reload:content"); }, 700);
    }

    /* ---------------------------- Долгое OK ------------------------------- */
    var OK_WAIT = 750, okState = { fid: null, n: 0, until: 0 };
    function okPress(fid) {
        var now = new Date().getTime();
        if (okState.fid === fid && now < okState.until) { okState.n++; okState.until = now + 400; return; }
        okState = { fid: fid, n: 1, until: now + OK_WAIT };
        setTimeout(function () {
            if (okState.fid !== fid) return;
            var long = okState.n > 1;
            okState = { fid: null, n: 0, until: 0 };
            act("content:" + req((long ? "forget." : "det.") + fid));
        }, OK_WAIT);
    }
    function forgetContent(fid) {
        var h = history(), t = "", i;
        for (i = 0; i < h.length; i++) if (h[i].fid === fid) t = h[i].title;
        if (!t && Det && Det.item.fid === fid) t = Det.item.title;
        return {
            type: "list", headline: esc(t), extension: CLOCK, cache: false,
            template: { type: "control", layout: "0,0,8,1" },
            items: [
                { type: "space", label: "Убрать из истории? Отметки просмотра сбросятся." },
                { icon: "delete", label: "Убрать", action: "interaction:commit", data: { a: "forget", fid: fid } },
                { icon: "close", label: "Отмена", action: "back", focus: true }
            ]
        };
    }

    /* ----------------------------- Клавиатура ----------------------------- */
    var LAYOUTS = {
        en: ["1234567890-.", "qwertyuiop/:", "asdfghjkl_?=", "zxcvbnm&%+@#"],
        ru: ["1234567890-.", "йцукенгшщзхъ", "фывапролджэё", "ячсмитьбю,!?"]
    };
    var KB = { mode: "", val: "", shift: false, lang: "ru", focus: null, keep: false };
    var lastQuery = "";
    function kbStart(mode) {
        if (KB.keep) { KB.keep = false; return; }
        KB.mode = mode; KB.shift = false; KB.focus = null;
        KB.val = mode === "search" ? lastQuery : "";
        KB.lang = mode === "search" ? "ru" : "en";
    }
    function kbShown() {
        var v = KB.val;
        if (v.length > 64) v = "…" + v.substring(v.length - 63);
        return "{col:msx-white}" + esc(v) + "{col}{txt:msx-white-soft:▏}";
    }
    function kbContent() {
        var rows = LAYOUTS[KB.lang], items = [], y, x, c, id;
        items.push({ id: "kv", type: "space", layout: "0,0,12,1", color: "msx-black-soft", text: kbShown() });
        for (y = 0; y < 4; y++) for (x = 0; x < 12; x++) {
            c = rows[y].charAt(x);
            if (KB.shift) c = c.toUpperCase();
            id = "k" + y + "_" + x;
            items.push({ id: id, type: "button", layout: x + "," + (y + 1) + ",1,1", label: c, action: "interaction:commit", data: { k: c, f: id } });
        }
        function key(id, layout, icon, label, k) {
            items.push({ id: id, type: "button", layout: layout, icon: icon || null, label: label || null, action: "interaction:commit", data: { k: k, f: id } });
        }
        key("kshift", "0,5,1,1", KB.shift ? "keyboard-capslock" : "keyboard-arrow-up", "", "shift");
        key("klang", "1,5,2,1", "", KB.lang === "en" ? "РУС" : "ENG", "lang");
        key("kspace", "3,5,4,1", "space-bar", "", " ");
        key("kback", "7,5,1,1", "backspace", "", "bs");
        key("kclear", "8,5,1,1", "clear", "", "clr");
        key("kok", "9,5,3,1", "", KB.mode === "search" ? "Найти" : "Готово", "ok");
        for (y = 0; y < items.length; y++) if (items[y].id === (KB.focus || "k1_0")) items[y].focus = true;
        return {
            type: "pages", headline: KB.mode === "search" ? MULT ? "Поиск мультфильма" : "Поиск: название фильма или сериала" : "Код плейлиста (большие и маленькие буквы различаются)",
            extension: CLOCK, cache: false, reuse: false, restore: false, pages: [{ items: items }]
        };
    }
    function kbKey(k, focusId) {
        if (k === "shift") { KB.shift = !KB.shift; KB.focus = focusId; KB.keep = true; return act("reload:content"); }
        if (k === "lang") { KB.lang = KB.lang === "en" ? "ru" : "en"; KB.focus = focusId; KB.keep = true; return act("reload:content"); }
        if (k === "ok") return kbSubmit();
        if (k === "bs") KB.val = KB.val.substring(0, KB.val.length - 1);
        else if (k === "clr") KB.val = "";
        else KB.val += k;
        act("update:content:kv", { text: kbShown() });
    }
    function kbSubmit() {
        var v = KB.val.replace(/^\s+|\s+$/g, "");
        if (KB.mode === "search") {
            if (v.length < 2) return warn("Введите хотя бы 2 буквы");
            lastQuery = v;
            return act("content:" + req("srch"));
        }
        if (KB.mode === "code") return codeSubmit(v);
    }
    /** Код → зашифрованный файл на сайте → адрес и ключ медиатеки (видно только название). */
    function codeSubmit(code) {
        if (!code) return warn("Введите код");
        if (portal()) return warn("Сначала удалите текущий плейлист");
        // Не всплывающим окном: оно «съедает» следующую команду MSX (смену меню).
        act("update:content:kv", { text: kbShown() + "{br}{txt:msx-white-soft:Проверка кода…}" });
        setTimeout(function () {
            var k;
            try { k = Code.derive(code); } catch (e) { return warn("Ошибка: " + e.message); }
            xhr("GET", BASE + "codes/k/" + k.id + ".txt?t=" + new Date().getTime(), null, function (err, text) {
                var d;
                if (err) return warn(/404/.test(err) ? "Код не найден" : "Не удалось проверить код: " + err);
                try { d = Code.open(k.key, text); } catch (e) { return warn("Код не подошёл"); }
                if (d.t !== "portal" || !d.u || !d.k) return warn("Этот код — для IPTV Player, а здесь нужен код Кинозала");
                Store.set("portal", { n: d.n, u: d.u, k: d.k });
                Root = null; rootError = null;
                loadRoot(function (e2) {
                    // Сначала меню, потом сообщение: всплывающее окно «съедает» следующую команду MSX.
                    newMenu();
                    setTimeout(function () {
                        if (e2) { rootError = e2; warn("Плейлист «" + d.n + "» добавлен, но медиатека не отвечает: " + e2); }
                        else ok("Плейлист добавлен: «" + d.n + "»");
                    }, 800);
                });
            });
        }, 60);
    }

    /* ------------------------------ Команды ------------------------------- */
    function command(d) {
        var v;
        switch (d.a) {
            case "ok": return okPress(d.fid);
            case "play": return play(d.i, !!d.s);
            case "forget":
                removeHistory(d.fid);
                ok("Убрано из истории");
                return act("[back|reload:content]");
            case "fset":
                if (d.w === "g") Filter.g = d.i; else Filter.y = d.i;
                return act("[back|reload:content]");
            case "fshow":
                if (!filterOn()) return warn("Выберите жанр или год");
                return act("content:" + req("flt"));
            case "freset":
                Filter.g = -1; Filter.y = -1;
                ok("Фильтр сброшен");
                return act("reload:menu");
            case "age":
                v = AGES[(AGES.indexOf(age()) + 1) % AGES.length];
                Store.set("age", v);
                act("update:content:age", { extensionLabel: AGE_NAMES[v] });
                return ok(v === 99 ? "Показываются все мультфильмы, и взрослые тоже" : "Показываются мультфильмы " + AGE_NAMES[v]);
            case "clock":
                v = !clockOn();
                Store.set("clock", v);
                act("update:content:clock", { extensionLabel: v ? "вкл" : "выкл" });
                return ok(v ? "Часы включены" : "Часы выключены");
            case "clockpos":
                v = CLOCK_POS[(CLOCK_POS.indexOf(clockPos()) + 1) % CLOCK_POS.length];
                Store.set("clockpos", v);
                act("update:content:clockpos", { extensionLabel: CLOCK_NAMES[v] });
                return ok("Часы: " + CLOCK_NAMES[v]);
            case "touch":
                Store.set("touch", !touchMode());
                act("update:content:touch", { extensionLabel: touchName() });
                return ok(touchMode() ? "Управление касаниями: тап по видео — кнопки" : "Управление пультом");
            case "pldel":
                Store.del("portal"); Root = null; rootError = null; Cat.reset();
                newMenu();
                return setTimeout(function () { ok("Плейлист удалён. Добавить новый — «Ввести код плейлиста»"); }, 800);
        }
    }

    /* ------------------------ Обработчик MSX ------------------------------ */
    function Handler() {
        this.init = function () { };
        this.ready = function () { };
        this.handleEvent = function () { };
        this.handleData = function (data) {
            var d = data && data.data;
            if (data && data.message === "kexit") return playerExit();
            if (!d) return;
            if (d.k != null) kbKey(d.k, d.f);
            else if (d.a) command(d);
        };
        this.handleRequest = function (dataId, data, reply) {
            var parts = String(dataId).split("."), kind = parts[0], arg = parts.slice(1).join(".");
            function callback(r) { if (r && !r.background) r.background = BG; reply(r); }
            function needRoot(build) {
                loadRoot(function (err) {
                    rootError = err;
                    if (err) return callback(errorContent("Медиатека недоступна: " + err));
                    try { build(); } catch (e) { callback(errorContent("Ошибка: " + e.message)); }
                });
            }
            function screen(headline, r, moreKind, emptyText, hint) {
                loadScreen(r, function (err, list, count, next) {
                    if (err) return callback(errorContent("Не удалось загрузить: " + err));
                    callback(grid(headline, list, count, next, moreKind, emptyText, hint));
                });
            }
            /** «Мультик»: экран из каталога в памяти, по PER_SCREEN штук; more — id запроса следующей страницы. */
            function part(headline, list, from, more, whole) {
                var next = list.length > from + PER_SCREEN ? { o: from + PER_SCREEN } : null;
                callback(grid(headline, list.slice(from, from + PER_SCREEN), whole ? list.length : -1, next, more, "Ничего не найдено"));
            }
            function offset(s) { try { return s ? JSON.parse(decodeURIComponent(s)).o || 0 : 0; } catch (e) { return 0; } }
            try {
                switch (kind) {
                    case "start":
                    case "menu":
                        if (!portal()) return callback(menu());
                        return loadRoot(function (err) { rootError = err; callback(menu()); });
                    case "cat": // cat.<i> или cat.<i>.<запрос следующей страницы>
                        return needRoot(function () {
                            var i = parseInt(parts[1], 10), c = Root.cats[i], more = parts.slice(2).join(".");
                            if (!c) return callback(errorContent("Нет категории"));
                            if (MULT) {
                                more = offset(more);
                                return Cat.need(i, more + PER_SCREEN + 1, function (err) {
                                    if (err && !Cat.shown(i).length) return callback(errorContent("Не удалось загрузить: " + err));
                                    part(catTitle(i), Cat.shown(i), more, "cat." + i, Cat.get(i).done);
                                });
                            }
                            screen(esc(c.title), more ? JSON.parse(decodeURIComponent(more)) : c.request, "cat." + i);
                        });
                    case "flt": // фильтр по всей медиатеке
                        return needRoot(function () {
                            if (!filterOn()) return callback(errorContent("Выберите жанр или год"));
                            screen("Фильтр: " + esc(filterLabel()), arg ? JSON.parse(decodeURIComponent(arg)) : filterRequest(), "flt");
                        });
                    case "srch":
                        if (MULT) return needRoot(function () {
                            Cat.all(function (err) {
                                if (err) return callback(errorContent("Не удалось загрузить: " + err));
                                part("Поиск: «" + esc(lastQuery) + "»", Cat.find(lastQuery), offset(arg), "srch", true);
                            });
                        });
                        return screen("Поиск: «" + esc(lastQuery) + "»", { cmd: "search", query: lastQuery }, null, "Ничего не найдено");
                    case "hist":
                        return callback(grid("Продолжить просмотр", shownHistory(), shownHistory().length, null, "history",
                            MULT ? "Здесь появятся мультфильмы, которые вы начали смотреть" : "Здесь появятся фильмы и сериалы, которые вы начали смотреть", touchMode() ? "" : "Удерживайте OK на постере — убрать из истории"));
                    case "det":
                        return loadDetails(parseInt(arg, 10), function (err) {
                            if (err) return callback(errorContent("Не удалось загрузить: " + err));
                            callback(detailsContent());
                        });
                    case "forget":
                        return callback(forgetContent(parseInt(arg, 10)));
                    case "filter":
                        return needRoot(function () { callback(filterContent()); });
                    case "pick":
                        return needRoot(function () { callback(pickContent(arg)); });
                    case "kbd":
                        kbStart(arg);
                        return callback(kbContent());
                    case "pl":
                        return callback(playlistContent());
                    case "pldel":
                        return callback({
                            headline: "Удалить плейлист «" + esc((portal() || {}).n) + "»?", cache: false,
                            template: { type: "control", layout: "0,0,8,1" },
                            items: [
                                { icon: "delete", label: "Да, удалить", action: "interaction:commit", data: { a: "pldel" } },
                                { icon: "close", label: "Отмена", action: "back", focus: true }
                            ]
                        });
                    case "settings":
                        return callback(settingsContent());
                    case "about":
                        return callback(aboutContent());
                }
            } catch (e) {
                return callback(errorContent("Ошибка: " + e.message));
            }
            callback(null);
        };
    }

    TVXPluginTools.onReady(function () {
        TVXInteractionPlugin.setupHandler(new Handler());
        TVXInteractionPlugin.init();
    });
})();
