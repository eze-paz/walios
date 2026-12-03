// sandpie /modules/languages.js — SandpieLanguage: the language sandpie replies in.
//
// One source of truth for the reply language:
//  - a COMPLETE ISO 639-1 list (184 languages; native + English names) plus the
//    script/region variants that matter for LLM output: zh-Hans/zh-Hant, pt-BR/pt-PT,
//  - automatic detection of the browser/OS language on first run ('auto'),
//  - a system-message directive that forces the LLM to reply in the chosen
//    language unless the user explicitly asks otherwise (translation, etc.),
//    regardless of the language of materials read via tool calls.
//
// The directive is consumed by:
//  - conversations.js buildSystemPrompt() → appended to the per-turn system
//    message (covers every provider),
//  - conversations.js buildAgentConfig() → shipped as config.languageRule.
//
// Storage: SandpieConfig namespace 'language' when available, else plain
// localStorage 'sandpie-language'. Values: 'auto' | code ('es', 'zh-Hans', …).
//
// CLASSIC script (global window.SandpieLanguage). Load after config.js and
// before account.js (the Account settings panel hosts the picker).

const SandpieLanguage = (() => {
  'use strict';

  // ISO 639-1 (184) — generated from iso-codes; native names from CLDR
  // (Intl.DisplayNames); sorted by native name.
  const LANGUAGES = [
    { code: "ab", name: "Abkhazian", native: "Abkhazian" },
    { code: "aa", name: "Afar", native: "Afar" },
    { code: "af", name: "Afrikaans", native: "Afrikaans" },
    { code: "ak", name: "Akan", native: "Akan" },
    { code: "tw", name: "Akan", native: "Akan" },
    { code: "an", name: "Aragonese", native: "Aragonese" },
    { code: "av", name: "Avaric", native: "Avaric" },
    { code: "ae", name: "Avestan", native: "Avestan" },
    { code: "ay", name: "Aymara", native: "Aymara" },
    { code: "az", name: "Azerbaijani", native: "azərbaycan" },
    { code: "bm", name: "Bambara", native: "bamanakan" },
    { code: "su", name: "Sundanese", native: "Basa Sunda" },
    { code: "bh", name: "Bhojpuri", native: "Bhojpuri" },
    { code: "bi", name: "Bislama", native: "Bislama" },
    { code: "bs", name: "Bosnian", native: "bosanski" },
    { code: "br", name: "Breton", native: "brezhoneg" },
    { code: "ca", name: "Catalan", native: "català" },
    { code: "cs", name: "Czech", native: "čeština" },
    { code: "ch", name: "Chamorro", native: "Chamorro" },
    { code: "sn", name: "Shona", native: "chiShona" },
    { code: "cu", name: "Church Slavic", native: "Church Slavic" },
    { code: "co", name: "Corsican", native: "Corsican" },
    { code: "cr", name: "Cree", native: "Cree" },
    { code: "cy", name: "Welsh", native: "Cymraeg" },
    { code: "da", name: "Danish", native: "dansk" },
    { code: "se", name: "Northern Sami", native: "davvisámegiella" },
    { code: "de", name: "German", native: "Deutsch" },
    { code: "dv", name: "Divehi", native: "Divehi" },
    { code: "yo", name: "Yoruba", native: "Èdè Yorùbá" },
    { code: "et", name: "Estonian", native: "eesti" },
    { code: "en", name: "English", native: "English" },
    { code: "es", name: "Spanish", native: "español" },
    { code: "eo", name: "Esperanto", native: "Esperanto" },
    { code: "eu", name: "Basque", native: "euskara" },
    { code: "ee", name: "Ewe", native: "eʋegbe" },
    { code: "fj", name: "Fijian", native: "Fijian" },
    { code: "tl", name: "Filipino", native: "Filipino" },
    { code: "fo", name: "Faroese", native: "føroyskt" },
    { code: "fr", name: "French", native: "français" },
    { code: "fy", name: "Western Frisian", native: "Frysk" },
    { code: "ga", name: "Irish", native: "Gaeilge" },
    { code: "gv", name: "Manx", native: "Gaelg" },
    { code: "gd", name: "Scottish Gaelic", native: "Gàidhlig" },
    { code: "gl", name: "Galician", native: "galego" },
    { code: "ki", name: "Kikuyu", native: "Gikuyu" },
    { code: "gn", name: "Guarani", native: "Guarani" },
    { code: "ht", name: "Haitian Creole", native: "Haitian Creole" },
    { code: "ha", name: "Hausa", native: "Hausa" },
    { code: "hz", name: "Herero", native: "Herero" },
    { code: "ho", name: "Hiri Motu", native: "Hiri Motu" },
    { code: "hr", name: "Croatian", native: "hrvatski" },
    { code: "io", name: "Ido", native: "Ido" },
    { code: "ig", name: "Igbo", native: "Igbo" },
    { code: "rw", name: "Kinyarwanda", native: "Ikinyarwanda" },
    { code: "rn", name: "Rundi", native: "Ikirundi" },
    { code: "id", name: "Indonesian", native: "Indonesia" },
    { code: "ia", name: "Interlingua", native: "interlingua" },
    { code: "ie", name: "Interlingue", native: "Interlingue" },
    { code: "iu", name: "Inuktitut", native: "Inuktitut" },
    { code: "ik", name: "Inupiaq", native: "Inupiaq" },
    { code: "nd", name: "North Ndebele", native: "isiNdebele" },
    { code: "xh", name: "Xhosa", native: "IsiXhosa" },
    { code: "zu", name: "Zulu", native: "isiZulu" },
    { code: "is", name: "Icelandic", native: "íslenska" },
    { code: "it", name: "Italian", native: "italiano" },
    { code: "jv", name: "Javanese", native: "Jawa" },
    { code: "kl", name: "Kalaallisut", native: "kalaallisut" },
    { code: "kr", name: "Kanuri", native: "Kanuri" },
    { code: "kw", name: "Cornish", native: "kernewek" },
    { code: "sw", name: "Swahili", native: "Kiswahili" },
    { code: "kv", name: "Komi", native: "Komi" },
    { code: "kg", name: "Kongo", native: "Kongo" },
    { code: "kj", name: "Kuanyama", native: "Kuanyama" },
    { code: "ku", name: "Kurdish", native: "kurdî (kurmancî)" },
    { code: "la", name: "Latin", native: "Latin" },
    { code: "lv", name: "Latvian", native: "latviešu" },
    { code: "to", name: "Tongan", native: "lea fakatonga" },
    { code: "lb", name: "Luxembourgish", native: "Lëtzebuergesch" },
    { code: "lt", name: "Lithuanian", native: "lietuvių" },
    { code: "li", name: "Limburgish", native: "Limburgish" },
    { code: "ln", name: "Lingala", native: "lingála" },
    { code: "lg", name: "Ganda", native: "Luganda" },
    { code: "hu", name: "Hungarian", native: "magyar" },
    { code: "mg", name: "Malagasy", native: "Malagasy" },
    { code: "mt", name: "Maltese", native: "Malti" },
    { code: "mi", name: "Māori", native: "Māori" },
    { code: "mh", name: "Marshallese", native: "Marshallese" },
    { code: "ms", name: "Malay", native: "Melayu" },
    { code: "na", name: "Nauru", native: "Nauru" },
    { code: "nv", name: "Navajo", native: "Navajo" },
    { code: "ng", name: "Ndonga", native: "Ndonga" },
    { code: "nl", name: "Dutch", native: "Nederlands" },
    { code: "no", name: "Norwegian", native: "norsk" },
    { code: "nb", name: "Norwegian Bokmål", native: "norsk bokmål" },
    { code: "nn", name: "Norwegian Nynorsk", native: "norsk nynorsk" },
    { code: "ny", name: "Nyanja", native: "Nyanja" },
    { code: "uz", name: "Uzbek", native: "o‘zbek" },
    { code: "oc", name: "Occitan", native: "occitan" },
    { code: "oj", name: "Ojibwa", native: "Ojibwa" },
    { code: "om", name: "Oromo", native: "Oromoo" },
    { code: "pi", name: "Pali", native: "Pali" },
    { code: "pl", name: "Polish", native: "polski" },
    { code: "pt", name: "Portuguese", native: "português" },
    { code: "ff", name: "Fula", native: "Pulaar" },
    { code: "ro", name: "Romanian", native: "română" },
    { code: "rm", name: "Romansh", native: "rumantsch" },
    { code: "qu", name: "Quechua", native: "Runasimi" },
    { code: "sm", name: "Samoan", native: "Samoan" },
    { code: "sg", name: "Sango", native: "Sängö" },
    { code: "sc", name: "Sardinian", native: "sardu" },
    { code: "st", name: "Southern Sotho", native: "Sesotho" },
    { code: "tn", name: "Tswana", native: "Setswana" },
    { code: "sq", name: "Albanian", native: "shqip" },
    { code: "sk", name: "Slovak", native: "slovenčina" },
    { code: "sl", name: "Slovenian", native: "slovenščina" },
    { code: "so", name: "Somali", native: "Soomaali" },
    { code: "nr", name: "South Ndebele", native: "South Ndebele" },
    { code: "fi", name: "Finnish", native: "suomi" },
    { code: "sv", name: "Swedish", native: "svenska" },
    { code: "ss", name: "Swati", native: "Swati" },
    { code: "ty", name: "Tahitian", native: "Tahitian" },
    { code: "vi", name: "Vietnamese", native: "Tiếng Việt" },
    { code: "lu", name: "Luba-Katanga", native: "Tshiluba" },
    { code: "ts", name: "Tsonga", native: "Tsonga" },
    { code: "tr", name: "Turkish", native: "Türkçe" },
    { code: "tk", name: "Turkmen", native: "türkmen dili" },
    { code: "za", name: "Zhuang", native: "Vahcuengh" },
    { code: "ve", name: "Venda", native: "Venda" },
    { code: "vo", name: "Volapük", native: "Volapük" },
    { code: "wa", name: "Walloon", native: "Walloon" },
    { code: "wo", name: "Wolof", native: "Wolof" },
    { code: "el", name: "Greek", native: "Ελληνικά" },
    { code: "ba", name: "Bashkir", native: "башҡорт" },
    { code: "be", name: "Belarusian", native: "беларуская" },
    { code: "bg", name: "Bulgarian", native: "български" },
    { code: "os", name: "Ossetic", native: "ирон" },
    { code: "ky", name: "Kyrgyz", native: "кыргызча" },
    { code: "kk", name: "Kazakh", native: "қазақ тілі" },
    { code: "mk", name: "Macedonian", native: "македонски" },
    { code: "mn", name: "Mongolian", native: "монгол" },
    { code: "ce", name: "Chechen", native: "нохчийн" },
    { code: "ru", name: "Russian", native: "русский" },
    { code: "sr", name: "Serbian", native: "српски" },
    { code: "tt", name: "Tatar", native: "татар" },
    { code: "tg", name: "Tajik", native: "тоҷикӣ" },
    { code: "uk", name: "Ukrainian", native: "українська" },
    { code: "cv", name: "Chuvash", native: "чӑваш чӗлхи" },
    { code: "ka", name: "Georgian", native: "ქართული" },
    { code: "hy", name: "Armenian", native: "հայերեն" },
    { code: "yi", name: "Yiddish", native: "ייִדיש" },
    { code: "he", name: "Hebrew", native: "עברית" },
    { code: "ug", name: "Uyghur", native: "ئۇيغۇرچە" },
    { code: "ur", name: "Urdu", native: "اردو" },
    { code: "ar", name: "Arabic", native: "العربية" },
    { code: "ps", name: "Pashto", native: "پښتو" },
    { code: "sd", name: "Sindhi", native: "سنڌي" },
    { code: "fa", name: "Persian", native: "فارسی" },
    { code: "ks", name: "Kashmiri", native: "کٲشُر" },
    { code: "ti", name: "Tigrinya", native: "ትግርኛ" },
    { code: "am", name: "Amharic", native: "አማርኛ" },
    { code: "ne", name: "Nepali", native: "नेपाली" },
    { code: "mr", name: "Marathi", native: "मराठी" },
    { code: "sa", name: "Sanskrit", native: "संस्कृत भाषा" },
    { code: "hi", name: "Hindi", native: "हिन्दी" },
    { code: "as", name: "Assamese", native: "অসমীয়া" },
    { code: "bn", name: "Bangla", native: "বাংলা" },
    { code: "pa", name: "Punjabi", native: "ਪੰਜਾਬੀ" },
    { code: "gu", name: "Gujarati", native: "ગુજરાતી" },
    { code: "or", name: "Odia", native: "ଓଡ଼ିଆ" },
    { code: "ta", name: "Tamil", native: "தமிழ்" },
    { code: "te", name: "Telugu", native: "తెలుగు" },
    { code: "kn", name: "Kannada", native: "ಕನ್ನಡ" },
    { code: "ml", name: "Malayalam", native: "മലയാളം" },
    { code: "si", name: "Sinhala", native: "සිංහල" },
    { code: "th", name: "Thai", native: "ไทย" },
    { code: "lo", name: "Lao", native: "ລາວ" },
    { code: "bo", name: "Tibetan", native: "བོད་སྐད་" },
    { code: "dz", name: "Dzongkha", native: "རྫོང་ཁ" },
    { code: "my", name: "Burmese", native: "မြန်မာ" },
    { code: "km", name: "Khmer", native: "ខ្មែរ" },
    { code: "ko", name: "Korean", native: "한국어" },
    { code: "ii", name: "Sichuan Yi", native: "ꆈꌠꉙ" },
    { code: "zh", name: "Chinese", native: "中文" },
    { code: "ja", name: "Japanese", native: "日本語" },
  ];

  // Script/region variants worth distinguishing in LLM output. `match` maps a
  // base language to the BCP-47 regions that select this variant.
  const VARIANTS = [
    { code: 'zh-Hans', name: 'Chinese (Simplified)', native: '简体中文', match: { zh: ['CN', 'SG'] } },
    { code: 'zh-Hant', name: 'Chinese (Traditional)', native: '繁體中文', match: { zh: ['TW', 'HK', 'MO'] } },
    { code: 'pt-BR',   name: 'Portuguese (Brazil)',   native: 'Português (Brasil)',   match: { pt: ['BR'] } },
    { code: 'pt-PT',   name: 'Portuguese (Portugal)', native: 'Português (Portugal)', match: { pt: ['PT'] } },
  ];

  const LS_KEY = 'sandpie-language';
  const CONFIG_NS = 'language';

  function stored() {
    let v = null;
    try {
      if (typeof SandpieConfig !== 'undefined' && SandpieConfig.get) {
        const c = SandpieConfig.get(CONFIG_NS, undefined);
        if (c !== undefined && c !== null) return c === 'auto' ? 'auto' : String(c);
      }
      v = localStorage.getItem(LS_KEY);
    } catch (_) {}
    return v || 'auto';
  }
  function set(v) {
    const val = (v == null || v === '' || v === 'auto') ? 'auto' : String(v);
    try {
      if (typeof SandpieConfig !== 'undefined' && SandpieConfig.set) SandpieConfig.set(CONFIG_NS, val);
      localStorage.setItem(LS_KEY, val);
    } catch (_) {}
    try { applyUi(); } catch (_) {}
    try { document.dispatchEvent(new CustomEvent('sandpie:language', { detail: { code: effective() } })); } catch (_) {}
  }

  function browserTags() {
    try { if (navigator.languages && navigator.languages.length) return navigator.languages; } catch (_) {}
    try { if (navigator.language) return [navigator.language]; } catch (_) {}
    return [];
  }

  // Map a BCP-47 tag (e.g. 'es-ES', 'zh-CN', 'pt') to a code in our list:
  // script/region variant first, then the ISO 639-1 base code. '' = unmappable.
  function mapTag(tag) {
    const t = String(tag || '').trim().toLowerCase();
    if (!t) return '';
    const parts = t.split(/[-_]/);
    const base = parts[0];
    const region = (parts.slice(1).find(p => p.length === 2) || '').toUpperCase();
    for (const v of VARIANTS) {
      const regions = (v.match || {})[base];
      if (regions && regions.includes(region)) return v.code;
    }
    if (base === 'pt') return 'pt-PT';     // unqualified pt → Portugal (the ISO default)
    if (base === 'zh') return 'zh-Hans';   // unqualified zh → Simplified (most common)
    return LANGUAGES.some(l => l.code === base) ? base : '';
  }

  function detect() {
    for (const tag of browserTags()) {
      const m = mapTag(tag);
      if (m) return m;
    }
    return 'en';   // universal fallback
  }

  // The language actually in force: explicit pick, or the detected one under 'auto'.
  function effective() {
    const s = stored();
    if (s && s !== 'auto' && (LANGUAGES.some(l => l.code === s) || VARIANTS.some(v => v.code === s))) return s;
    return detect();
  }
  function isAuto() { const s = stored(); return !s || s === 'auto'; }

  function entry(code) {
    return VARIANTS.find(v => v.code === code) || LANGUAGES.find(l => l.code === code) || null;
  }
  function name(code) { const e = entry(code); return e ? e.name : String(code || ''); }
  function nativeName(code) { const e = entry(code); return e ? (e.native || e.name) : String(code || ''); }

  // (Removed) directive()/directiveShort()/reminder() — the old "reply EXCLUSIVELY
  // in <lang>" scheme that forced the model to generate the target language directly.
  // Superseded by author-in-English + downstream translation (see buildSystemPrompt's
  // "Deliver in X, author in English" directive). They had no callers; keeping them
  // risked re-introducing the exact contradiction that made the model author non-English.

  // Picker data: the 'auto' entry (label shows the detected language) + all
  // languages, interleaved, sorted by native name.
  function options() {
    const det = detect();
    const all = [...VARIANTS, ...LANGUAGES].sort((a, b) =>
      String(a.native || a.name).localeCompare(String(b.native || b.name), undefined, { sensitivity: 'base' }));
    return { auto: { value: 'auto', label: 'System default — ' + nativeName(det) }, items: all, detected: det };
  }

  // ---- Localized UI strings --------------------------------------------------
  // The few hard-coded UI strings that must follow the reply language. Composer
  // placeholder: English default; es/ca translated; any other language falls
  // back to English. Adding one string = one entry here; applyUi() repaints.
  const UI_STRINGS = {
    composerPlaceholder: {
      en: 'Ask sandpie\u2026',
      es: 'Pregunta a sandpie\u2026',
      ca: 'Pregunta a sandpie\u2026',
    },
  };
  function uiString(key) {
    const t = UI_STRINGS[key];
    if (!t) return '';
    const code = String(effective() || 'en').split(/[-_]/)[0].toLowerCase();
    return t[code] || t.en;
  }
  function applyUi() {
    const ph = uiString('composerPlaceholder');
    for (const id of ['input', 'inputSide']) {
      const el = document.getElementById(id);
      if (el && ph) el.setAttribute('placeholder', ph);
    }
    // Chrome: redo every string already on screen in the (new) language; repaint the lists
    // whose text is built from data (month headings).
    try { if (document.body) sweep(document.body); } catch (_) {}
    try { if (typeof window.refreshConversationList === 'function') window.refreshConversationList(); } catch (_) {}
  }
  // ---- App chrome in the UI language ------------------------------------------
  // English is the source: every key below is the exact English text the app renders
  // (text, title, aria-label or placeholder). {n} = a number, {x}/{y} = any text. A
  // MutationObserver swaps matching strings as the DOM is built, so call sites stay
  // plain English and adding a translation is one entry here. Only es/ca for now;
  // any other language shows English. Content (messages, chat titles, file and
  // folder names, code) is never touched: see NO_SWEEP.
  const CHROME = {
    // rail, sidebar, header
    'Toggle chat list': ['Mostrar u ocultar los chats', 'Mostra o amaga els xats'],
    'New chat': ['Chat nuevo', 'Xat nou'],
    'Files': ['Archivos', 'Fitxers'],
    'Apps': ['Aplicaciones', 'Aplicacions'],
    'Search': ['Buscar', 'Cerca'],
    'Search chats': ['Buscar chats', 'Cerca xats'],
    'Hide sidebar': ['Ocultar la barra lateral', 'Amaga la barra lateral'],
    'Settings': ['Ajustes', 'Configuració'],
    'Chats': ['Chats', 'Xats'],
    'Start a new chat': ['Empezar un chat nuevo', 'Comença un xat nou'],
    'Close left panel': ['Cerrar el panel izquierdo', 'Tanca el panell esquerre'],
    'Routines': ['Rutinas', 'Rutines'],
    'Pinned': ['Fijados', 'Fixats'],
    'Today': ['Hoy', 'Avui'],
    'Yesterday': ['Ayer', 'Ahir'],
    'This week': ['Esta semana', 'Aquesta setmana'],
    'Last week': ['La semana pasada', 'La setmana passada'],
    'Older': ['Anteriores', 'Anteriors'],
    '(no chats yet)': ['(aún no hay chats)', '(encara no hi ha xats)'],
    'Loading…': ['Cargando…', 'Carregant…'],
    '{n} · {m} pinned': ['{n} · {m} fijados', '{n} · {m} fixats'],
    // composer and its status row
    'Attach file': ['Adjuntar archivo', 'Adjunta un fitxer'],
    'Send': ['Enviar', 'Envia'],
    'Dictate by voice (on-device)': ['Dictar por voz (en el dispositivo)', 'Dicta per veu (al dispositiu)'],
    'Dictate by voice': ['Dictar por voz', 'Dicta per veu'],
    'Enable FAST mode for this conversation (no tools/skills/memories)': ['Activar el modo RÁPIDO en esta conversación (sin herramientas, habilidades ni memorias)', 'Activa el mode RÀPID en aquesta conversa (sense eines, habilitats ni memòries)'],
    'FAST mode is ON for this conversation - click to turn it off': ['El modo RÁPIDO está activado en esta conversación: haz clic para desactivarlo', 'El mode RÀPID és actiu en aquesta conversa: fes clic per desactivar-lo'],
    'Toggle FAST mode': ['Activar o desactivar el modo RÁPIDO', 'Activa o desactiva el mode RÀPID'],
    'Voice conversation (dictate and hear the reply)': ['Conversación por voz (dicta y escucha la respuesta)', 'Conversa per veu (dicta i escolta la resposta)'],
    'Voice mode ON — click to dictate, replies are read aloud': ['Modo voz activado: haz clic para dictar; las respuestas se leen en voz alta', 'Mode veu actiu: fes clic per dictar; les respostes es llegeixen en veu alta'],
    'Show thoughts': ['Mostrar el razonamiento', 'Mostra el raonament'],
    'Hide thoughts': ['Ocultar el razonamiento', 'Amaga el raonament'],
    'Message actions': ['Acciones del mensaje', 'Accions del missatge'],
    'Rewind': ['Deshacer', 'Desfés'],
    'Report': ['Reportar', 'Reportar'],
    'Read aloud': ['Leer en voz alta', 'Llegeix en veu alta'],
    'Copy selection': ['Copiar la selección', 'Copia la selecció'],
    'Rewind to this message': ['Volver a este mensaje', 'Torna a aquest missatge'],
    'Copy this reply': ['Copiar esta respuesta', 'Copia aquesta resposta'],
    'Rewind last turn': ['Deshacer el último turno', "Desfés l'últim torn"],
    'Report this conversation for developer review': ['Reportar esta conversación para revisión', 'Reportar aquesta conversa per revisió'],
    'Read this reply aloud': ['Leer esta respuesta en voz alta', 'Llegeix aquesta resposta en veu alta'],
    'Reported — thank you': ['Reportado — gracias', 'Reportat — gràcies'],
    'Report failed (not signed in?)': ['No se ha podido reportar (¿sesión no iniciada?)', "No s'ha pogut reportar (sessió no iniciada?)"],
    'Estimated speed over the last 5 seconds — click for the turn-time profile': ['Velocidad estimada en los últimos 5 segundos: haz clic para ver los tiempos del turno', 'Velocitat estimada en els últims 5 segons: fes clic per veure els temps del torn'],
    'Decode-only speed — click for the turn-time profile': ['Velocidad de generación: haz clic para ver los tiempos del turno', 'Velocitat de generació: fes clic per veure els temps del torn'],
    'Conversation context — click for details': ['Contexto de la conversación: haz clic para ver los detalles', 'Context de la conversa: fes clic per veure els detalls'],
    'Pick a model': ['Elegir un modelo', 'Tria un model'],
    'Model: {x}': ['Modelo: {x}', 'Model: {x}'],
    'file': ['archivo', 'fitxer'],
    'files': ['archivos', 'fitxers'],
    'empty': ['vacío', 'buit'],
    '+ {n} other file': ['+ {n} archivo más', '+ {n} fitxer més'],
    '+ {n} other files': ['+ {n} archivos más', '+ {n} fitxers més'],
    '− hide {n} other file': ['− ocultar {n} archivo más', '− amaga {n} fitxer més'],
    '− hide {n} other files': ['− ocultar {n} archivos más', '− amaga {n} fitxers més'],
    '{n} other file': ['{n} archivo más', '{n} fitxer més'],
    '{n} other files': ['{n} archivos más', '{n} fitxers més'],
    'created or edited': ['creados o editados', 'creats o editats'],
    'Show code/data files': ['Mostrar los archivos de código y datos', 'Mostra els fitxers de codi i dades'],
    'Hide code/data files': ['Ocultar los archivos de código y datos', 'Amaga els fitxers de codi i dades'],
    'Hide': ['Ocultar', 'Amaga'],
    // folder chip, its panel and the project cards on the home screen
    'Auto folder': ['Carpeta automática', 'Carpeta automàtica'],
    'Browser folder…': ['Carpeta del navegador…', 'Carpeta del navegador…'],
    'Folder on this PC…': ['Carpeta de este PC…', "Carpeta d'aquest PC…"],
    'Dropbox folder…': ['Carpeta de Dropbox…', 'Carpeta de Dropbox…'],
    'Recent': ['Recientes', 'Recents'],
    'Other': ['Otros', 'Altres'],
    'Memories': ['Memorias', 'Memòries'],
    '1 file': ['1 archivo', '1 fitxer'],
    '{n} files': ['{n} archivos', '{n} fitxers'],
    '+1 file': ['+1 archivo', '+1 fitxer'],
    '+{n} files': ['+{n} archivos', '+{n} fitxers'],
    'Show in the side panel': ['Mostrar en el panel lateral', 'Mostra al panell lateral'],
    'Show under the conversation': ['Mostrar bajo la conversación', 'Mostra sota la conversa'],
    'Close': ['Cerrar', 'Tanca'],
    'Memories this conversation uses will be listed here.': ['Aquí aparecerán las memorias que usa esta conversación.', 'Aquí apareixeran les memòries que fa servir aquesta conversa.'],
    'Coming soon.': ['Próximamente.', 'Properament.'],
    'Folder in Dropbox: {x}': ['Carpeta en Dropbox: {x}', 'Carpeta a Dropbox: {x}'],
    'Folder in Dropbox: {x} (not connected)': ['Carpeta en Dropbox: {x} (sin conexión)', 'Carpeta a Dropbox: {x} (sense connexió)'],
    'Dropbox: {x}': ['Dropbox: {x}', 'Dropbox: {x}'],
    'Dropbox is not connected: {x}': ['Dropbox no está conectado: {x}', 'Dropbox no està connectat: {x}'],
    'Remove from this list': ['Quitar de esta lista', "Treu d'aquesta llista"],
    'Working folder on this PC: {x}': ['Carpeta de trabajo en este PC: {x}', 'Carpeta de treball en aquest PC: {x}'],
    'Browser folder: {x}': ['Carpeta del navegador: {x}', 'Carpeta del navegador: {x}'],
    'This conversation works in its own folder, {x}. Once it has a title it moves to a matching existing folder, if there is one; or pick one here.': ['Esta conversación trabaja en su propia carpeta, {x}. Cuando tenga título se moverá a una carpeta existente que encaje, si la hay; o elige una aquí.', 'Aquesta conversa treballa a la seva pròpia carpeta, {x}. Quan tingui títol es mourà a una carpeta existent que hi encaixi, si n’hi ha; o tria’n una aquí.'],
    'A folder of its own is created for this conversation at its first message (projects/chat-…); click to pick another': ['Al primer mensaje se crea una carpeta propia para esta conversación (projects/chat-…); haz clic para elegir otra', 'Al primer missatge es crea una carpeta pròpia per a aquesta conversa (projects/chat-…); fes clic per triar-ne una altra'],
    'Choose a browser folder': ['Elegir una carpeta del navegador', 'Tria una carpeta del navegador'],
    'Browser': ['Navegador', 'Navegador'],
    'New folder here': ['Nueva carpeta aquí', 'Carpeta nova aquí'],
    'Use this folder': ['Usar esta carpeta', 'Fes servir aquesta carpeta'],
    'New folder name': ['Nombre de la carpeta nueva', 'Nom de la carpeta nova'],
    'Cancel': ['Cancelar', 'Cancel·la'],
    'OK': ['Aceptar', "D'acord"],
    'Rename conversation': ['Renombrar conversación', 'Canvia el nom de la conversa'],
    'Rename group': ['Renombrar grupo', 'Canvia el nom del grup'],
    'Group name': ['Nombre del grupo', 'Nom del grup'],
    'Delete group': ['Eliminar grupo', 'Elimina el grup'],
    'Click again to delete': ['Haz clic otra vez para eliminar', 'Fes clic una altra vegada per eliminar'],
    'All owners': ['Todos los propietarios', 'Tots els propietaris'],
    'Filter by owner': ['Filtrar por propietario', 'Filtra per propietari'],
    'browser': ['navegador', 'navegador'],
    '+ new': ['+ nuevo', '+ nou'],
    '{n} more …': ['{n} más …', '{n} més …'],
    'Project {n}': ['Proyecto {n}', 'Projecte {n}'],
    'on {x}': ['en {x}', 'a {x}'],
    'All projects': ['Todos los proyectos', 'Tots els projectes'],
    'New project: a folder this chat works in': ['Proyecto nuevo: una carpeta en la que trabaja este chat', 'Projecte nou: una carpeta on treballa aquest xat'],
    'Set up a project: a folder this chat works in': ['Crear un proyecto: una carpeta en la que trabaja este chat', 'Crea un projecte: una carpeta on treballa aquest xat'],
    'This project is on {x}: {y}': ['Este proyecto está en {x}: {y}', 'Aquest projecte és a {x}: {y}'],
    // Files and Apps
    'Upload': ['Subir', 'Puja'],
    'New folder': ['Nueva carpeta', 'Carpeta nova'],
    'New file': ['Nuevo archivo', 'Fitxer nou'],
    'List view': ['Vista de lista', 'Vista de llista'],
    'Grid view': ['Vista de cuadrícula', 'Vista de quadrícula'],
    'Up': ['Subir un nivel', 'Amunt'],
    'Close (Esc)': ['Cerrar (Esc)', 'Tanca (Esc)'],
    'Add': ['Añadir', 'Afegeix'],
    'Apps from the team hub': ['Apps del hub del equipo', "Apps del hub de l'equip"],

    // Applications workspace
    'Your workspace': ['Tu espacio de trabajo', 'El teu espai de treball'],
    'Applications': ['Aplicaciones', 'Aplicacions'],
    'Sandpie Mini Apps': ['Sandpie Mini Apps', 'Sandpie Mini Apps'],
    'Your personal application panel': ['Tu panel de aplicaciones personal', 'El teu tauler d’aplicacions personal'],
    'Start with your team’s folders. Then favourite, group and arrange anything—the layout is yours alone.': ['Empieza con las carpetas de tu equipo. Después marca tus favoritas, agrúpalas y organízalas: el diseño es solo tuyo.', 'Comença amb les carpetes del teu equip. Després marca les favorites, agrupa-les i organitza-les: el disseny és només teu.'],
    'Search': ['Buscar', 'Cerca'],
    'Your team’s tools and personal shortcuts, arranged your way.': ['Las herramientas de tu equipo y tus accesos directos, organizados a tu manera.', 'Les eines del teu equip i les teves dreceres, organitzades a la teva manera.'],
    'Search apps, team folders or personal shortcuts…': ['Buscar apps, carpetas de equipo o accesos directos…', 'Cerca apps, carpetes d’equip o dreceres…'],
    'Customize': ['Personalizar', 'Personalitza'],
    'Done': ['Listo', 'Fet'],
    'Personal shortcut': ['Acceso directo personal', 'Drecera personal'],
    'Remove shortcut': ['Quitar acceso directo', 'Treu la drecera'],
    'Personal': ['Personal', 'Personal'],
    'Favourites': ['Favoritas', 'Favorits'],
    'Unfiled': ['Sin agrupar', 'Sense agrupar'],
    'Your shortcuts': ['Tus accesos directos', 'Les teves dreceres'],
    'On this workspace': ['En este espacio de trabajo', 'En aquest espai de treball'],
    'Team folder · {x}': ['Carpeta de equipo · {x}', 'Carpeta d’equip · {x}'],
    'Drag here to arrange later': ['Arrastra aquí para organizar más tarde', 'Arrossega aquí per organitzar més tard'],
    'Skill': ['Habilidad', 'Habilitat'],
    'All applications': ['Todas las aplicaciones', 'Totes les aplicacions'],
    'Library': ['Biblioteca', 'Biblioteca'],
    'Application groups': ['Grupos de aplicaciones', "Grups d'aplicacions"],
    'App · {x}': ['App · {x}', 'App · {x}'],
    'Open {x}': ['Abrir {x}', 'Obre {x}'],
    'New group': ['Nuevo grupo', 'Grup nou'],
    'Drag apps or group headers. Drop on New group to create one. Drag into Favourites to pin; drag a favourite back to unpin.': ['Arrastra apps o cabeceras de grupo. Suelta sobre Nuevo grupo para crear uno. Arrastra a Favoritas para fijar; devuelve una favorita a un grupo para quitarla.', 'Arrossega apps o capçaleres de grup. Deixa anar sobre Grup nou per crear-ne un. Arrossega a Favorits per fixar; torna un favorit a un grup per treure’l.'],
    'Drop apps here to reorganize your workspace.': ['Suelta apps aquí para reorganizar tu espacio de trabajo.', 'Deixa anar apps aquí per reorganitzar el teu espai de treball.'],
    'Drop apps here to pin them.': ['Suelta apps aquí para fijarlas.', 'Deixa anar apps aquí per fixar-les.'],
    'Drop an app here': ['Suelta una app aquí', 'Deixa anar una app aquí'],
    'No matching apps in this folder.': ['No hay apps que coincidan en esta carpeta.', 'No hi ha apps que coincideixin en aquesta carpeta.'],
    'No apps here yet.': ['Aún no hay apps aquí.', 'Encara no hi ha apps aquí.'],
    'No matches': ['Sin coincidencias', 'Sense coincidències'],
    'Try an app name or a team folder.': ['Prueba un nombre de app o una carpeta de equipo.', 'Prova un nom d’app o una carpeta d’equip.'],
    'Clear search': ['Limpiar búsqueda', 'Neteja la cerca'],
    'Your workspace is ready': ['Tu espacio de trabajo está listo', 'El teu espai de treball està a punt'],
    'Apps published by your teams appear here automatically.': ['Las apps publicadas por tus equipos aparecen aquí automáticamente.', 'Les apps publicades pels teus equips apareixen aquí automàticament.'],
    'Browse files': ['Explorar archivos', 'Explora fitxers'],
    'Installed automatically from your teams': ['Instaladas automáticamente desde tus equipos', 'Instal·lades automàticament des dels teus equips'],
    '{n} application': ['{n} aplicación', '{n} aplicació'],
    '{n} applications': ['{n} aplicaciones', '{n} aplicacions'],
    '{x} matching “{y}”': ['{x} coinciden con “{y}”', '{x} coincideixen amb “{y}”'],
    'Loading your applications…': ['Cargando tus aplicaciones…', 'Carregant les teves aplicacions…'],
    'Apps could not be loaded': ['No se pudieron cargar las apps', 'No s’han pogut carregar les apps'],
    'Close the panel and try again.': ['Cierra el panel e inténtalo de nuevo.', 'Tanca el panell i torna-ho a provar.'],

    // Settings: the tab names and the language picker itself
    'Account': ['Cuenta', 'Compte'],
    'AI provider': ['Proveedor de IA', "Proveïdor d'IA"],
    'System': ['Sistema', 'Sistema'],
    'Memory': ['Memoria', 'Memòria'],
    'Archive': ['Archivados', 'Arxivats'],
    'Appearance': ['Apariencia', 'Aparença'],
    'Notifications': ['Notificaciones', 'Notificacions'],
    'Speech': ['Voz', 'Veu'],
    'Input': ['Entrada', 'Entrada'],
    'Output': ['Salida', 'Sortida'],
    'Speech to text': ['Dictado', 'Dictat'],
    "Dictation isn't available in this browser.": ['El dictado no está disponible en este navegador.', 'El dictat no està disponible en aquest navegador.'],
    'Text to speech': ['Lectura en voz alta', 'Lectura en veu alta'],
    'Cloud sync': ['Sincronización en la nube', 'Sincronització al núvol'],
    'Sharing': ['Compartir', 'Compartició'],
    'Fonts': ['Tipos de letra', 'Tipus de lletra'],
    'Desktop app': ['App de escritorio', "App d'escriptori"],
    'Install': ['Instalar', 'Instal·lar'],
    'Reply language': ['Idioma de respuesta', 'Idioma de resposta'],
    'Sandpie answers in this language unless you explicitly ask otherwise (e.g. a translation task).': ['Sandpie responde en este idioma salvo que pidas otra cosa explícitamente (p. ej., una traducción).', 'Sandpie respon en aquest idioma tret que demanis explícitament una altra cosa (p. ex., una traducció).'],
    'Anonymous': ['Anónimo', 'Anònim'],
    'not signed in': ['sin sesión iniciada', 'sense sessió iniciada'],
    // Settings panels. Product names (Dropbox, Microsoft 365, Whisper, Piper), tool
    // names and the system prompt itself stay as they are.
    'Enable': ['Activar', 'Activa'],
    'Disable': ['Desactivar', 'Desactiva'],
    'Connect': ['Conectar', 'Connecta'],
    'Disconnect': ['Desconectar', 'Desconnecta'],
    'Reconnect': ['Volver a conectar', 'Torna a connectar'],
    'Connected': ['Conectado', 'Connectat'],
    'Not connected': ['No conectado', 'No connectat'],
    'Session expired': ['Sesión caducada', 'Sessió caducada'],
    'Save': ['Guardar', 'Desa'],
    'Saved': ['Guardado', 'Desat'],
    'Delete': ['Eliminar', 'Elimina'],
    'Engine': ['Motor', 'Motor'],
    'Error': ['Error', 'Error'],
    'none': ['ninguna', 'cap'],
    // Plugins tab
    'Plugins': ['Plugins', 'Plugins'],
    'WhatsApp': ['WhatsApp', 'WhatsApp'],
    'Business inbox (read-only)': ['Buz\u00f3n de negocio (solo lectura)', 'B\u00faixia de negoci (nom\u00e9s lectura)'],
    'Read messages': ['Leer mensajes', 'Llegir missatges'],
    'let sandpie read the stored inbox': ['dejar que Sandpie lea el buz\u00f3n guardado', 'deixar que Sandpie llegeixi la b\u00faixia guardada'],
    'messages stored': ['mensajes guardados', 'missatges guardats'],
    'last received': ['\u00faltimo recibido', '\u00faltim rebut'],
    'retention': ['retenci\u00f3n', 'retenci\u00f3'],
    'Connected': ['Conectado', 'Connectat'],
    'Not configured': ['Sin configurar', 'Sense configurar'],
    // Microsoft 365
    'Mail & calendar': ['Correo y calendario', 'Correu i calendari'],
    'Permissions for the next connection': ['Permisos para la próxima conexión', 'Permisos per a la propera connexió'],
    'What Sandpie can do': ['Qué puede hacer Sandpie', 'Què pot fer Sandpie'],
    'Read mail': ['Leer el correo', 'Llegir el correu'],
    'See your mailbox': ['Ver tu buzón', 'Veure la teva bústia'],
    'Send mail': ['Enviar correo', 'Enviar correu'],
    'Send email on your behalf': ['Enviar correos en tu nombre', 'Enviar correus en nom teu'],
    'Calendar': ['Calendario', 'Calendari'],
    'Read and manage your calendar': ['Leer y gestionar tu calendario', 'Llegir i gestionar el teu calendari'],
    'Profile': ['Perfil', 'Perfil'],
    'See your basic profile': ['Ver tu perfil básico', 'Veure el teu perfil bàsic'],
    'Connect with Microsoft': ['Conectar con Microsoft', 'Connecta amb Microsoft'],
    'A Microsoft window will open: sign in with your GasN2 account and you will be brought back here automatically.': ['Se abrirá una ventana de Microsoft: inicia sesión con tu cuenta de GasN2 y volverás aquí automáticamente.', "S'obrirà una finestra de Microsoft: inicia la sessió amb el teu compte de GasN2 i tornaràs aquí automàticament."],
    // Desktop app
    'sandpie for Windows: the same app, plus a folder on your PC for each conversation and commands on your PC. It updates itself.': ['sandpie para Windows: la misma app, más una carpeta en tu PC para cada conversación y comandos en tu PC. Se actualiza sola.', "sandpie per a Windows: la mateixa app, més una carpeta al teu PC per a cada conversa i ordres al teu PC. S'actualitza sola."],
    'Download for Windows': ['Descargar para Windows', 'Baixa per a Windows'],
    'Windows may warn that the publisher is unknown; choose "More info" → "Run anyway".': ['Windows puede avisar de que el editor es desconocido; elige "Más información" → "Ejecutar de todas formas".', 'Windows pot avisar que l’editor és desconegut; tria "Més informació" → "Executa igualment".'],
    'sandpie for Android: the same app, always up to date with the web version, and it keeps generating a reply while you use other apps.': ['sandpie para Android: la misma app, siempre al día con la versión web, y sigue generando la respuesta mientras usas otras apps.', 'sandpie per a Android: la mateixa app, sempre al dia amb la versió web, i continua generant la resposta mentre fas servir altres apps.'],
    // Inside the Android app
    'You are using sandpie for Android. It stays up to date with the web version on its own.': ['Estás usando sandpie para Android. Se mantiene al día con la versión web por sí sola.', 'Estàs fent servir sandpie per a Android. Es manté al dia amb la versió web tota sola.'],
    'You are using sandpie for Android {x}. It stays up to date with the web version on its own.': ['Estás usando sandpie para Android {x}. Se mantiene al día con la versión web por sí sola.', 'Estàs fent servir sandpie per a Android {x}. Es manté al dia amb la versió web tota sola.'],
    'Running in the background': ['Funcionar en segundo plano', 'Funcionar en segon pla'],
    'Allow running in the background': ['Permitir funcionar en segundo plano', 'Permet funcionar en segon pla'],
    'Allowed: replies keep generating while you use other apps.': ['Permitido: las respuestas se siguen generando mientras usas otras apps.', 'Permès: les respostes es continuen generant mentre fas servir altres apps.'],
    'Android may pause sandpie in the background to save battery. Tap below and allow it.': ['Android puede pausar sandpie en segundo plano para ahorrar batería. Toca abajo y permítelo.', 'Android pot posar en pausa sandpie en segon pla per estalviar bateria. Toca a sota i permet-ho.'],
    'HyperOS pauses sandpie in the background. Tap below and choose "No restrictions" under Battery saver.': ['HyperOS pausa sandpie en segundo plano. Toca abajo y elige "Sin restricciones" en Ahorro de batería.', 'HyperOS posa en pausa sandpie en segon pla. Toca a sota i tria "Sense restriccions" a Estalvi de bateria.'],
    'Battery optimization is off. On Xiaomi also check Battery saver → "No restrictions" for sandpie, or HyperOS still pauses it in the background.': ['La optimización de batería está desactivada. En Xiaomi revisa también Ahorro de batería → "Sin restricciones" para sandpie, o HyperOS lo seguirá pausando en segundo plano.', "L'optimització de bateria està desactivada. A Xiaomi revisa també Estalvi de bateria → \"Sense restriccions\" per a sandpie, o HyperOS el continuarà posant en pausa en segon pla."],
    'Download for Android (APK)': ['Descargar para Android (APK)', 'Baixa per a Android (APK)'],
    'Open the downloaded file on your phone; Android may ask you to allow installs from your browser first.': ['Abre el archivo descargado en el móvil; puede que Android te pida antes permitir instalaciones desde el navegador.', 'Obre el fitxer baixat al mòbil; potser Android et demana abans que permetis instal·lacions des del navegador.'],
    '. It checks for updates each time it opens.': ['. Busca actualizaciones cada vez que se abre.', '. Cerca actualitzacions cada vegada que s’obre.'],
    'days': ['días', 'dies'],
    'Folder': ['Carpeta', 'Carpeta'],
    'Entries': ['Entradas', 'Entrades'],
    'Kept': ['Guardado', 'Conservat'],
    'Total': ['Total', 'Total'],
    'unavailable': ['no disponible', 'no disponible'],
    // Fonts
    '{n} font': ['{n} tipo de letra', '{n} tipus de lletra'],
    '{n} fonts': ['{n} tipos de letra', '{n} tipus de lletra'],
    '+ Add fonts': ['+ Añadir tipos de letra', '+ Afegeix tipus de lletra'],
    'No fonts yet — drop .ttf / .otf files here, or use “Add fonts”.': ['Aún no hay tipos de letra: suelta aquí archivos .ttf / .otf o usa “Añadir tipos de letra”.', 'Encara no hi ha tipus de lletra: deixa anar aquí fitxers .ttf / .otf o fes servir “Afegeix tipus de lletra”.'],
    // AI provider
    '+ Add': ['+ Añadir', '+ Afegeix'],
    'Company': ['Empresa', 'Empresa'],
    'Your providers': ['Tus proveedores', 'Els teus proveïdors'],
    'Provided by your company sign-in': ['Lo proporciona el inicio de sesión de tu empresa', "Ho proporciona l'inici de sessió de la teva empresa"],
    'Company models are provided by your sign-in and are managed for you.': ['Los modelos de empresa vienen con tu inicio de sesión y se gestionan por ti.', "Els models d'empresa vénen amb el teu inici de sessió i es gestionen per tu."],
    'Routing via local /proxy/': ['Enrutado por el /proxy/ local', 'Encaminat pel /proxy/ local'],
    'Direct calls (CORS required, e.g. OpenRouter)': ['Llamadas directas (requiere CORS, p. ej. OpenRouter)', 'Crides directes (cal CORS, p. ex. OpenRouter)'],
    // Appearance
    'Dark': ['Oscuro', 'Fosc'],
    'Light': ['Claro', 'Clar'],
    'Olive': ['Oliva', 'Oliva'],
    'Bold': ['Intenso', 'Intens'],
    'Olive Bold': ['Oliva intenso', 'Oliva intens'],
    'Olive Light': ['Oliva claro', 'Oliva clar'],
    'Clear': ['Limpio', 'Net'],
    'Classic dark': ['Oscuro clásico', 'Fosc clàssic'],
    'Classic light': ['Claro clásico', 'Clar clàssic'],
    'Aurora glass': ['Aurora cristal', 'Aurora vidre'],
    'Aurora Light': ['Aurora clara', 'Aurora clara'],
    'GasN2 dark oliva': ['GasN2 oscuro oliva', 'GasN2 fosc oliva'],
    'Electric bold': ['Eléctrico intenso', 'Elèctric intens'],
    'Olive bold': ['Oliva intenso', 'Oliva intens'],
    'Olive light cálido': ['Oliva claro cálido', 'Oliva clar càlid'],
    'Clear minimal': ['Limpio minimalista', 'Net minimalista'],
    'Background': ['Fondo', 'Fons'],
    'Surface': ['Superficie', 'Superfície'],
    'Panel': ['Panel', 'Panell'],
    'Accent': ['Acento', 'Accent'],
    'Text': ['Texto', 'Text'],
    'Muted text': ['Texto atenuado', 'Text atenuat'],
    'Border': ['Borde', 'Vora'],
    'Bright border': ['Borde intenso', 'Vora intensa'],
    'Success': ['Éxito', 'Èxit'],
    'Danger': ['Peligro', 'Perill'],
    'Warning': ['Aviso', 'Avís'],
    'Reset defaults': ['Restablecer valores', 'Restableix els valors'],
    'Save colors': ['Guardar colores', 'Desa els colors'],
    'Background animation': ['Animación de fondo', 'Animació de fons'],
    '(home screen)': ['(pantalla de inicio)', "(pantalla d'inici)"],
    'None': ['Ninguna', 'Cap'],
    'Background: {x}': ['Fondo: {x}', 'Fons: {x}'],
    'Background: None': ['Fondo: ninguno', 'Fons: cap'],
    'Background module not loaded.': ['El módulo de fondo no está cargado.', 'El mòdul de fons no està carregat.'],
    'Shown behind the empty-chat home screen; follows the theme colors.': ['Se muestra detrás de la pantalla de inicio del chat vacío; sigue los colores del tema.', "Es mostra darrere de la pantalla d'inici del xat buit; segueix els colors del tema."],
    'Pick a look.': ['Elige un estilo.', 'Tria un estil.'],
    'Chat width': ['Ancho del chat', 'Amplada del xat'],
    '(this device only)': ['(solo este dispositivo)', '(només aquest dispositiu)'],
    'Drag right to the end for full width': ['Arrastra del todo a la derecha para ancho completo', 'Arrossega del tot a la dreta per a amplada completa'],
    // Cloud sync
    'Syncing…': ['Sincronizando…', 'Sincronitzant…'],
    'Resolving folder…': ['Buscando la carpeta…', 'Cercant la carpeta…'],
    'Syncing to {x} in your own Dropbox': ['Sincronizando con {x} en tu propio Dropbox', 'Sincronitzant amb {x} al teu propi Dropbox'],
    'Syncing to {x} in your own Dropbox · sharing via {y}': ['Sincronizando con {x} en tu propio Dropbox · compartiendo vía {y}', 'Sincronitzant amb {x} al teu propi Dropbox · compartint via {y}'],
    'Syncs to a folder in your own Dropbox — nobody else on the team can see it.': ['Se sincroniza con una carpeta de tu propio Dropbox: nadie más del equipo puede verla.', "Se sincronitza amb una carpeta del teu propi Dropbox: ningú més de l'equip la pot veure."],
    'Dropbox app key (Full Dropbox access)': ['Clave de app de Dropbox (acceso completo a Dropbox)', "Clau d'app de Dropbox (accés complet a Dropbox)"],
    // Notifications
    'Get a system notification when a conversation finishes.': ['Recibe una notificación del sistema cuando termine una conversación.', 'Rep una notificació del sistema quan acabi una conversa.'],
    'Enable notifications': ['Activar notificaciones', 'Activa les notificacions'],
    'Disable notifications': ['Desactivar notificaciones', 'Desactiva les notificacions'],
    'Not supported': ['No compatible', 'No compatible'],
    'Blocked by browser': ['Bloqueadas por el navegador', 'Bloquejades pel navegador'],
    'This browser does not support notifications.': ['Este navegador no admite notificaciones.', 'Aquest navegador no admet notificacions.'],
    'Notifications are blocked. Re-enable in your browser settings, then come back here.': ['Las notificaciones están bloqueadas. Vuelve a activarlas en los ajustes del navegador y regresa aquí.', 'Les notificacions estan bloquejades. Torna-les a activar a la configuració del navegador i torna aquí.'],
    'You will be notified when conversations finish.': ['Recibirás un aviso cuando terminen las conversaciones.', 'Rebràs un avís quan acabin les converses.'],
    'Muted in sandpie. Click to turn back on (no browser prompt needed).': ['Silenciadas en sandpie. Haz clic para reactivarlas (sin pedir permiso al navegador).', 'Silenciades a sandpie. Fes clic per reactivar-les (sense demanar permís al navegador).'],
    'Notification text': ['Texto de la notificación', 'Text de la notificació'],
    'placeholders: {title} {sec} {tokens} {rate}': ['variables: {title} {sec} {tokens} {rate}', 'variables: {title} {sec} {tokens} {rate}'],
    'Keep generating when screen is locked': ['Seguir generando con la pantalla bloqueada', 'Continua generant amb la pantalla bloquejada'],
    '(Android, silent audio)': ['(Android, audio silencioso)', '(Android, àudio silenciós)'],
    'Play a chime when a turn ends': ['Sonar un aviso al terminar cada turno', 'Fes sonar un avís en acabar cada torn'],
    // Speech (dictation)
    'Speak instead of typing — the dictated text streams into the prompt box as you talk. Transcription runs': ['Habla en lugar de escribir: el texto dictado aparece en el cuadro del mensaje mientras hablas. La transcripción se ejecuta', "Parla en lloc d'escriure: el text dictat apareix al quadre del missatge mentre parles. La transcripció s'executa"],
    'fully on-device': ['completamente en el dispositivo', 'completament al dispositiu'],
    'with Whisper: your microphone audio never leaves this tab. The first use downloads the model (cached after).': ['con Whisper: el audio del micrófono nunca sale de esta pestaña. El primer uso descarga el modelo (luego queda en caché).', "amb Whisper: l'àudio del micròfon no surt mai d'aquesta pestanya. El primer ús baixa el model (després queda a la memòria cau)."],
    'Browser native (Web Speech) — fast, live text': ['Nativo del navegador (Web Speech): rápido, texto en directo', 'Natiu del navegador (Web Speech): ràpid, text en directe'],
    'Whisper on-device — private, audio never leaves the tab': ['Whisper en el dispositivo: privado, el audio no sale de la pestaña', "Whisper al dispositiu: privat, l'àudio no surt de la pestanya"],
    "Desktop Chrome/Edge route the audio through the browser's speech service; Android runs it on-device.": ['Chrome/Edge de escritorio envían el audio al servicio de voz del navegador; Android lo procesa en el dispositivo.', "Chrome/Edge d'escriptori envien l'àudio al servei de veu del navegador; Android el processa al dispositiu."],
    'This browser has no Web Speech API — Whisper on-device will be used instead.': ['Este navegador no tiene Web Speech API: se usará Whisper en el dispositivo.', "Aquest navegador no té Web Speech API: s'usarà Whisper al dispositiu."],
    'Whisper runs fully in this tab; the first use downloads the model.': ['Whisper se ejecuta entero en esta pestaña; el primer uso descarga el modelo.', "Whisper s'executa sencer en aquesta pestanya; el primer ús baixa el model."],
    'This browser lacks microphone/worker support, so on-device speech is unavailable.': ['Este navegador no admite micrófono o workers, así que el dictado en el dispositivo no está disponible.', 'Aquest navegador no admet micròfon o workers, així que el dictat al dispositiu no està disponible.'],
    'Spoken language': ['Idioma hablado', 'Idioma parlat'],
    'Download model now': ['Descargar el modelo ahora', 'Baixa el model ara'],
    // Text to speech
    'Read assistant replies aloud. Everything runs in this tab — no server, no keys.': ['Lee en voz alta las respuestas del asistente. Todo se ejecuta en esta pestaña: sin servidor ni claves.', "Llegeix en veu alta les respostes de l'assistent. Tot s'executa en aquesta pestanya: sense servidor ni claus."],
    'Browser voices': ['Voces del navegador', 'Veus del navegador'],
    'use the voices installed on your device (instant);': ['usan las voces instaladas en tu dispositivo (al instante);', 'fan servir les veus instal·lades al teu dispositiu (a l’instant);'],
    'downloads a neural voice once (~15-60 MB) and runs it on WASM.': ['descarga una voz neuronal una vez (~15-60 MB) y la ejecuta en WASM.', 'baixa una veu neuronal una vegada (~15-60 MB) i l’executa en WASM.'],
    'Browser voices (Web Speech) — instant, uses your OS voices': ['Voces del navegador (Web Speech): al instante, usa las voces del sistema', 'Veus del navegador (Web Speech): a l’instant, fa servir les veus del sistema'],
    'Piper on-device — neural voice, downloaded once': ['Piper en el dispositivo: voz neuronal, se descarga una vez', 'Piper al dispositiu: veu neuronal, es baixa una vegada'],
    'Voice': ['Voz', 'Veu'],
    'Piper voice': ['Voz de Piper', 'Veu de Piper'],
    'The voice downloads on first use and is cached by the browser.': ['La voz se descarga la primera vez y el navegador la guarda en caché.', 'La veu es baixa la primera vegada i el navegador la desa a la memòria cau.'],
    'Speed —': ['Velocidad —', 'Velocitat —'],
    'Test voice': ['Probar la voz', 'Prova la veu'],
    // Wake phrase and spoken replies (Settings > Speech)
    "Replies are read aloud by an on-device voice in your account language. It downloads once when the language is chosen, then works offline.": ["Las respuestas se leen en voz alta con una voz en el dispositivo, en el idioma de tu cuenta. Se descarga una vez al elegir el idioma y después funciona sin conexión.", "Les respostes es llegeixen en veu alta amb una veu al dispositiu, en l'idioma del teu compte. Es baixa una vegada quan tries l'idioma i després funciona sense connexió."],
    "Checking the voice…": ["Comprobando la voz…", "Comprovant la veu…"],
    "Voice {x} is downloaded.": ["La voz {x} está descargada.", "La veu {x} està baixada."],
    "Voice {x} is downloading or will download shortly.": ["La voz {x} se está descargando o se descargará en breve.", "La veu {x} s'està baixant o es baixarà aviat."],
    "No on-device voice for this language yet; a browser voice is used where the device has one.": ["Aún no hay voz en el dispositivo para este idioma; se usa una voz del navegador si el dispositivo la tiene.", "Encara no hi ha veu al dispositiu per a aquest idioma; es fa servir una veu del navegador si el dispositiu en té."],
    "The voice engine could not load (offline?).": ["No se ha podido cargar el motor de voz (¿sin conexión?).", "No s'ha pogut carregar el motor de veu (sense connexió?)."],
    "Speak replies after “OK SandPie”": ["Leer las respuestas después de “OK SandPie”", "Llegeix les respostes després de “OK SandPie”"],
    "On this device, replies to a request started with the wake phrase are read aloud, and so are later ones in that chat. Tapping the page or typing stops it; scrolling does not.": ["En este dispositivo, las respuestas a una petición que empieza con la frase de activación se leen en voz alta, y también las siguientes de ese chat. Tocar la página o escribir lo detiene; desplazarse no.", "En aquest dispositiu, les respostes a una petició que comença amb la frase d'activació es llegeixen en veu alta, i també les següents d'aquest xat. Tocar la pàgina o escriure ho atura; desplaçar-se no."],
    "Listen for “OK SandPie”": ["Escuchar “OK SandPie”", "Escolta “OK SandPie”"],
    "On-device detection while SandPie is visible. Works on web, desktop and Android. A 40 MB English model downloads once. Say your request after it; it is sent when you stop speaking.": ["Detección en el dispositivo mientras SandPie está visible. Funciona en la web, el escritorio y Android. Se descarga una vez un modelo en inglés de 40 MB. Di tu petición justo después; se envía cuando dejas de hablar.", "Detecció al dispositiu mentre SandPie és visible. Funciona al web, a l'escriptori i a Android. Es baixa una vegada un model en anglès de 40 MB. Digues la teva petició just després; s'envia quan deixes de parlar."],
    "Off.": ["Desactivado.", "Desactivat."],
    "Listening for “OK SandPie”.": ["Escuchando “OK SandPie”.", "Escoltant “OK SandPie”."],
    "Paused while the microphone or speaker is busy.": ["En pausa mientras el micrófono o el altavoz están ocupados.", "En pausa mentre el micròfon o l'altaveu estan ocupats."],
    "Preparing offline detection…": ["Preparando la detección sin conexión…", "Preparant la detecció sense connexió…"],
    "Preparing response": ["Preparando la respuesta", "Preparant la resposta"],
    "Stopped": ["Detenido", "Aturat"],
    "{n} step": ["{n} paso", "{n} pas"],
    "{n} steps": ["{n} pasos", "{n} passos"],
    "Working out the next step": ["Trabajando en el siguiente paso", "Treballant en el següent pas"],
    "Downloading the offline English model…": ["Descargando el modelo en inglés sin conexión…", "Baixant el model en anglès sense connexió…"],
    "Downloading the offline English model… {n}%": ["Descargando el modelo en inglés sin conexión… {n}%", "Baixant el model en anglès sense connexió… {n}%"],
    "Wake word heard — opening dictation…": ["Frase de activación detectada: abriendo el dictado…", "Frase d'activació detectada: obrint el dictat…"],
    "Retry wake word": ["Reintentar la frase de activación", "Torna a provar la frase d'activació"],
    "Cancel setup": ["Cancelar la configuración", "Cancel·la la configuració"],
    "Cancel download": ["Cancelar la descarga", "Cancel·la la baixada"],
    'Catalan voice found on this device.': ['Hay una voz en catalán en este dispositivo.', 'Hi ha una veu en català en aquest dispositiu.'],
    'No Catalan voice installed on this device — install one (Windows: Settings > Time & language > Speech) or use Piper.': ['No hay ninguna voz en catalán instalada en este dispositivo: instala una (Windows: Configuración > Hora e idioma > Voz) o usa Piper.', 'No hi ha cap veu en català instal·lada en aquest dispositiu: instal·la’n una (Windows: Configuració > Hora i idioma > Veu) o fes servir Piper.'],
    'Loading system voices… if none appear, this device has no TTS voices installed.': ['Cargando las voces del sistema… si no aparece ninguna, este dispositivo no tiene voces instaladas.', 'Carregant les veus del sistema… si no n’apareix cap, aquest dispositiu no té veus instal·lades.'],
    'This browser has no Web Speech API — use the Piper engine.': ['Este navegador no tiene Web Speech API: usa el motor Piper.', 'Aquest navegador no té Web Speech API: fes servir el motor Piper.'],
    // System (the prompt text itself is never translated)
    'Use this box to add your own': ['Usa este cuadro para añadir tus propias', 'Fes servir aquest quadre per afegir les teves pròpies'],
    'rules or persona': ['reglas o personalidad', 'regles o personalitat'],
    'for the AI — anything you type here is': ['para la IA: todo lo que escribas aquí se', 'per a la IA: tot el que hi escriguis'],
    'appended': ['añade', "s'afegeix"],
    'to the base prompt and sent to the AI in': ['al prompt base y se envía a la IA en', "al prompt base i s'envia a la IA a"],
    'every conversation': ['todas las conversaciones', 'totes les converses'],
    'Reset to default': ['Restablecer el predeterminado', 'Restableix el predeterminat'],
    'Append to the base prompt (optional)…': ['Añadir al prompt base (opcional)…', 'Afegeix al prompt base (opcional)…'],
    'Skills': ['Habilidades', 'Habilitats'],
    'Tools': ['Herramientas', 'Eines'],
    'No {x}/ folder yet.': ['Aún no hay carpeta {x}/.', 'Encara no hi ha cap carpeta {x}/.'],
    'disabled (dev mode)': ['desactivada (modo desarrollo)', 'desactivada (mode desenvolupament)'],
    // Secrets
    'Secrets': ['Secretos', 'Secrets'],
    'Tokens, keys and passwords are caught automatically when you send one, when a file you work with contains one, or when a command prints one. The model only ever sees a placeholder like': ['Los tokens, claves y contraseñas se detectan solos cuando envías uno, cuando un archivo con el que trabajas contiene uno o cuando un comando lo imprime. El modelo solo ve un marcador como', "Els tokens, claus i contrasenyes es detecten sols quan n'envies un, quan un fitxer amb què treballes en conté un o quan una ordre l'imprimeix. El model només veu un marcador com"],
    '; sandpie fills in the real value when a command runs. Files where a secret was found are left where they are.': ['; sandpie pone el valor real cuando se ejecuta un comando. Los archivos donde se encontró un secreto se quedan donde están.', "; sandpie hi posa el valor real quan s'executa una ordre. Els fitxers on s'ha trobat un secret es queden on són."],
    'Encrypted with your account key before syncing.': ['Se cifra con la clave de tu cuenta antes de sincronizar.', "Es xifra amb la clau del teu compte abans de sincronitzar."],
    'Unlocking…': ['Desbloqueando…', 'Desbloquejant…'],
    "Can't unlock: sign in again, or reconnect. New secrets are still hidden from the model, but they are kept on this page only until then.": ['No se puede desbloquear: vuelve a iniciar sesión o reconéctate. Los secretos nuevos siguen ocultos para el modelo, pero hasta entonces solo se guardan en esta página.', "No es pot desbloquejar: torna a iniciar la sessió o reconnecta't. Els secrets nous continuen ocults per al model, però fins aleshores només es guarden en aquesta pàgina."],
    'Try again': ['Reintentar', 'Torna-ho a provar'],
    'No secrets yet.': ['Aún no hay secretos.', 'Encara no hi ha secrets.'],
    'Copy': ['Copiar', 'Copia'],
    'Not a secret': ['No es un secreto', 'No és un secret'],
    'Sent in a chat message': ['Enviado en un mensaje', 'Enviat en un missatge'],
    'Found in an earlier message': ['Encontrado en un mensaje anterior', 'Trobat en un missatge anterior'],
    'Found in command output': ['Encontrado en la salida de un comando', "Trobat a la sortida d'una ordre"],
    'GitHub token': ['Token de GitHub', 'Token de GitHub'],
    'Anthropic API key': ['Clave API de Anthropic', "Clau API d'Anthropic"],
    'OpenRouter API key': ['Clave API de OpenRouter', "Clau API d'OpenRouter"],
    'OpenAI API key': ['Clave API de OpenAI', "Clau API d'OpenAI"],
    'Slack token': ['Token de Slack', 'Token de Slack'],
    'AWS access key': ['Clave de acceso de AWS', "Clau d'accés d'AWS"],
    'AWS secret key': ['Clave secreta de AWS', "Clau secreta d'AWS"],
    'Google API key': ['Clave API de Google', 'Clau API de Google'],
    'Stripe key': ['Clave de Stripe', 'Clau de Stripe'],
    'Dropbox token': ['Token de Dropbox', 'Token de Dropbox'],
    'Twilio key': ['Clave de Twilio', 'Clau de Twilio'],
    'Private key': ['Clave privada', 'Clau privada'],
    'Session token (JWT)': ['Token de sesión (JWT)', 'Token de sessió (JWT)'],
    'Bearer token': ['Token Bearer', 'Token Bearer'],
    'Password in a URL': ['Contraseña en una URL', 'Contrasenya en un URL'],
    'Password': ['Contraseña', 'Contrasenya'],
    'Secret from a config file': ['Secreto de un archivo de configuración', "Secret d'un fitxer de configuració"],
    'Secret file': ['Archivo secreto', 'Fitxer secret'],
    'locked (saved with another key)': ['bloqueado (guardado con otra clave)', 'bloquejat (desat amb una altra clau)'],
    'expired': ['caducado', 'caducat'],
    'a service rejected it — may be expired': ['un servicio lo rechazó — puede haber caducado', "un servei l'ha rebutjat — pot haver caducat"],
    'Found in a file': ['Encontrado en un archivo', 'Trobat en un fitxer'],
    'Imported': ['Importado', 'Importat'],
    'Written into a file': ['Escrito en un archivo', 'Escrit en un fitxer'],
    'In {where}': ['En {where}', 'A {where}'],
    'Imported from {where}': ['Importado de {where}', 'Importat de {where}'],
    'Written into {where}': ['Escrito en {where}', 'Escrit a {where}'],
    '{path} (on this PC)': ['{path} (en este PC)', '{path} (en aquest PC)'],
    '{path} (on {pc})': ['{path} (en {pc})', '{path} (a {pc})'],
    'another PC': ['otro PC', 'un altre PC'],
    'Saved values are also replaced in your stored conversations, and in the copies sandpie-server keeps. Conversations already on this device are checked automatically; this also downloads and checks the archived ones.': ['Los valores guardados también se sustituyen en tus conversaciones guardadas y en las copias que guarda sandpie-server. Las conversaciones que ya están en este dispositivo se revisan solas; esto también descarga y revisa las archivadas.', "Els valors desats també se substitueixen a les teves converses desades i a les còpies que guarda sandpie-server. Les converses que ja són en aquest dispositiu es revisen soles; això també descarrega i revisa les arxivades."],
    'Check all conversations': ['Revisar todas las conversaciones', 'Revisa totes les converses'],
    'Last check: {n} conversation files, {c} changed.': ['Última revisión: {n} archivos de conversación, {c} modificados.', 'Última revisió: {n} fitxers de conversa, {c} modificats.'],
    'Checking {i} of {n}…': ['Revisando {i} de {n}…', 'Revisant {i} de {n}…'],
    'SSH key': ['Clave SSH', 'Clau SSH'],
    'SSH key in {where}': ['Clave SSH en {where}', 'Clau SSH a {where}'],
    '{n} SSH private key file(s) are still stored unencrypted in {cloud} from before: {files}. sandpie keeps them in the vault now and no longer syncs them.': ['{n} archivo(s) de clave privada SSH siguen guardados sin cifrar en {cloud} de antes: {files}. sandpie ahora los guarda en la bóveda y ya no los sincroniza.', "{n} fitxer(s) de clau privada SSH encara estan desats sense xifrar a {cloud} d'abans: {files}. sandpie ara els guarda a la caixa forta i ja no els sincronitza."],
    'Remove them from {cloud}': ['Quitarlos de {cloud}', 'Treu-los de {cloud}'],
    'Delete these key files from {cloud}? They stay on this device and in the vault, and {cloud} keeps deleted files for a while.': ['¿Borrar estos archivos de clave de {cloud}? Se quedan en este dispositivo y en la bóveda, y {cloud} guarda los archivos borrados durante un tiempo.', "Vols esborrar aquests fitxers de clau de {cloud}? Es queden en aquest dispositiu i a la caixa forta, i {cloud} guarda els fitxers esborrats durant un temps."],
    'Removed {n} file(s) from {cloud}.': ['Se han quitado {n} archivo(s) de {cloud}.', "S'han tret {n} fitxer(s) de {cloud}."],
    'Not now': ['Ahora no', 'Ara no'],
    'Projects': ['Proyectos', 'Projectes'],
    'new': ['nuevo', 'nou'],
    'Remove this project': ['Quitar este proyecto', 'Treu aquest projecte'],
    'Item': ['Elemento', 'Element'],
    'choose': ['elige', 'tria'],
    'Apply': ['Aplicar', 'Aplica'],
    // Memory
    'Durable facts the model saves with the remember tool and reads back in every conversation. One Markdown file per fact under sandpie/memory/. Standing facts (user, feedback) are always in context; project and reference facts are promoted when their project is active and indexed otherwise.': ['Datos duraderos que el modelo guarda con la herramienta remember y vuelve a leer en cada conversación. Un archivo Markdown por dato en sandpie/memory/. Los datos permanentes (user, feedback) siempre están en contexto; los de project y reference se promueven cuando su proyecto está activo y, si no, quedan indexados.', "Dades duradores que el model desa amb l'eina remember i torna a llegir a cada conversa. Un fitxer Markdown per dada a sandpie/memory/. Les dades permanents (user, feedback) sempre són al context; les de project i reference es promouen quan el seu projecte és actiu i, si no, queden indexades."],
    'Search memories…': ['Buscar en la memoria…', 'Cerca a la memòria…'],
    '{n} memories': ['{n} recuerdos', '{n} records'],
    '{n} of {m}': ['{n} de {m}', '{n} de {m}'],
    'all': ['todos', 'tots'],
    'verified today': ['verificado hoy', 'verificat avui'],
    'verified {n}d ago': ['verificado hace {n} d', 'verificat fa {n} d'],
    'unverified': ['sin verificar', 'sense verificar'],
    'No memories yet. The model saves the first durable fact it learns about you or your projects.': ['Aún no hay recuerdos. El modelo guarda el primer dato duradero que aprende sobre ti o tus proyectos.', 'Encara no hi ha records. El model desa la primera dada duradora que aprèn sobre tu o els teus projectes.'],
    'No memory matches.': ['Ningún recuerdo coincide.', 'Cap record coincideix.'],
    'Open': ['Abrir', 'Obre'],
    'Forget': ['Olvidar', 'Oblida'],
    'Restore': ['Restaurar', 'Restaura'],
    'Delete memory "{name}"?': ['¿Borrar el recuerdo "{name}"?', 'Vols esborrar el record "{name}"?'],
    'Forgot "{name}"': ['Olvidado "{name}"', 'Oblidat "{name}"'],
    'Restored "{name}"': ['Restaurado "{name}"', 'Restaurat "{name}"'],
    'Consolidate near-duplicates': ['Consolidar casi duplicados', 'Consolida els gairebé duplicats'],
    'Nothing to consolidate': ['Nada que consolidar', 'Res a consolidar'],
    '{a} archived, {c} candidates': ['{a} archivados, {c} candidatos', '{a} arxivats, {c} candidats'],
    'Archived': ['Archivados', 'Arxivats'],
    'Forgotten or superseded facts, kept locally. Restore puts one back into the live store.': ['Datos olvidados o reemplazados, guardados en local. Restaurar lo devuelve al almacén activo.', 'Dades oblidades o substituïdes, desades en local. Restaura la torna al magatzem actiu.'],
    'Nothing archived.': ['Nada archivado.', 'Res arxivat.'],
    // Sharing
    '{n} app from the team hub': ['{n} app del hub del equipo', "{n} app del hub de l'equip"],
    '{n} apps from the team hub': ['{n} apps del hub del equipo', "{n} apps del hub de l'equip"],
    'From the team hub (auto-synced)': ['Del hub del equipo (sincronizado)', "Del hub de l'equip (sincronitzat)"],
    'Nothing shared with you yet — apps appear here automatically when a teammate publishes to the hub.': ['Aún no han compartido nada contigo: las apps aparecen aquí solas cuando alguien del equipo publica en el hub.', "Encara no han compartit res amb tu: les apps apareixen aquí soles quan algú de l'equip publica al hub."],
    // Share modal
    'Share \u201c{x}\u201d': ['Compartir \u201c{x}\u201d', 'Comparteix \u201c{x}\u201d'],
    'skill': ['skill', 'skill'],
    'Requested in \u201c{x}\u201d': ['Solicitado en \u201c{x}\u201d', 'Sol·licitat a \u201c{x}\u201d'],
    'Department:': ['Departamento:', 'Departament:'],
    'Main file:': ['Archivo principal:', 'Fitxer principal:'],
    'loading\u2026': ['cargando\u2026', 'carregant\u2026'],
    'no team folders available': ['no hay carpetas de equipo disponibles', 'no hi ha carpetes d’equip disponibles'],
    'Pick a department first.': ['Elige primero un departamento.', 'Tria primer un departament.'],
    'Sharing\u2026': ['Compartiendo\u2026', 'Compartint\u2026'],
    '\u2713 Shared to {x}': ['\u2713 Compartido en {x}', '\u2713 Compartit a {x}'],
    'Error: {x}': ['Error: {x}', 'Error: {x}'],
    'from {x}': ['de {x}', 'de {x}'],
    'Delete this shared folder for everyone': ['Eliminar esta carpeta compartida para todos', 'Elimina aquesta carpeta compartida per a tothom'],
    'Delete \u201c{x}\u201d from the {y} hub?\n\nThis removes it for everyone on the team and cannot be undone.': ['¿Eliminar \u201c{x}\u201d del hub {y}?\n\nEsto lo elimina para todo el equipo y no se puede deshacer.', 'Vols eliminar \u201c{x}\u201d del hub {y}?\n\nHo elimina per a tot l’equip i no es pot desfer.'],
    '\u2713 \u201c{x}\u201d deleted from the {y} hub.': ['\u2713 \u201c{x}\u201d eliminado del hub {y}.', '\u2713 \u201c{x}\u201d eliminat del hub {y}.'],
    '\u26a0 Cannot reach the hub \u2014 the shared folder was not deleted.': ['\u26a0 No se puede alcanzar el hub: la carpeta compartida no se eliminó.', '\u26a0 No es pot arribar al hub: la carpeta compartida no s’ha eliminat.'],
    '\u26a0 No permission to delete \u201c{x}\u201d on the hub.': ['\u26a0 Sin permiso para eliminar \u201c{x}\u201d en el hub.', '\u26a0 Sense permís per eliminar \u201c{x}\u201d al hub.'],
    '\u26a0 Delete failed: {x}': ['\u26a0 Error al eliminar: {x}', '\u26a0 Error en eliminar: {x}'],
    'Share target not found or empty: \u201c{x}\u201d. Check the path exists{y} and retry.': ['Destino de compartición no encontrado o vacío: \u201c{x}\u201d. Comprueba que la ruta existe{y} y reinténtalo.', 'Destí de compartició no trobat o buit: \u201c{x}\u201d. Comprova que el camí existeix{y} i torna-ho a provar.'],
    ' on this PC': [' en este PC', ' en aquest PC'],
    ' in the workspace (OPFS)': [' en el espacio de trabajo (OPFS)', ' a l’espai de treball (OPFS)'],

    // Confirm/alert dialogs (memory, conversations, opfs, projects, fonts)
    'Delete memory "{name}"?': ['¿Eliminar la memoria "{name}"?', 'Vols eliminar la memòria "{name}"?'],
    'Remove the last {n} message(s)?': ['¿Eliminar los últimos {n} mensaje(s)?', 'Vols eliminar els últims {n} missatge(s)?'],
    'Remove this project from the list? (Conversations stay; they fall back to the default project.)': ['¿Quitar este proyecto de la lista? (Las conversaciones se quedan; vuelven al proyecto por defecto.)', 'Vols treure aquest projecte de la llista? (Les converses es queden; tornen al projecte per defecte.)'],
    ' This will also remove the cloud copy.': [' Esto también eliminará la copia en la nube.', ' Això també eliminarà la còpia al núvol.'],
    'Delete conversation "{name}"?': ['¿Eliminar la conversación "{name}"?', 'Vols eliminar la conversa "{name}"?'],
    'Delete {n} conversations?': ['¿Eliminar {n} conversaciones?', 'Vols eliminar {n} converses?'],
    'Permission request failed: {x}': ['Falló la solicitud de permiso: {x}', 'Ha fallat la sol·licitud de permís: {x}'],
    'Persistence not granted. Browser may evict data under pressure.': ['Persistencia no concedida. El navegador puede borrar datos bajo presión.', 'Persistència no concedida. El navegador pot esborrar dades sota pressió.'],
    'Could not create folder: {x}': ['No se pudo crear la carpeta: {x}', 'No s’ha pogut crear la carpeta: {x}'],
    'Could not create file: {x}': ['No se pudo crear el archivo: {x}', 'No s’ha pogut crear el fitxer: {x}'],
    'A file named "{x}" already exists here.': ['Ya existe un archivo llamado "{x}" aquí.', 'Ja existeix un fitxer anomenat "{x}" aquí.'],
    'Could not rename: {x}': ['No se pudo renombrar: {x}', 'No s’ha pogut canviar el nom: {x}'],
    'Delete "{x}"?': ['¿Eliminar "{x}"?', 'Vols eliminar "{x}"?'],
    'Connect {x} first (Settings → Cloud sync).': ['Conecta {x} primero (Ajustes → Sincronización en la nube).', 'Connecta {x} primer (Configuració → Sincronització al núvol).'],
    'Delete font "{x}" from sandpie/fonts? This also removes its cloud copy.': ['¿Eliminar la fuente "{x}" de sandpie/fonts? Esto también elimina su copia en la nube.', 'Vols eliminar la font "{x}" de sandpie/fonts? Això també elimina la seva còpia al núvol.'],

    // Archive
    '{n} conversation': ['{n} conversación', '{n} conversa'],
    '{n} conversations': ['{n} conversaciones', '{n} converses'],
    'All': ['Todas', 'Totes'],
    'Last month': ['El mes pasado', 'El mes passat'],
    '{n} months': ['{n} meses', '{n} mesos'],
    'Date ↓': ['Fecha ↓', 'Data ↓'],
    'Date ↑': ['Fecha ↑', 'Data ↑'],
    'No conversations in this range': ['No hay conversaciones en este periodo', 'No hi ha converses en aquest període'],
    'No archived conversations match "{x}"': ['Ninguna conversación archivada coincide con "{x}"', 'Cap conversa arxivada coincideix amb "{x}"'],
    'Search archive…': ['Buscar en archivados…', 'Cerca als arxivats…'],
    'Open conversation': ['Abrir la conversación', 'Obre la conversa'],
    'Unarchive': ['Desarchivar', 'Desarxiva'],
    // Routines: the sidebar menu and the routine rows
    'Run now': ['Ejecutar ahora', 'Executa ara'],
    'Edit routine': ['Editar la rutina', 'Edita la rutina'],
    'Pause routine': ['Pausar la rutina', 'Posa en pausa la rutina'],
  'Rename routine': ['Renombrar la rutina', 'Canvia el nom de la rutina'],
    'Resume routine': ['Reanudar la rutina', 'Reprèn la rutina'],
    'View in side panel': ['Ver en el panel lateral', 'Mostra al panell lateral'],
    'Unregister (keep as normal chat)': ['Dar de baja (seguir como chat normal)', 'Dona de baixa (queda com a xat normal)'],
    'Unregister routine': ['Dar de baja la rutina', 'Dona de baixa la rutina'],
    'Delete routine': ['Eliminar la rutina', 'Elimina la rutina'],
    'Delete the routine "{x}" and its conversation?': ['¿Eliminar la rutina "{x}" y su conversación?', 'Vols eliminar la rutina "{x}" i la seva conversa?'],
    'Delete the routine "{x}"?': ['¿Eliminar la rutina "{x}"?', 'Vols eliminar la rutina "{x}"?'],
    'This routine does not run: {x}': ['Esta rutina no se ejecuta: {x}', "Aquesta rutina no s'executa: {x}"],
    'Paused — {x}': ['En pausa — {x}', 'En pausa — {x}'],
    'Next run: {x}': ['Próxima ejecución: {x}', 'Propera execució: {x}'],
    'routine updated': ['rutina actualizada', 'rutina actualitzada'],
    'Routine run — click to see its instructions': ['Ejecución de la rutina: haz clic para ver sus instrucciones', "Execució de la rutina: fes clic per veure'n les instruccions"],
    'off': ['pausa', 'pausa'],
    // File viewer header
    'Source': ['Código', 'Codi'],
    'Preview': ['Vista previa', 'Previsualització'],
    'Toggle rendered / source': ['Alternar vista / código', 'Alterna vista / codi'],
    'Open in new tab': ['Abrir en una pestaña nueva', 'Obre en una pestanya nova'],
    'Download': ['Descargar', 'Baixa'],
    'Pin file': ['Fijar el archivo', 'Fixa el fitxer'],
    'Unpin file': ['Dejar de fijar el archivo', 'Deixa de fixar el fitxer'],
    'Copy paths': ['Copiar rutas', 'Copia rutes'],
    'Copy path': ['Copiar ruta', 'Copia ruta'],
    'Download all': ['Descargar todo', 'Baixa-ho tot'],
    'Download as zip': ['Descargar como zip', 'Baixa com a zip'],
    'Delete all': ['Eliminar todo', 'Elimina-ho tot'],
    'Size: …': ['Tamaño: …', 'Mida: …'],
    'Share…': ['Compartir…', 'Comparteix…'],
    'Rename folder': ['Renombrar carpeta', 'Canvia el nom de la carpeta'],
    'Rename file': ['Renombrar archivo', 'Canvia el nom del fitxer'],
    'Rename': ['Renombrar', 'Canvia el nom'],
    'Upload files': ['Subir archivos', 'Puja fitxers'],
    'Sort by': ['Ordenar por', 'Ordena per'],
    'Alphabetical': ['Alfabético', 'Alfabètic'],
    'File size': ['Tamaño del archivo', 'Mida del fitxer'],
    'Last modified': ['Última modificación', 'Última modificació'],
    '{n} items selected': ['{n} elementos seleccionados', '{n} elements seleccionats'],
    '{n} conversations selected': ['{n} conversaciones seleccionadas', '{n} converses seleccionades'],
    'Pin all': ['Fijar todo', 'Fixa-ho tot'],
    'Archive all': ['Archivar todo', 'Arxiva-ho tot'],
    'Duplicate all': ['Duplicar todo', 'Duplica-ho tot'],
    'Duplicate': ['Duplicar', 'Duplica'],
    'Sort by projects': ['Ordenar por proyectos', 'Ordena per projectes'],
    'Sort historically': ['Ordenar históricamente', 'Ordena històricament'],
    'Pin': ['Fijar', 'Fixa'],
    'Unpin': ['Dejar de fijar', 'Deixa de fixar'],
    'Close side panel': ['Cerrar el panel lateral', 'Tanca el panell lateral'],
    'Open conversation': ['Abrir conversación', 'Obre la conversa'],
    'Edit routine': ['Editar rutina', 'Edita la rutina'],
    'Pause routine': ['Pausar rutina', 'Pausa la rutina'],
  'Rename routine': ['Renombrar rutina', 'Canvia el nom de la rutina'],
    'Resume routine': ['Reanudar rutina', 'Reprèn la rutina'],
    'Unregister (keep as normal chat)': ['Desregistrar (mantener como chat normal)', 'Desregistra (mantén com a xat normal)'],
    'Unregister routine': ['Desregistrar rutina', 'Desregistra la rutina'],
    'Delete routine': ['Eliminar rutina', 'Elimina la rutina'],
    '3 months': ['3 meses', '3 mesos'],
    'cloud folder': ['carpeta en la nube', 'carpeta al núvol'],
    '{n} change': ['{n} cambio', '{n} canvi'],
    '{n} changes': ['{n} cambios', '{n} canvis'],
    '{n} file': ['{n} archivo', '{n} fitxer'],
    'command': ['comando', 'ordre'],
    'turn': ['turno', 'torn'],
    'restore': ['restauración', 'restauració'],
    'rewind': ['rebobinado', 'rebobinat'],
    'recovered': ['recuperado', 'recuperat'],
    'added': ['añadido', 'afegit'],
    'changed': ['cambiado', 'canviat'],
    'deleted': ['eliminado', 'eliminat'],
    'moved': ['movido', 'mogut'],
    'conflict': ['conflicto', 'conflicte'],
    'Refresh': ['Actualizar', 'Actualitza'],
    'Switch project folder?': ['¿Cambiar de carpeta de proyecto?', 'Canviar de carpeta de projecte?'],
    'Move this conversation\'s working folder to the project “{x}”?': ['¿Mover la carpeta de trabajo de esta conversación al proyecto «{x}»?', 'Moure la carpeta de treball d\'aquesta conversa al projecte «{x}»?'],
    'Project folder: {x}': ['Carpeta del proyecto: {x}', 'Carpeta del projecte: {x}'],
    'none yet — an auto folder is created on first write': ['todavía ninguna — se crea una carpeta automática al primer escrito', 'encara cap — es crea una carpeta automàtica al primer escrit'],
    'Why:': ['Por qué:', 'Per què:'],
    'on this PC': ['en este PC', 'en aquest PC'],
    '(cloud)': ['(nube)', '(núm)'],
    'Current folder: {x}': ['Carpeta actual: {x}', 'Carpeta actual: {x}'],
    'Existing project — {x} ({y})': ['Proyecto existente — {x} ({y})', 'Projecte existent — {x} ({y})'],
    'Will create a new project': ['Se creará un proyecto nuevo', 'Es crearà un projecte nou'],
    'No such project — the model must re-request with create:true': ['No existe ese proyecto — el modelo debe repetir la petición con create:true', 'No existeix aquest projecte — el model ha de repetir la petició amb create:true'],
    'Deny': ['Denegar', 'Denega'],
    'Accept': ['Aceptar', 'Accepta'],
  };
  const CHROME_LANGS = ['es', 'ca'];
  // Content never translated: messages, thoughts, chat titles, file/folder/project names, code.
  const NO_SWEEP_CONTENT = '.bubble, .msg.think, pre, code, [contenteditable="true"], .cm-editor, ' +
    'ul.conv-list li .name, ul.fs-list .name, .proj-item:not(.auto) .nm, .hp-card:not(.new):not(.more):not(.ph) .nm, ' +
    '.file-viewer, #fileViewer, .md, [data-no-i18n]';
  const NO_SWEEP = 'textarea, input, ' + NO_SWEEP_CONTENT;
  // An input/textarea keeps what is typed in it, but its placeholder and title are chrome.
  const FIELD = 'input, textarea';
  const exact = new Map(), patterns = [];
  for (const [en, tr] of Object.entries(CHROME)) {
    if (!/\{[a-z]\}/.test(en)) { exact.set(en, tr); continue; }
    const names = [];
    const rx = '^' + en.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\{([a-z])\\\}/g, (_, v) => { names.push(v); return v === 'n' || v === 'm' ? '(\\d+)' : '([^\\n]+?)'; }) + '$';
    patterns.push({ rx: new RegExp(rx), names, tr });
  }
  function chromeLang() { const code = String(effective() || 'en').split(/[-_]/)[0].toLowerCase(); const i = CHROME_LANGS.indexOf(code); return i; }
  // English chrome string → the UI language ('' vars filled); unknown strings come back as they are.
  function t(en, vars) {
    const i = chromeLang();
    let out = en;
    if (i >= 0) {
      const hit = exact.get(en);
      if (hit) out = hit[i] || en;
      else for (const pt of patterns) { const m = pt.rx.exec(en); if (m) { let o = pt.tr[i] || en; pt.names.forEach((nm, k) => { o = o.split('{' + nm + '}').join(m[k + 1]); }); out = o; break; } }
    }
    if (vars) for (const k of Object.keys(vars)) out = out.split('{' + k + '}').join(String(vars[k]));
    return out;
  }
  // The English source of every node/attribute we rewrote, so a language switch can redo them.
  const srcText = new WeakMap();      // Text → { src, shown }
  const srcAttr = new WeakMap();      // Element → { attr: { src, shown } }
  const ATTRS = ['title', 'aria-label', 'placeholder'];
  const skip = (el) => !el || (el.closest && el.closest(NO_SWEEP));
  const skipAttrs = (el) => !el || (el.closest && el.closest(NO_SWEEP_CONTENT));
  function doText(n) {
    const raw = n.nodeValue;
    if (!raw || raw.length > 400 || !/[A-Za-z]/.test(raw)) return;
    const rec = srcText.get(n);
    let src = raw;
    if (rec && raw === rec.shown) src = rec.src;          // ours: re-translate from the source
    const lead = src.match(/^\s*/)[0], trail = src.match(/\s*$/)[0], core = src.trim();
    if (!core) return;
    const tr = t(core);
    const shown = tr === core ? src : lead + tr + trail;
    if (tr !== core || rec) srcText.set(n, { src, shown });
    if (shown !== raw) n.nodeValue = shown;
  }
  function doAttrs(el) {
    let recs = srcAttr.get(el);
    for (const a of ATTRS) {
      const v = el.getAttribute(a);
      if (!v || !/[A-Za-z]/.test(v)) continue;
      const rec = recs && recs[a];
      const src = rec && v === rec.shown ? rec.src : v;
      const tr = t(src);
      if (tr === src && !rec) continue;
      if (!recs) { recs = {}; srcAttr.set(el, recs); }
      recs[a] = { src, shown: tr };
      if (tr !== v) el.setAttribute(a, tr);
    }
  }
  function sweep(root) {
    if (!root) return;
    if (root.nodeType === 3) { if (!skip(root.parentElement)) doText(root); return; }
    if (root.nodeType !== 1) return;
    if (skip(root)) { if (root.matches(FIELD) && !skipAttrs(root)) doAttrs(root); return; }
    doAttrs(root);
    const w = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => {
        if (n.nodeType !== 1 || !n.closest(NO_SWEEP)) return NodeFilter.FILTER_ACCEPT;
        if (n.matches(FIELD) && !skipAttrs(n)) doAttrs(n);
        return NodeFilter.FILTER_REJECT;
      },
    });
    let n; while ((n = w.nextNode())) { if (n.nodeType === 3) doText(n); else doAttrs(n); }
  }
  let observer = null;
  function startSweep() {
    sweep(document.body);
    if (observer || typeof MutationObserver === 'undefined') return;
    observer = new MutationObserver((muts) => {
      for (const m of muts) {
        if (m.type === 'childList') { for (const n of m.addedNodes) sweep(n); }
        else if (m.type === 'attributes') { if (!skipAttrs(m.target)) doAttrs(m.target); }
        else if (m.type === 'characterData') { if (!skip(m.target.parentElement)) doText(m.target); }
      }
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  }

  // Paint once the composer exists (this script loads in <head>, before the DOM).
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => { try { applyUi(); startSweep(); } catch (_) {} }, { once: true });
  } else {
    try { applyUi(); startSweep(); } catch (_) {}
  }

  return { detect, effective, isAuto, stored, set, name, nativeName, options, applyUi, uiString, t, sweep, CHROME, LANGUAGES, VARIANTS };
})();
window.SandpieLanguage = SandpieLanguage;
