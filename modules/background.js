/* background.js — the empty-chat home screen greeting.
   The pixel animations (Nimbus clouds, Selune water) were REMOVED 2026-11 at
   the user's request; the home screen is now plain theme background. This
   module keeps only the greeting: time-of-day text in the Settings language,
   rendered into #homeCenter (and the project cards under it re-painted via
   folders.js paintHome). CLASSIC script (window.SandpieHomeSky). */
(function () {
  'use strict';

  const GREETINGS = {
    en: ['Good morning', 'Good afternoon', 'Good evening', 'Good night'],
    es: ['Buenos días', 'Buenas tardes', 'Buenas tardes', 'Buenas noches'],
    ca: ['Bon dia', 'Bona tarda', 'Bona tarda', 'Bona nit'],
    gl: ['Bos días', 'Boas tardes', 'Boas tardes', 'Boas noites'],
    eu: ['Egun on', 'Arratsalde on', 'Arratsalde on', 'Gabon'],
    pt: ['Bom dia', 'Boa tarde', 'Boa noite', 'Boa noite'],
    fr: ['Bonjour', 'Bonjour', 'Bonsoir', 'Bonne nuit'],
    it: ['Buongiorno', 'Buon pomeriggio', 'Buonasera', 'Buonanotte'],
    de: ['Guten Morgen', 'Guten Tag', 'Guten Abend', 'Gute Nacht'],
    nl: ['Goedemorgen', 'Goedemiddag', 'Goedenavond', 'Goedenacht'],
    sv: ['God morgon', 'God eftermiddag', 'God kväll', 'God natt'],
    da: ['Godmorgen', 'God eftermiddag', 'Godaften', 'Godnat'],
    nb: ['God morgen', 'God ettermiddag', 'God kveld', 'God natt'],
    no: ['God morgen', 'God ettermiddag', 'God kveld', 'God natt'],
    fi: ['Hyvää huomenta', 'Hyvää päivää', 'Hyvää iltaa', 'Hyvää yötä'],
    pl: ['Dobry ranek', 'Dobry wieczór', 'Dobry wieczór', 'Dobranoc'],
    cs: ['Dobré ráno', 'Dobré odpoledne', 'Dobrý večer', 'Dobrou noc'],
    sk: ['Dobré ráno', 'Dobré popoludnie', 'Dobrý večer', 'Dobrú noc'],
    hu: ['Jó reggelt', 'Jó napot', 'Jó estét', 'Jó éjszakát'],
    ro: ['Bună dimineața', 'Bună ziua', 'Bună seara', 'Noapte bună'],
    el: ['Καλημέρα', 'Καλό απόγευμα', 'Καλησπέρα', 'Καληνύχτα'],
    tr: ['Günaydın', 'İyi günler', 'İyi akşamlar', 'İyi geceler'],
    ru: ['Доброе утро', 'Добрый день', 'Добрый вечер', 'Доброй ночи'],
    uk: ['Доброго ранку', 'Доброго дня', 'Доброго вечора', 'Доброї ночі'],
    bg: ['Добро утро', 'Добър ден', 'Добър вечер', 'Лека нощ'],
    sr: ['Добро јутро', 'Добар дан', 'Добро вече', 'Добро ноћ'],
    hr: ['Dobro jutro', 'Dobar dan', 'Dobra večer', 'Dobra noć'],
    sl: ['Dobro jutro', 'Dober dan', 'Dober večer', 'Lahko noč'],
    ar: ['صباح الخير', 'مساء الخير', 'مساء الخير', 'تصبح على خير'],
    he: ['בוקר טוב', 'צהריים טובים', 'ערב טוב', 'לילה טוב'],
    fa: ['صبح بخیر', 'ظهر بخیر', 'عصر بخیر', 'شب بخیر'],
    hi: ['सुप्रभात।', 'नमस्ते।', 'शुभ संध्या।', 'शुभ रात्रि।'],
    bn: ['সুপ্রভাত।', 'শুভ অপরাহ্ন।', 'শুভ সন্ধ্যা।', 'শুভ রাত্রি।'],
    id: ['Selamat pagi', 'Selamat siang', 'Selamat malam', 'Selamat malam'],
    ms: ['Selamat pagi', 'Selamat petang', 'Selamat malam', 'Selamat malam'],
    vi: ['Chào buổi sáng', 'Chào buổi chiều', 'Chào buổi tối', 'Chúc ngủ ngon'],
    th: ['อรุณสวัสดิ์', 'สวัสดีตอนบ่าย', 'สวัสดีตอนเย็น', 'ราตรีสวัสดิ์'],
    zh: ['早上好。', '下午好。', '晚上好。', '晚安。'],
    ja: ['おはようございます。', 'こんにちは。', 'こんばんは。', 'おやすみなさい。'],
    ko: ['좋은 아침입니다', '좋은 오후입니다', '좋은 저녁입니다', '안녕히 주무세요'],
    sw: ['Habari za asubuhi', 'Habari za mchana', 'Habari za jioni', 'Usiku mwema'],
    af: ['Goeie more', 'Goeie middag', 'Goeie naand', 'Goeie nag'],
    ga: ['Maidin mhaith', 'Tráthnóna maith', 'Tráthnóna maith', 'Oíche mhaith'],
    cy: ['Bore da', 'Prynhawn da', 'Noswaith dda', 'Nos da'],
    is: ['Góðan daginn', 'Góðan daginn', 'Gott kvöld', 'Góða nótt'],
    et: ['Tere hommikust', 'Tere päevast', 'Tere õhtust', 'Head ööd'],
    lv: ['Labrīt', 'Labdien', 'Labvakar', 'Ar labu nakti'],
    lt: ['Labas rytas', 'Laba diena', 'Labas vakaras', 'Labos nakties'],
    eo: ['Bonan matenon', 'Bonan posttagmezon', 'Bonan vesperon', 'Bonan nokton'],
    la: ['Bonum mane', 'Bonum meridiem', 'Bonum vesperum', 'Bonam noctem'],
  };
  function lang() {
    let code = '';
    try { code = (window.SandpieLanguage && SandpieLanguage.effective && SandpieLanguage.effective()) || ''; } catch (_) {}
    if (!code) { try { code = navigator.language || 'en'; } catch (_) { code = 'en'; } }
    return String(code).toLowerCase().split(/[-_]/)[0];
  }
  // 5–11 morning · 12–17 afternoon · 18–21 evening · 22–4 night
  function slot(h) { return h >= 5 && h < 12 ? 0 : h < 18 ? 1 : h < 22 ? 2 : 3; }
  // "Good afternoon, Ezequiel": the signed-in user's first name, once the account is known.
  function firstName() {
    try { const u = window.SandpieAccount && SandpieAccount.current && SandpieAccount.current(); const n = u && String(u.name || '').trim(); if (n) return n.split(/\s+/)[0]; } catch (_) {}
    return '';
  }
  function greetingText() { const g = (GREETINGS[lang()] || GREETINGS.en)[slot(new Date().getHours())]; const n = firstName(); return n ? g.replace(/[.।]+$/, '') + ', ' + n : g; }
  function updateGreeting() {
    const hc = document.getElementById('homeCenter'); if (!hc) return;
    let el = hc.querySelector('.home-greeting');
    if (!el) { el = document.createElement('div'); el.className = 'home-greeting'; hc.insertBefore(el, hc.firstChild); }
    const t = greetingText();
    if (el.textContent !== t) el.textContent = t;
    // The project cards under it (folders.js) follow the greeting into every (re)mounted home.
    try { if (window.SandpieFolders && SandpieFolders.paintHome) SandpieFolders.paintHome(); } catch (_) {}
  }

  function boot() {
    updateGreeting();
    // The home screen remounts as conversations come and go: re-render on any
    // pane change (same trigger the old canvas sync() used).
    const pane = document.getElementById('messages');
    if (pane) new MutationObserver(() => { updateGreeting(); }).observe(pane, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
    setInterval(updateGreeting, 60 * 1000);        // crosses a time-of-day boundary
    try { if (window.Sandpie && Sandpie.events) Sandpie.events.on('account:signedin', updateGreeting); } catch (_) {}   // the name arrives after sign-in
    // Settings → Language writes SandpieConfig['language']; re-greet at once.
    try { if (window.SandpieConfig && SandpieConfig.subscribe) SandpieConfig.subscribe('language', updateGreeting); } catch (_) {}
    try { if (window.SandpieConfig && SandpieConfig.ready) SandpieConfig.ready.then(updateGreeting); } catch (_) {}
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();

  window.SandpieHomeSky = { greeting: greetingText };
})();
