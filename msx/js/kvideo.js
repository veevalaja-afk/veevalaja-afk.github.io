/*
 * Видеоплагин «Кинозала» для MSX (ES5) — повторяет плеер Android-версии:
 *   OK — пауза / продолжить, ◄ ► — перемотка (держать — шаг растёт 10 с → 30 с → 1 мин → 3 мин),
 *   ▲ ▼ — меню «Качество / Звук», Назад — выход. Панель со шкалой сама прячется через 4 с.
 * Кнопки пульта забирает страница плагина (фокус на себе): панель MSX не нужна и всегда скрыта.
 * Качество по умолчанию — максимальное. Выбор качества и озвучки — общий для всех фильмов (localStorage).
 * Позиция просмотра пишется в localStorage («kino.pos.<fid>») — её читает меню (kino.js).
 * Параметры: ?url=<master.m3u8>&t=<название>&fid=<id>&s=<id сериала>&pos=<с>&nx=1 (есть следующая серия)
 *            &clk=tl|tr|bl|br — часы в углу экрана (нет параметра — выключены)
 */
function KinoVideo() {
    var P = TVXServices.urlParams;
    var player = null, hls = null, started = false, ended = false, netRetries = 0, mediaRecovered = false;
    var fid = P.get("fid") || "", series = P.get("s") || "", startPos = parseFloat(P.get("pos")) || 0, hasNext = P.get("nx") === "1";
    var saveTimer = null, panelTimer = null, tickTimer = null, seekHintTimer = null, toastTimer = null, seekTimer = null;
    var seekTarget = -1, lastSeekKey = 0, seekRepeat = 0;
    var menu = null; // { title, items:[{label, on, run}], sel }

    /* ------------------------------ Хранилище ------------------------------ */
    var NS = "kino.";
    function sget(k, d) { try { var v = localStorage.getItem(NS + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } }
    function sset(k, v) { try { localStorage.setItem(NS + k, JSON.stringify(v)); } catch (e) { } }
    /** 0 — максимальное, -1 — авто (по скорости сети), иначе высота кадра. */
    function qPref() { return sget("q", 0); }

    function save(done) {
        if (!player || !fid) return;
        var d = player.duration, p = player.currentTime;
        if (!(d > 0) || !isFinite(d)) return;
        // Почти досмотрел (последние 3 % или 2 минуты) — считаем просмотренным.
        if (done || p >= d * 0.97 || d - p < 120) p = -1;
        else if (p < 5) return; // только открыл — не портим прежнюю отметку
        sset("pos." + fid, { p: Math.floor(p), d: Math.floor(d) });
        if (series) {
            sset("ep." + series, fid);
            var eps = sget("eps." + series, []);
            if (eps.indexOf(fid) < 0) { eps.push(fid); sset("eps." + series, eps); }
        }
    }

    /* ------------------------------- Экран -------------------------------- */
    function $(id) { return document.getElementById(id); }
    function show(id, on) {
        var el = $(id);
        if (el) el.className = on ? "" : "hide";
        if (id === "panel") liftClock(on);
    }
    /** Нижние часы на время показа панели поднимаем над ней. */
    function liftClock(on) {
        var c = $("clock");
        if (c && (c.className === "bl" || c.className === "br")) c.style.bottom = on ? $("panel").offsetHeight + Math.round(window.innerHeight * 0.02) + "px" : "";
    }
    function two(n) { return (n < 10 ? "0" : "") + n; }
    function time(s) {
        s = Math.max(0, Math.floor(s || 0));
        return s >= 3600 ? Math.floor(s / 3600) + ":" + two(Math.floor(s / 60) % 60) + ":" + two(s % 60) : Math.floor(s / 60) + ":" + two(s % 60);
    }
    function showPanel() {
        show("panel", true);
        updateProgress();
        if (panelTimer) clearTimeout(panelTimer);
        panelTimer = setTimeout(function () { show("panel", false); }, 4000);
        if (!tickTimer) tick();
    }
    function tick() {
        tickTimer = null;
        if ($("panel").className === "hide") return;
        updateProgress();
        tickTimer = setTimeout(tick, 500);
    }
    function updateProgress() {
        if (!player) return;
        var d = player.duration > 0 && isFinite(player.duration) ? player.duration : 0, p = seekTarget >= 0 ? seekTarget : player.currentTime, b = 0;
        try { if (player.buffered.length) b = player.buffered.end(player.buffered.length - 1); } catch (e) { }
        var pp = d ? Math.min(100, p / d * 100) : 0;
        $("played").style.width = pp + "%";
        $("dot").style.left = pp + "%";
        $("buf").style.width = (d ? Math.min(100, b / d * 100) : 0) + "%";
        $("pos").innerHTML = time(p);
        $("dur").innerHTML = d ? time(d) : "";
    }
    function updatePause() { show("pause", !!player && player.paused && started && !ended); }
    function toast(t) {
        var el = $("toast");
        el.innerHTML = t; el.className = "";
        if (toastTimer) clearTimeout(toastTimer);
        toastTimer = setTimeout(function () { el.className = "hide"; }, 2500);
    }
    /** Справа в панели: «1080p · Русский». */
    function updateInfo() {
        var parts = [], lv = curLevel(), a = audioTracks();
        if (lv && lv.height) parts.push(lv.height + "p");
        if (a.length > 1 && hls.audioTrack >= 0 && a[hls.audioTrack]) parts.push(a[hls.audioTrack].label);
        $("info").innerHTML = parts.join(" &nbsp;·&nbsp; ");
    }

    /* -------------------------- Качество и звук --------------------------- */
    function curLevel() {
        if (!hls || !hls.levels) return null;
        var i = hls.currentLevel >= 0 ? hls.currentLevel : hls.loadLevel;
        return hls.levels[i] || null;
    }
    /** Варианты: по одной строке на высоту кадра, от большей к меньшей (индекс уровня hls.js). */
    function qualities() {
        var out = [], l = hls && hls.levels || [], i, h, k, dup;
        for (i = 0; i < l.length; i++) {
            h = l[i].height || 0;
            dup = false;
            for (k = 0; k < out.length; k++) if (out[k].h === h) { dup = true; if (l[i].bitrate > l[out[k].i].bitrate) out[k].i = i; }
            if (!dup) out.push({ h: h, i: i });
        }
        out.sort(function (a, b) { return b.h - a.h; });
        return out;
    }
    /** Уровень по предпочтению: максимальное, конкретная высота (или ближайшая меньшая) либо авто (-1). */
    function levelFor(q) {
        var v = qualities(), k;
        if (!v.length || q === -1) return -1;
        if (q === 0) return v[0].i;
        for (k = 0; k < v.length; k++) if (v[k].h <= q) return v[k].i;
        return v[v.length - 1].i;
    }
    function qualityLabel() {
        var q = qPref(), lv = curLevel(), h = lv && lv.height ? " (" + lv.height + "p)" : "";
        return q === 0 ? "Максимальное" + h : q === -1 ? "Авто" + h : q + "p";
    }
    function langName(c) {
        var M = { ru: "Русский", rus: "Русский", en: "Английский", eng: "Английский", uk: "Украинский", ukr: "Украинский",
            de: "Немецкий", fr: "Французский", es: "Испанский", it: "Итальянский", tr: "Турецкий", ja: "Японский", ko: "Корейский", zh: "Китайский" };
        return M[String(c || "").toLowerCase()] || null;
    }
    function audioTracks() {
        var t = hls && hls.audioTracks || [], out = [], i;
        for (i = 0; i < t.length; i++) out.push({ label: t[i].name || langName(t[i].lang) || "Дорожка " + (i + 1), lang: t[i].lang || "" });
        return out;
    }
    function audioLabel() {
        var a = audioTracks();
        if (!a.length) return "Основная (одна дорожка)";
        if (a.length === 1) return a[0].label + " (одна дорожка)";
        return (a[hls.audioTrack] || a[0]).label;
    }
    /** Озвучка по прошлому выбору (язык), иначе русская, иначе как в потоке. */
    function pickAudio() {
        var t = hls && hls.audioTracks || [], want = sget("alang", "ru"), i;
        if (t.length < 2) return;
        for (i = 0; i < t.length; i++) if (t[i].lang === want) { if (hls.audioTrack !== i) hls.audioTrack = i; return; }
    }

    function openMenu(title, items, sel) {
        menu = { title: title, items: items, sel: sel >= 0 ? sel : 0 };
        show("panel", false);
        drawMenu();
        show("menu", true);
    }
    function drawMenu() {
        var h = [], i, it;
        $("mtitle").innerHTML = menu.title;
        for (i = 0; i < menu.items.length; i++) {
            it = menu.items[i];
            h.push('<div class="mi' + (it.on ? " on" : "") + (i === menu.sel ? " f" : "") + '">' + (it.on != null ? '<span class="r"></span>' : "") + it.label + "</div>");
        }
        $("mlist").innerHTML = h.join("");
    }
    function closeMenu() { menu = null; show("menu", false); }
    function settingsMenu() {
        openMenu("Настройки просмотра", [
            { label: "Качество: " + qualityLabel(), run: qualityMenu },
            { label: "Звук: " + audioLabel(), run: audioMenu }
        ], 0);
    }
    function qualityMenu() {
        var v = qualities(), q = qPref(), items = [], vals = [], k, sel = 0;
        if (!v.length) { closeMenu(); return toast("Видео ещё загружается"); }
        vals.push(0); items.push({ label: "Максимальное (" + v[0].h + "p)" });
        for (k = 0; k < v.length; k++) { vals.push(v[k].h); items.push({ label: v[k].h + "p" }); }
        vals.push(-1); items.push({ label: "Авто — по скорости интернета" });
        for (k = 0; k < vals.length; k++) { items[k].on = vals[k] === q; if (vals[k] === q) sel = k; }
        for (k = 0; k < items.length; k++) (function (val, label) {
            items[k].run = function () {
                sset("q", val);
                hls.currentLevel = levelFor(val); // -1 = авто
                closeMenu();
                toast("Качество: " + label);
                showPanel();
                setTimeout(updateInfo, 1500);
            };
        })(vals[k], items[k].label);
        openMenu("Качество", items, sel);
    }
    function audioMenu() {
        var a = audioTracks(), items = [], k;
        if (a.length < 2) { closeMenu(); return toast(a.length ? "У этого видео одна звуковая дорожка" : "У этого видео одна звуковая дорожка"); }
        for (k = 0; k < a.length; k++) (function (i) {
            items.push({ label: a[i].label, on: hls.audioTrack === i, run: function () {
                hls.audioTrack = i;
                if (a[i].lang) sset("alang", a[i].lang); // следующие серии — с той же озвучкой
                closeMenu();
                toast("Звук: " + a[i].label);
                showPanel();
                setTimeout(updateInfo, 500);
            } });
        })(k);
        openMenu("Звуковая дорожка", items, hls.audioTrack);
    }

    /* ------------------------------- Пульт -------------------------------- */
    var BACK = { 8: 1, 27: 1, 461: 1, 10009: 1, 4: 1, 166: 1 };
    function grab() {
        try { window.focus(); } catch (e) { }
        try { document.body.setAttribute("tabindex", "-1"); document.body.focus(); } catch (e) { }
    }
    function exit() {
        save(false);
        closeMenu();
        // Меню «Кинозала» само закроет плеер и обновит карточку («Продолжить с …»).
        TVXVideoPlugin.executeAction("interaction:commit:message:kexit");
    }
    function togglePause() {
        if (!player) return;
        if (player.paused) player.play(); else player.pause();
        showPanel();
    }
    function seekBy(back) {
        if (!player || !(player.duration > 0)) return;
        var now = new Date().getTime();
        // Держат кнопку (повторы чаще 300 мс) — шаг растёт.
        seekRepeat = now - lastSeekKey < 300 ? seekRepeat + 1 : 0;
        lastSeekKey = now;
        var step = seekRepeat < 4 ? 10 : seekRepeat < 12 ? 30 : seekRepeat < 25 ? 60 : 180;
        var from = seekTarget >= 0 ? seekTarget : player.currentTime;
        seekTarget = Math.max(0, Math.min(player.duration - 1, from + (back ? -step : step)));
        $("seek").innerHTML = (back ? "◄◄&nbsp; " : "►►&nbsp; ") + time(seekTarget);
        show("seek", true);
        showPanel();
        if (seekHintTimer) clearTimeout(seekHintTimer);
        seekHintTimer = setTimeout(function () { show("seek", false); }, 1200);
        // Перематываем, когда кнопку отпустили (пауза между повторами) — не дёргаем поток на каждом шаге.
        if (seekTimer) clearTimeout(seekTimer);
        seekTimer = setTimeout(function () {
            seekTimer = null;
            if (player && seekTarget >= 0) { player.currentTime = seekTarget; }
            seekTarget = -1;
        }, 450);
    }
    function onKey(e) {
        var c = e.keyCode;
        if (BACK[c]) {
            e.preventDefault(); e.stopPropagation();
            if (menu) closeMenu(); else exit();
            return;
        }
        if (menu) {
            e.preventDefault(); e.stopPropagation();
            if (c === 38) menu.sel = (menu.sel + menu.items.length - 1) % menu.items.length;
            else if (c === 40) menu.sel = (menu.sel + 1) % menu.items.length;
            else if (c === 13) return menu.items[menu.sel].run();
            else if (c === 37) return closeMenu();
            drawMenu();
            return;
        }
        switch (c) {
            case 13: case 179: case 10252: togglePause(); break;            // OK / Play-Pause
            case 415: if (player) player.play(); showPanel(); break;           // Play
            case 19: if (player) player.pause(); showPanel(); break;           // Pause
            case 37: case 412: seekBy(true); break;                            // ◄ / Rewind
            case 39: case 417: seekBy(false); break;                           // ► / FastForward
            case 38: case 40: settingsMenu(); break;                           // ▲ ▼ — качество и звук
            default: return; // громкость и прочее — системе
        }
        e.preventDefault(); e.stopPropagation();
    }

    /* ------------------------------- Видео -------------------------------- */
    function onPlaying() {
        TVXVideoPlugin.stopLoading();
        TVXVideoPlugin.setState(TVXVideoState.PLAYING);
        updatePause();
    }
    function onPaused() {
        // О паузе MSX не сообщаем: на смену состояния он показывает свою панель поверх нашей.
        TVXVideoPlugin.stopLoading();
        updatePause();
        save(false);
    }
    function onReady() {
        if (!player) return;
        TVXVideoPlugin.stopLoading();
        if (!started) {
            started = true;
            TVXVideoPlugin.executeAction("player:hide"); // сейчас покажем свою панель — панели MSX быть не должно
            TVXVideoPlugin.applyVolume();
            TVXVideoPlugin.startPlayback(true);
            showPanel();
        }
    }
    function onError() {
        if (!player || !player.error || hls) return;
        TVXVideoPlugin.stopLoading();
        TVXVideoPlugin.error("Ошибка видео (код " + player.error.code + ")");
    }
    function onEnded() {
        if (ended) return;
        ended = true;
        save(true);
        // Сериал: MSX сам включит следующую серию (playlist); фильм — закрываем плеер и обновляем карточку.
        if (hasNext) TVXVideoPlugin.stopPlayback();
        else TVXVideoPlugin.executeAction("interaction:commit:message:kexit");
    }
    function startHls(url) {
        hls = new Hls({ enableWorker: true, backBufferLength: 30, startPosition: startPos > 0 ? startPos : -1, capLevelToPlayerSize: false });
        hls.on(Hls.Events.MANIFEST_PARSED, function () {
            var lv = levelFor(qPref());
            if (lv >= 0) { hls.startLevel = lv; hls.currentLevel = lv; }
            pickAudio();
            updateInfo();
        });
        hls.on(Hls.Events.LEVEL_SWITCHED, updateInfo);
        hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, function () { pickAudio(); updateInfo(); });
        hls.on(Hls.Events.AUDIO_TRACK_SWITCHED, updateInfo);
        hls.on(Hls.Events.ERROR, function (ev, data) {
            if (!hls || !data || !data.fatal) return;
            if (data.type === Hls.ErrorTypes.NETWORK_ERROR && netRetries < 5) {
                netRetries++;
                hls.startLoad();
            } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !mediaRecovered) {
                mediaRecovered = true;
                hls.recoverMediaError();
            } else {
                TVXVideoPlugin.stopLoading();
                TVXVideoPlugin.error("Фильм не воспроизводится: " + (data.details || "ошибка"));
            }
        });
        hls.loadSource(url);
        hls.attachMedia(player);
    }

    this.init = function () {
        player = $("player");
        player.addEventListener("canplay", onReady);
        player.addEventListener("error", onError);
        player.addEventListener("ended", onEnded);
        player.addEventListener("waiting", function () { TVXVideoPlugin.startLoading(); });
        player.addEventListener("playing", onPlaying);
        player.addEventListener("pause", onPaused);
        player.addEventListener("seeked", function () { TVXVideoPlugin.stopLoading(); updateProgress(); });
    };
    this.ready = function () {
        var url = P.get("url") || "";
        $("title").innerHTML = String(P.get("t") || "").replace(/[<>&]/g, "");
        if (!url) return TVXVideoPlugin.warn("Нет адреса видео");
        document.addEventListener("keydown", onKey, true);
        // Фокус ушёл к MSX (например, показалась его панель) — забираем обратно: всё управление здесь.
        window.addEventListener("blur", function () { setTimeout(grab, 200); });
        grab();
        TVXVideoPlugin.executeAction("player:hide"); // панель MSX, открытая при запуске
        TVXVideoPlugin.startLoading();
        if (window.Hls && Hls.isSupported()) startHls(url);
        else {
            player.src = url;
            if (startPos > 0) player.addEventListener("loadedmetadata", function f() { player.removeEventListener("loadedmetadata", f); player.currentTime = startPos; });
            player.load();
        }
        saveTimer = setInterval(function () { if (player && !player.paused) save(false); }, 5000);
    };
    this.dispose = function () {
        save(false);
        if (saveTimer) clearInterval(saveTimer);
        document.removeEventListener("keydown", onKey, true);
        if (hls) { try { hls.destroy(); } catch (e) { } hls = null; }
        if (player) { try { player.pause(); player.removeAttribute("src"); player.load(); } catch (e) { } player = null; }
    };
    this.play = function () { if (player) player.play(); };
    this.pause = function () { if (player) player.pause(); };
    this.stop = function () { save(false); if (player) player.pause(); };
    this.getDuration = function () { return player && isFinite(player.duration) ? player.duration : 0; };
    this.getPosition = function () { return player ? player.currentTime : 0; };
    this.setPosition = function (p) { if (player) player.currentTime = p; };
    this.setVolume = function (v) { if (player) player.volume = v / 100; };
    this.getVolume = function () { return player ? player.volume * 100 : 100; };
    this.setMuted = function (m) { if (player) player.muted = m; };
    this.isMuted = function () { return player ? player.muted : false; };
    this.getSpeed = function () { return 1; };
    this.setSpeed = function () { };
    /** «pl» — MSX открыл свою панель: сразу убираем, у «Кинозала» панель своя. «fg» — снова только видео. Кнопки всегда наши. */
    this.handleData = function (data) {
        if (data && data.message === "pl") TVXVideoPlugin.executeAction("player:hide");
        grab();
    };
    this.getUpdateData = function () {
        return { position: this.getPosition(), duration: this.getDuration(), speed: 1 };
    };
}

/** Системное время поверх видео: ?clk=tl|tr|bl|br (нет параметра — часы выключены). Как в video.js. */
function startClock() {
    var m = /[?&]clk=(tl|tr|bl|br)(&|$)/.exec(window.location.search), el = document.getElementById("clock");
    if (!m || !el) return;
    el.className = m[1];
    el.style.display = "block";
    function two(n) { return (n < 10 ? "0" : "") + n; }
    function tick() {
        var d = new Date();
        el.innerHTML = two(d.getHours()) + ":" + two(d.getMinutes());
        setTimeout(tick, 1000 * (60 - d.getSeconds()) + 50);
    }
    tick();
}

TVXPluginTools.onReady(function () {
    startClock();
    TVXVideoPlugin.setupPlayer(new KinoVideo());
    TVXVideoPlugin.init();
});
