/*
 * Видеоплагин IPTV Player для MSX (ES5).
 * 1) hls.js 1.7 — понимает HEVC и AC-3 внутри MPEG-TS (в плагине MSX стоит 1.5.8 без HEVC-TS).
 * 2) Если браузер телевизора не принимает кодек через MSE (нет картинки или ошибка кодека) —
 *    автоматически переключаемся на встроенный HLS-плеер телевизора (<video src>), который
 *    использует аппаратные декодеры (на Hisense VIDAA он обычно умеет HEVC и AC-3).
 * Параметры: ?url=<поток>&e=auto|native
 */
function IptvVideo() {
    var player = null, hls = null, url = "", engine = "", started = false, ended = false;
    var hasVideo = false, mediaRecovered = false, netRetries = 0, picTimer = null, nativeTried = false;

    function log(t) { TVXVideoPlugin.debug("IPTV video: " + t); }
    function note(t) { if (typeof TVXVideoPlugin.warn === "function") TVXVideoPlugin.warn(t); else log(t); }
    function clearPic() { if (picTimer) { clearTimeout(picTimer); picTimer = null; } }

    function onWaiting() { TVXVideoPlugin.startLoading(); }
    function onPlaying() {
        TVXVideoPlugin.stopLoading();
        TVXVideoPlugin.setState(TVXVideoState.PLAYING);
        // Звук есть, а картинки нет -> видеокодек не принят. Пробуем встроенный плеер.
        clearPic();
        if (engine === "hls") picTimer = setTimeout(function () {
            picTimer = null;
            if (player && engine === "hls" && hasVideo && !player.videoWidth) fallback("нет картинки (видеокодек)");
        }, 6000);
    }
    function onPaused() { TVXVideoPlugin.stopLoading(); TVXVideoPlugin.setState(TVXVideoState.PAUSED); }
    function onContinue() { TVXVideoPlugin.stopLoading(); }
    function onReady() {
        if (!player) return;
        if (!started) {
            started = true;
            log("ready (" + engine + ")");
            TVXVideoPlugin.applyVolume();
            TVXVideoPlugin.stopLoading();
            TVXVideoPlugin.startPlayback(true);
        } else {
            TVXVideoPlugin.stopLoading();
            try { player.play(); } catch (e) {}
        }
    }
    function onError() {
        if (!player || !player.error) return;
        var code = player.error.code;
        if (engine === "hls") { fallback("ошибка " + code); return; }
        TVXVideoPlugin.stopLoading();
        TVXVideoPlugin.error(code === 3 || code === 4
            ? "Телевизор не может воспроизвести формат этого канала (код " + code + ")"
            : "Ошибка видео (код " + code + ")");
    }
    function onEnded() { if (!ended) { ended = true; TVXVideoPlugin.stopPlayback(); } }

    function destroyHls() {
        if (hls) { try { hls.destroy(); } catch (e) {} hls = null; }
    }
    function startNative() {
        engine = "native";
        nativeTried = true;
        log("native " + (player.canPlayType ? player.canPlayType("application/vnd.apple.mpegurl") : "?"));
        player.src = url;
        player.load();
    }
    function fallback(reason) {
        clearPic();
        if (nativeTried) {
            TVXVideoPlugin.stopLoading();
            TVXVideoPlugin.error("Канал не воспроизводится: " + reason);
            return;
        }
        note("Встроенный плеер телевизора: " + reason);
        destroyHls();
        try { player.removeAttribute("src"); player.load(); } catch (e) {}
        TVXVideoPlugin.startLoading();
        startNative();
    }
    function startHls() {
        engine = "hls";
        hls = new Hls({ enableWorker: true, lowLatencyMode: false, backBufferLength: 30 });
        hls.subtitleDisplay = false;
        hls.on(Hls.Events.BUFFER_CODECS, function (ev, data) {
            if (data && data.video) hasVideo = true;
            log("codecs " + (data && data.video ? data.video.codec : "-") + " / " + (data && data.audio ? data.audio.codec : "-"));
        });
        hls.on(Hls.Events.ERROR, function (ev, data) {
            if (!hls || !data) return;
            var d = data.details, E = Hls.ErrorDetails;
            if (d === E.BUFFER_ADD_CODEC_ERROR || d === E.BUFFER_INCOMPATIBLE_CODECS_ERROR || d === E.MANIFEST_INCOMPATIBLE_CODECS_ERROR) {
                fallback("кодек не поддерживается браузером");
                return;
            }
            if (!data.fatal) return;
            if (data.type === Hls.ErrorTypes.NETWORK_ERROR && netRetries < 3) {
                netRetries++;
                log("network error, retry " + netRetries);
                hls.startLoad();
            } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !mediaRecovered) {
                mediaRecovered = true;
                hls.recoverMediaError();
            } else {
                fallback(data.details || "ошибка");
            }
        });
        hls.loadSource(url);
        hls.attachMedia(player);
    }

    this.init = function () {
        player = document.getElementById("player");
        player.addEventListener("canplay", onReady);
        player.addEventListener("error", onError);
        player.addEventListener("ended", onEnded);
        player.addEventListener("waiting", onWaiting);
        player.addEventListener("play", onContinue);
        player.addEventListener("playing", onPlaying);
        player.addEventListener("pause", onPaused);
        player.addEventListener("seeked", onContinue);
        player.addEventListener("abort", onContinue);
    };
    this.ready = function () {
        if (!player) { TVXVideoPlugin.error("Плеер не инициализирован"); return; }
        url = TVXServices.urlParams.get("url") || "";
        if (!url) { TVXVideoPlugin.warn("Нет адреса потока"); return; }
        TVXVideoPlugin.startLoading();
        if (TVXServices.urlParams.get("e") !== "native" && window.Hls && Hls.isSupported()) startHls();
        else startNative();
    };
    this.dispose = function () {
        clearPic();
        destroyHls();
        if (player) {
            player.removeEventListener("canplay", onReady);
            player.removeEventListener("error", onError);
            player.removeEventListener("ended", onEnded);
            player.removeEventListener("waiting", onWaiting);
            player.removeEventListener("play", onContinue);
            player.removeEventListener("playing", onPlaying);
            player.removeEventListener("pause", onPaused);
            player.removeEventListener("seeked", onContinue);
            player.removeEventListener("abort", onContinue);
            try { player.pause(); player.removeAttribute("src"); player.load(); } catch (e) {}
            player = null;
        }
    };
    this.play = function () { if (player) player.play(); };
    this.pause = function () { if (player) player.pause(); };
    this.stop = function () { if (player) player.pause(); };
    this.getDuration = function () { return player ? player.duration : 0; };
    this.getPosition = function () { return player ? player.currentTime : 0; };
    this.setPosition = function (p) { if (player) player.currentTime = p; };
    this.setVolume = function (v) { if (player) player.volume = v / 100; };
    this.getVolume = function () { return player ? player.volume * 100 : 100; };
    this.setMuted = function (m) { if (player) player.muted = m; };
    this.isMuted = function () { return player ? player.muted : false; };
    this.getSpeed = function () { return player ? player.playbackRate : 1; };
    this.setSpeed = function (s) { if (player) player.playbackRate = s; };
    this.getUpdateData = function () {
        return { position: this.getPosition(), duration: this.getDuration(), speed: this.getSpeed() };
    };
}

TVXPluginTools.onReady(function () {
    TVXVideoPlugin.setupPlayer(new IptvVideo());
    TVXVideoPlugin.init();
});
