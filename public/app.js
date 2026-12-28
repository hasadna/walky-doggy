'use strict';
// Walky Doggy page: form ⇄ URL parameters, geolocation (phones only), /api/window, rendering, radar map.
// URL parameters (all optional): loc=gps | city=<IMS id> | lat=&lon=, dur (min), hrs (hours), max (%)

(function () {
    const $ = id => document.getElementById(id);
    const form = $('form'), citySel = $('city'), gpsNote = $('gps-note');
    const TZ = 'Asia/Jerusalem';
    const timeFmt = new Intl.DateTimeFormat('he-IL', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false });
    const dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });

    // ── Device ──────────────────────────────────────────────────────
    // Phones and tablets have GPS; on a computer the browser's location is a rough guess from the
    // network, so there we offer cities (and pinned places) only.
    const UA = navigator.userAgent;
    const IOS = /iPhone|iPad|iPod/.test(UA) || (/Macintosh/.test(UA) && navigator.maxTouchPoints > 1);   // iPadOS says "Macintosh"
    const ANDROID = /Android/.test(UA);
    const MOBILE = IOS || ANDROID || navigator.userAgentData?.mobile === true || /Mobile|Opera Mini|IEMobile/.test(UA);

    let phoneUrl = null;
    let cities = [];
    let fixedPoint = null;      // lat/lon given in the URL (a saved place, e.g. home)
    let lastGps = null;         // last device position, offered for pinning into the link
    let permState = 'unknown';  // geolocation permission: granted | prompt | denied | unknown

    // ── Hebrew text helpers ─────────────────────────────────────────
    function hhmm(ms, nowMs) {
        const t = timeFmt.format(new Date(ms));
        return dayFmt.format(new Date(ms)) === dayFmt.format(new Date(nowMs)) ? t : `מחר ב־${t}`;
    }
    function dur(mins) {
        mins = Math.max(0, Math.round(mins / 5) * 5);
        const h = Math.floor(mins / 60), m = mins % 60;
        const hs = h === 0 ? '' : h === 1 ? 'שעה' : h === 2 ? 'שעתיים' : `${h} שעות`;
        if (!h) return m === 15 ? 'רבע שעה' : `${m} דק׳`;
        if (!m) return hs;
        if (m === 30) return `${hs} וחצי`;
        if (m === 15) return `${hs} ורבע`;
        return `${hs} ו־${m} דק׳`;
    }
    const inHours = h => (h === 1 ? 'בשעה הקרובה' : h === 2 ? 'בשעתיים הקרובות' : `ב־${h} השעות הקרובות`);

    // ── Form ⇄ URL ──────────────────────────────────────────────────
    function ensureOption(sel, value, label) {
        if (![...sel.options].some(o => o.value === value)) sel.add(new Option(label, value));
        sel.value = value;
    }
    let desktopGpsLink = false;    // a "my location" link opened on a computer
    function readUrl() {
        const q = new URLSearchParams(location.search);
        const num = (k, lo, hi) => { const v = q.get(k); return v && /^\d+$/.test(v) && +v >= lo && +v <= hi ? v : null; };
        const d = num('dur', 5, 360), h = num('hrs', 1, 24), m = num('max', 0, 100);
        if (d) ensureOption($('dur'), d, dur(+d));
        if (h) ensureOption($('hrs'), h, `${h} שעות`);
        if (m) ensureOption($('max'), m, `${m}%`);
        const lat = parseFloat(q.get('lat')), lon = parseFloat(q.get('lon'));
        if (q.get('city')) { setLoc('city'); citySel.dataset.want = q.get('city'); return true; }
        if (Number.isFinite(lat) && Number.isFinite(lon)) { fixedPoint = { lat, lon }; setLoc('gps'); return true; }
        if (MOBILE) { setLoc('gps'); return q.get('loc') === 'gps'; }
        desktopGpsLink = q.get('loc') === 'gps';
        setLoc('city');
        return false;
    }
    function currentParams() {
        const q = new URLSearchParams();
        if (form.loc.value === 'city' && citySel.value) q.set('city', citySel.value);
        else if (form.loc.value === 'gps' && fixedPoint) { q.set('lat', fixedPoint.lat.toFixed(3)); q.set('lon', fixedPoint.lon.toFixed(3)); }
        else if (form.loc.value === 'gps') q.set('loc', 'gps');
        q.set('dur', $('dur').value);
        q.set('hrs', $('hrs').value);
        if ($('max').value !== '10') q.set('max', $('max').value);
        return q;
    }
    function writeUrl() {
        history.replaceState(null, '', '?' + currentParams());
    }
    function setLoc(v) {
        form.loc.value = v;
        citySel.hidden = v !== 'city';
        // The location choice: "my location" on phones; on computers only when the link has a pinned place
        $('loc-seg').hidden = !MOBILE && !fixedPoint;
        $('gps-label').textContent = fixedPoint ? '📌 המקום השמור' : '📍 המיקום שלי';
        updateGpsNote();
        updatePermHelp();
    }
    function updateGpsNote() {
        const gps = form.loc.value === 'gps';
        gpsNote.replaceChildren();
        if (gps && fixedPoint) {
            gpsNote.append('נעשה שימוש במקום שנשמר בקישור. ');
            if (MOBILE) {
                const b = document.createElement('button');
                b.type = 'button'; b.className = 'inline-btn'; b.textContent = 'להשתמש במיקום הנוכחי במקום';
                b.addEventListener('click', () => { fixedPoint = null; setLoc('gps'); updatePin(); writeUrl(); });
                gpsNote.append(b);
            }
        } else if (gps && !window.isSecureContext) {
            gpsNote.append('הדפדפן מאפשר שימוש במיקום רק בחיבור מאובטח (HTTPS).');
            if (phoneUrl && phoneUrl.startsWith('https:')) {
                const a = document.createElement('a');
                a.href = phoneUrl + '/?' + currentParams();
                a.textContent = ' לפתיחה בחיבור מאובטח';
                gpsNote.append(a);
            } else gpsNote.append(' אפשר לבחור עיר מהרשימה.');
        } else if (!gps && desktopGpsLink) {
            gpsNote.append('במחשב אין GPS, ולכן בוחרים עיר. ');
        }
        gpsNote.hidden = !gpsNote.childNodes.length;
    }

    // ── Location permission ─────────────────────────────────────────
    // The Permissions API tells us in advance whether location is blocked (Safari 16+, Chrome, Firefox).
    // It can't see every block (e.g. Location Services off in iOS settings), so a denial from
    // getCurrentPosition also opens the instructions.
    async function watchPermission() {
        if (!MOBILE || !navigator.permissions?.query) return;
        try {
            const status = await navigator.permissions.query({ name: 'geolocation' });
            permState = status.state;
            status.onchange = () => { permState = status.state; updatePermHelp(); };
        } catch (e) { /* not supported: find out when asking */ }
        updatePermHelp();
    }
    function updatePermHelp(open) {
        const show = MOBILE && form.loc.value === 'gps' && !fixedPoint && permState === 'denied';
        const box = $('perm-help');
        box.hidden = !show;
        if (show && open) box.open = true;
    }
    function fillPermSteps() {
        const iosBrowser = /CriOS/.test(UA) ? 'chrome' : /FxiOS/.test(UA) ? 'firefox' : /EdgiOS/.test(UA) ? 'edge' : 'safari';
        const en = s => `<span class="en" dir="ltr">(${s})</span>`;
        let html;
        if (IOS && iosBrowser === 'safari') {
            html = `
                <h3>1. הגדרה כללית ל־Safari (פעם אחת)</h3>
                <ol>
                    <li>הגדרות ← פרטיות ואבטחה ← שירותי מיקום: לוודא שהמתג פועל. ${en('Settings › Privacy &amp; Security › Location Services')}</li>
                    <li>באותו מסך, ברשימה: ״אתרי Safari״ ← ״בזמן השימוש ביישום״. ${en('Safari Websites › While Using the App')}</li>
                </ol>
                <h3>2. הרשאה לאתר הזה</h3>
                <ol>
                    <li>ב־Safari, ללחוץ על סמל ההגדרות שליד הכתובת (aA או ☰) ← ״הגדרות אתר״ ← ״מיקום״ ← ״לאפשר״. ${en('Website Settings › Location › Allow')}</li>
                    <li>לרענן את העמוד וללחוץ שוב על ״מצא עכשיו״.</li>
                </ol>
                <p class="note">ההרשאה בשלב 2 היא לכל אתר בנפרד. ברירת המחדל לכל האתרים נמצאת ב: הגדרות ← אפליקציות ← Safari ← מיקום. ${en('Settings › Apps › Safari › Location')}</p>`;
        } else if (IOS) {
            const name = { chrome: 'Chrome', firefox: 'Firefox', edge: 'Edge' }[iosBrowser];
            html = `
                <ol>
                    <li>הגדרות ← פרטיות ואבטחה ← שירותי מיקום: לוודא שהמתג פועל. ${en('Settings › Privacy &amp; Security › Location Services')}</li>
                    <li>הגדרות ← אפליקציות ← ${name} ← מיקום ← ״בזמן השימוש ביישום״. ${en(`Settings › Apps › ${name} › Location › While Using the App`)}</li>
                    <li>לרענן את העמוד וללחוץ שוב על ״מצא עכשיו״. ${name} ישאל אם לאפשר לאתר הזה. יש לאשר.</li>
                </ol>`;
        } else if (ANDROID) {
            html = `
                <ol>
                    <li>בשורת הכתובת, ללחוץ על הסמל שמשמאל לכתובת ← ״הרשאות״ ← ״מיקום״ ← ״לאפשר״. ${en('Permissions › Location › Allow')}</li>
                    <li>אם עדיין לא עובד: בהגדרות הטלפון להפעיל ״מיקום״, ולוודא שלדפדפן יש הרשאת מיקום (הגדרות ← אפליקציות ← Chrome ← הרשאות ← מיקום). ${en('Settings › Apps › Chrome › Permissions › Location')}</li>
                    <li>לרענן את העמוד וללחוץ שוב על ״מצא עכשיו״.</li>
                </ol>`;
        } else {
            html = `<ol><li>ללחוץ על סמל המנעול או ההגדרות שליד הכתובת ← ״מיקום״ ← ״לאפשר״, ולרענן את העמוד.</li></ol>`;
        }
        html += '<p class="note">ההרשאה נשמרת לפי כתובת האתר המלאה. אם הכתובת משתנה (למשל כתובת ה־IP של המחשב שמריץ את השירות), הדפדפן ישאל שוב. בינתיים אפשר לבחור עיר מהרשימה.</p>';
        $('perm-steps').innerHTML = html;   // static text only
    }

    // ── Data ────────────────────────────────────────────────────────
    async function loadCities() {
        try {
            const r = await fetch('api/cities');
            if (!r.ok) throw new Error();
            cities = await r.json();
            citySel.replaceChildren(new Option('בחרו עיר…', ''), ...cities.map(c => new Option(c.name, String(c.id))));
            if (citySel.dataset.want) citySel.value = citySel.dataset.want;
        } catch (e) {
            citySel.replaceChildren(new Option('לא ניתן לטעון את רשימת הערים', ''));
        }
    }
    class LocationError extends Error {}
    function position() {
        return new Promise((resolve, reject) => {
            if (!navigator.geolocation) return reject(new LocationError('הדפדפן לא תומך באיתור מיקום. אפשר לבחור עיר.'));
            navigator.geolocation.getCurrentPosition(
                p => { permState = 'granted'; resolve({ lat: p.coords.latitude, lon: p.coords.longitude }); },
                e => {
                    if (e.code === 1) {
                        permState = 'denied';
                        updatePermHelp(true);
                        return reject(new LocationError('הגישה למיקום חסומה. ההוראות לאישור נמצאות למעלה. בינתיים אפשר לבחור עיר.'));
                    }
                    reject(new LocationError('לא הצלחנו לאתר את המיקום. נסו שוב או בחרו עיר.'));
                },
                { enableHighAccuracy: false, timeout: 15000, maximumAge: 5 * 60000 });
        });
    }

    async function find() {
        writeUrl();
        const btn = $('go');
        btn.disabled = true; btn.textContent = 'מחפש…';
        try {
            const q = currentParams();
            q.delete('loc');
            let point;
            if (form.loc.value === 'city') {
                if (!citySel.value) throw new Error('בחרו עיר מהרשימה.');
                const c = cities.find(x => String(x.id) === citySel.value);
                if (c) point = c;
            } else if (fixedPoint) {
                point = fixedPoint;
            } else {
                if (!window.isSecureContext) throw new Error('כדי להשתמש במיקום הנוכחי יש לפתוח את העמוד בחיבור מאובטח (HTTPS), או לבחור עיר.');
                point = lastGps = await position();
                q.set('lat', point.lat.toFixed(4)); q.set('lon', point.lon.toFixed(4));
                updatePermHelp();
            }
            const r = await fetch('api/window?' + q);
            const data = await r.json().catch(() => ({}));
            if (!r.ok) throw new Error(errorText(data.error));
            render(data);
            if (point) radar.focus(point.lat, point.lon);
            updatePin();
        } catch (e) {
            showError(e.message);
        } finally {
            btn.disabled = false; btn.textContent = 'מצא עכשיו';
        }
    }
    function errorText(err) {
        if (/outside Israel/.test(err || '')) return 'המיקום נמצא מחוץ לישראל. השירות פועל בישראל בלבד.';
        if (/unknown city/.test(err || '')) return 'העיר לא נמצאה ברשימה.';
        return 'לא הצלחנו לקבל נתוני מזג אוויר כרגע. נסו שוב בעוד כמה דקות.';
    }

    // ── Rendering ───────────────────────────────────────────────────
    function showError(msg) {
        $('result').hidden = false;
        $('headline').textContent = '😕 ' + msg;
        $('sub').textContent = '';
        $('timeline').hidden = true;
        document.querySelector('.legend').hidden = true;
    }

    function render(d) {
        const { now, result: r, request: req } = d;
        $('result').hidden = false;
        $('timeline').hidden = false;
        document.querySelector('.legend').hidden = false;
        $('legend-win').hidden = r.type === 'none';
        const horizonEnd = d.slots.length ? d.slots[d.slots.length - 1].end : now;
        let head, sub;
        if (r.type === 'window') {
            const until = r.openEnded ? `יבש לפחות עד ${hhmm(r.runEnd, now)} (סוף הטווח)` : `צפוי להישאר יבש עד ${hhmm(r.runEnd, now)}`;
            if (r.start - now < 5 * 60000) {
                head = '✅ אפשר לצאת עכשיו!';
                sub = until + '.';
            } else {
                head = `🕒 אפשר לצאת ב־${hhmm(r.start, now)}`;
                sub = `בעוד ${dur((r.start - now) / 60000)} · ${until} (${dur((r.runEnd - r.start) / 60000)}).`;
            }
        } else if (r.type === 'longest') {
            head = `⚠️ אין ${dur(req.dur)} בלי גשם ${inHours(req.hrs)}`;
            const from = r.start - now < 5 * 60000 ? 'עכשיו' : hhmm(r.start, now);
            sub = `ההפסקה היבשה הארוכה ביותר: ${from} – ${hhmm(r.end, now)} (${dur((r.end - r.start) / 60000)}).`;
        } else {
            head = `🌧️ צפוי גשם לאורך כל הזמן ${inHours(req.hrs)}`;
            sub = `אין אף פרק זמן עם סיכוי לגשם של עד ${req.max}%.`;
        }
        $('headline').textContent = head;
        $('sub').textContent = sub;

        drawTimeline(d.slots, now, horizonEnd, req.max / 100, r);
    }

    function drawTimeline(slots, start, end, maxP, r) {
        const span = end - start || 1, bars = $('bars'), ticks = $('ticks');
        const pct = t => ((t - start) / span) * 100;
        bars.replaceChildren();
        for (const s of slots) {
            const b = document.createElement('i');
            const dry = s.p != null && s.p <= maxP;
            b.className = 'bar ' + (s.p == null ? 'unknown' : dry ? 'dry' : 'wet');
            b.style.insetInlineStart = pct(s.start) + '%';
            b.style.width = (pct(s.end) - pct(s.start)) + '%';
            if (!dry && s.p != null) b.style.opacity = String(0.35 + 0.65 * s.p);
            b.title = `${timeFmt.format(new Date(s.start))}: ${s.p == null ? 'אין נתונים' : Math.round(s.p * 100) + '%'}`;
            bars.append(b);
        }
        // the found window: a frame on the bar and a solid line under it
        const line = $('win-line');
        line.replaceChildren();
        if (r.type === 'window' || r.type === 'longest') {
            const from = pct(r.start) + '%', width = Math.max(1.5, pct(r.end) - pct(r.start)) + '%';
            const w = document.createElement('i');
            w.className = 'win';
            w.style.insetInlineStart = from; w.style.width = width;
            bars.append(w);
            const l = document.createElement('i');
            l.style.insetInlineStart = from; l.style.width = width;
            line.append(l);
        }
        // hour ticks: at most ~7 labels, kept inside the bar
        ticks.replaceChildren();
        const hours = span / 3600000, step = [1, 2, 3, 4, 6].find(s => hours / s <= 6.5) || 6;
        const first = Math.ceil(start / 3600000) * 3600000;
        for (let t = first; t < end; t += 3600000) {
            const hourOfDay = Number(timeFmt.format(new Date(t)).slice(0, 2));
            if (hourOfDay % step) continue;
            if (pct(t) < 4 || pct(t) > 96) continue;
            const k = document.createElement('span');
            k.textContent = timeFmt.format(new Date(t));
            k.style.insetInlineStart = pct(t) + '%';
            ticks.append(k);
        }
    }

    // ── Radar map (Leaflet + IMS radar frames through our server) ───
    const radar = (() => {
        const L = window.L;
        if (!L) return { start() {}, focus() {} };
        let map = null, overlays = [], frames = [], idx = 0, timer = null, marker = null;
        const btn = $('radar-play');

        function init() {
            $('radar').hidden = false;
            map = L.map('map', { scrollWheelZoom: false, zoomSnap: 0.5, attributionControl: true }).setView([31.5, 34.95], 7);
            map.attributionControl.setPrefix(false);
            // OpenStreetMap tiles (usage policy: attribution + a Referer, see Referrer-Policy in server.js)
            L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
                maxZoom: 13, minZoom: 6, referrerPolicy: 'strict-origin-when-cross-origin',
                attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> · מכ״ם &copy; IMS',
            }).addTo(map);
        }
        function show(i) {
            idx = i;
            overlays.forEach((o, k) => o.setOpacity(k === i ? 0.75 : 0));
            const last = i === frames.length - 1;
            $('radar-time').textContent = timeFmt.format(new Date(frames[i].t)) + (last ? ' · עכשיו' : '');
        }
        async function load() {
            const r = await fetch('api/radar');
            if (!r.ok) throw new Error('radar ' + r.status);
            const d = await r.json();
            if (!d.frames.length) throw new Error('no frames');
            if (frames.length && frames[frames.length - 1].id === d.frames[d.frames.length - 1].id) return;
            overlays.forEach(o => o.remove());
            frames = d.frames;
            overlays = frames.map(f => L.imageOverlay(`api/radar/${f.id}.png`, d.bounds, { opacity: 0, interactive: false, className: 'radar-img' }).addTo(map));
            show(frames.length - 1);
        }
        function stop() { clearInterval(timer); timer = null; btn.textContent = '▶'; btn.setAttribute('aria-label', 'הפעלת הנפשה'); }
        btn.addEventListener('click', () => {
            if (timer) { stop(); show(frames.length - 1); return; }
            if (frames.length < 2) return;
            btn.textContent = '⏸'; btn.setAttribute('aria-label', 'עצירת הנפשה');
            show(0);
            timer = setInterval(() => show(idx === frames.length - 1 ? 0 : idx + 1), 600);
        });

        return {
            async start() {
                try {
                    init();
                    await load();
                    setInterval(() => { if (!timer && !document.hidden) load().catch(() => {}); }, 5 * 60000);
                } catch (e) {
                    $('radar').hidden = true;
                }
            },
            focus(lat, lon) {
                if (!map) return;
                map.setView([lat, lon], 9);
                if (marker) marker.setLatLng([lat, lon]);
                else marker = L.circleMarker([lat, lon], { radius: 7, weight: 3, color: '#fff', fillColor: '#e0452b', fillOpacity: 1 }).addTo(map);
            },
        };
    })();

    // ── Sharing ─────────────────────────────────────────────────────
    $('copy').addEventListener('click', async () => {
        writeUrl();
        const btn = $('copy'), old = btn.textContent;
        try { await navigator.clipboard.writeText(location.href); btn.textContent = '✔️ הקישור הועתק'; }
        catch (e) { prompt('העתיקו את הקישור:', location.href); }
        setTimeout(() => { btn.textContent = old; }, 2000);
    });
    $('phone').addEventListener('click', () => {
        const q = currentParams();
        $('qr-img').src = 'api/qr.svg?' + q;
        $('qr-url').textContent = phoneUrl + '/?' + q;
        $('qr-dialog').showModal();
    });

    // "At my home": pin the last GPS fix (rounded to ~100 m) into the link
    function updatePin() {
        $('pin').hidden = !(lastGps && !fixedPoint && form.loc.value === 'gps');
    }
    $('pin').addEventListener('click', () => {
        fixedPoint = { lat: Math.round(lastGps.lat * 1000) / 1000, lon: Math.round(lastGps.lon * 1000) / 1000 };
        setLoc('gps'); writeUrl(); updatePin();
    });

    // ── Start ───────────────────────────────────────────────────────
    form.addEventListener('submit', e => { e.preventDefault(); find(); });
    form.addEventListener('change', e => {
        if (e.target.name === 'loc') setLoc(e.target.value);
        desktopGpsLink = false;
        updateGpsNote();
        updatePin();
        writeUrl();
    });

    fillPermSteps();
    const autoRun = readUrl();
    radar.start();
    fetch('api/info').then(r => r.json()).then(info => {
        phoneUrl = info.phoneUrl;
        if (phoneUrl && !MOBILE) $('phone').hidden = false;     // the phone QR is for computers
        updateGpsNote();
    }).catch(() => {});
    Promise.all([loadCities(), watchPermission()]).then(() => {
        if (!autoRun) return;
        const needsGps = form.loc.value === 'gps' && !fixedPoint;
        // a saved "my location" link asks for the location right away, unless it's known to be blocked
        if (!needsGps || (window.isSecureContext && permState !== 'denied')) find();
    });
})();
