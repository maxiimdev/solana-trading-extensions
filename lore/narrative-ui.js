(() => {
  if (globalThis.__IPV2_NARRATIVE_UI__) return;
  globalThis.__IPV2_NARRATIVE_UI__ = true;
  document.documentElement.dataset.ipv2NarrativeUiLoaded = "1";

  const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
  const FLOATING_STORAGE_KEY = "ai-narrative:floating:v1";
  const POPUP_ID = "ipv2-narrative-popup";
  const CHAT_STORAGE_PREFIX = "ipv2:narrative-chat:";
  const jobs = new Map();
  const SETTINGS_KEY="pulse:research-settings:v1";
  let settings;
  try{settings=JSON.parse(window.localStorage.getItem(SETTINGS_KEY)||"{}");}catch{settings={};}
  const SUPPORTED_LANGUAGES = new Set("en ru es fr de pt it zh ja ko vi tr id hi ar uk pl".split(" "));
  const normalizedLang=raw=>{
    const code=String(raw||"").toLowerCase().replace("_","-").split("-")[0];
    return SUPPORTED_LANGUAGES.has(code)?code:"en";
  };
  const browserLang=()=>normalizedLang(
    globalThis.chrome?.i18n?.getUILanguage?.() || navigator.languages?.[0] || navigator.language || "en");
  const languageMode=SUPPORTED_LANGUAGES.has(settings?.language)||settings?.language==="auto"
    ?settings.language:"auto";
  settings={languageMode,language:languageMode==="auto"?browserLang():languageMode,
    translate:typeof settings?.translate==="boolean"?settings.translate:true};
  // chrome.storage settings are loaded asynchronously. Until they arrive,
  // do not flash a translation placeholder using an outdated browser locale.
  let sharedSettingsResolved=typeof globalThis.chrome?.storage?.local?.get!=="function";
  const sourceTranslationEnabled=()=>sharedSettingsResolved&&settings.translate&&
    settings.language!=="en";
  const copy=(en,ru)=>settings.language==="ru"?ru:en;
  // The toolbar popup and the panel share one copy of the settings in chrome.storage.
  const SHARED_SETTINGS_KEY = "lore:settings";
  let enabled = true;
  // The LORE mark: an eye between crescent arcs. Arcs are separate paths so the launcher can light them in turn.
  const LORE_MARK = `<svg class="lore-mark" viewBox="0 0 100 100" aria-hidden="true">
      <path class="lore-arc a3" d="M23 37Q50-6 77 37Q50 4 23 37Z"/><path class="lore-arc a2" d="M18 44Q50 2 82 44Q50 14 18 44Z"/><path class="lore-arc a1" d="M15 50Q50 14 85 50Q50 31 15 50Z"/>
      <path class="lore-arc a1" d="M15 50Q50 86 85 50Q50 69 15 50Z"/><path class="lore-arc a2" d="M18 56Q50 98 82 56Q50 86 18 56Z"/><path class="lore-arc a3" d="M23 63Q50 106 77 63Q50 96 23 63Z"/>
      <circle class="lore-pupil" cx="50" cy="50" r="6"/></svg>`;
  const TRIGGER_W = 88;

  let currentPair = "";
  let trigger = null;
  let floatingState = loadFloatingState();
  let suppressTriggerClickUntil = 0;
  let popup = null;
  let ensureQueued = false;

  function loadFloatingState() {
    try {
      const saved = JSON.parse(window.localStorage.getItem(FLOATING_STORAGE_KEY) || "null");
      return {
        x: Number.isFinite(saved?.x) ? saved.x : null,
        y: Number.isFinite(saved?.y) ? saved.y : null,
        expanded: saved?.expanded === true,
      };
    } catch {
      return { x: null, y: null, expanded: false };
    }
  }

  function persistFloatingState() {
    try {
      window.localStorage.setItem(FLOATING_STORAGE_KEY, JSON.stringify(floatingState));
    } catch {}
  }

  function clamp(value, min, max) {
    return Math.max(min, Math.min(Math.max(min, max), value));
  }

  function panelWidth() {
    return Math.min(350, Math.max(240, window.innerWidth - 24));
  }

  function normalizeFloatingState() {
    const width = panelWidth();
    const x = Number.isFinite(floatingState.x) ? floatingState.x : window.innerWidth - width - 18;
    const y = Number.isFinite(floatingState.y) ? floatingState.y : 180;
    floatingState.x = clamp(x, 12, window.innerWidth - width - 12);
    floatingState.y = clamp(y, 12, window.innerHeight - 132);
  }

  function positionTrigger() {
    if (!trigger?.isConnected) return;
    normalizeFloatingState();
    trigger.style.left = `${Math.round(clamp(floatingState.x + panelWidth() - TRIGGER_W, 12, window.innerWidth - TRIGGER_W - 12))}px`;
    trigger.style.top = `${Math.round(floatingState.y)}px`;
    trigger.classList.toggle("is-docked", Boolean(popup));
  }

  function startFloatingDrag(event, mode) {
    if (event.button !== 0 && event.pointerType !== "touch") return;
    if (mode === "popup" && event.target.closest("button, input, textarea, select, a")) return;

    const handle = mode === "popup" ? popup?.querySelector(".ipv2-narrative-head") : trigger;
    const surface = mode === "popup" ? popup : trigger;
    if (!handle || !surface) return;

    const startX = event.clientX;
    const startY = event.clientY;
    if (!Number.isFinite(startX) || !Number.isFinite(startY)) return;
    normalizeFloatingState();

    const initialX = floatingState.x;
    const initialY = floatingState.y;
    // Cache geometry once on pointerdown. No getBoundingClientRect, popup rerender,
    // CSS transition or translucent backdrop repaint on every pointermove.
    const width = panelWidth();
    const visibleHeight = mode === "popup"
      ? Math.min(Math.max(132, surface.getBoundingClientRect().height || 180),
          Math.max(132, window.innerHeight - 24))
      : 38;
    const maxX = Math.max(12, window.innerWidth - width - 12);
    const maxY = Math.max(12, window.innerHeight - visibleHeight - 12);
    let moved = false;

    surface.classList.add("is-dragging");

    const onMove = (next) => {
      if (next.pointerId != null && event.pointerId != null &&
          next.pointerId !== event.pointerId) return;
      const dx = next.clientX - startX;
      const dy = next.clientY - startY;
      if (!moved && Math.abs(dx) + Math.abs(dy) < 3) return;
      moved = true;

      floatingState.x = clamp(initialX + dx, 12, maxX);
      floatingState.y = clamp(initialY + dy, 12, maxY);
      if (mode === "popup") {
        // The pointer position is applied directly in this event; no animation lag.
        surface.style.left = `${floatingState.x}px`;
        surface.style.top = `${floatingState.y}px`;
      } else {
        surface.style.left = `${clamp(floatingState.x + width - TRIGGER_W, 12, window.innerWidth - TRIGGER_W - 12)}px`;
        surface.style.top = `${floatingState.y}px`;
      }
      next.preventDefault?.();
    };

    const onEnd = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
      surface.classList.remove("is-dragging");
      if (event.pointerId != null && handle.hasPointerCapture?.(event.pointerId)) {
        try { handle.releasePointerCapture(event.pointerId); } catch {}
      }
      if (moved) {
        // Prevent drag-and-release from opening/closing the launcher.
        suppressTriggerClickUntil = Date.now() + 300;
        persistFloatingState();
      }
    };

    if (event.pointerId != null) {
      try { handle.setPointerCapture?.(event.pointerId); } catch {}
    }
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
    event.stopPropagation?.();
    if (mode === "popup") event.preventDefault?.();
  }

  function pairKey() {
    const current = globalThis.__NARRATIVE_PLATFORM_CONTEXT__?.current();
    if (current?.key) return current.key;
    const value = /^\/meme\/([1-9A-HJ-NP-Za-km-z]{32,44})\/?$/i.exec(location.pathname)?.[1] ?? "";
    return BASE58.test(value) ? value : "";
  }

  function client() {
    return globalThis.__IPV2_NARRATIVE_COLLECTOR_CLIENT__ ?? null;
  }

  // The UI state, not merely the existence of a token URL, controls network work.
  function isActive(key) {
    return Boolean(floatingState.expanded && popup?.isConnected &&
      popup.dataset.pair === key && pairKey() === key);
  }

  function chatStorageKey(key) {
    return `${CHAT_STORAGE_PREFIX}${key}`;
  }

  function normalizeChatMessages(value) {
    if (!Array.isArray(value)) return [];
    return value.slice(-16).map((row) => ({
      role: row?.role === "assistant" ? "assistant" : "user",
      content: String(row?.content ?? "").trim().slice(0, 2000),
    })).filter((row) => row.content);
  }

  function loadChatMessages(key) {
    try {
      const rows=normalizeChatMessages(JSON.parse(
        window.sessionStorage.getItem(chatStorageKey(key))||"[]"));
      // Repair old clients that persisted unanswered user bubbles after
      // CHAT_COIN_ID_REQUIRED; a completed chat always ends in an answer.
      const count=rows.length;
      while(rows.at(-1)?.role==="user")rows.pop();
      if(rows.length!==count)window.sessionStorage.setItem(chatStorageKey(key),
        JSON.stringify(rows));
      return rows;
    } catch {
      return [];
    }
  }

  function saveChatMessages(job) {
    try {
      window.sessionStorage.setItem(
        chatStorageKey(job.key),
        JSON.stringify(normalizeChatMessages(job.chatMessages)),
      );
    } catch {}
  }

  function jobFor(key) {
    let job = jobs.get(key);
    if (!job) {
      job = {
        key,
        context: null,
        contextPromise: null,
        contextAtMs: 0,
        lastSourceRefreshAtMs: 0,
        lateMetadataRefreshScheduled: false,
        translation: "",
        translationMain: "",
        translationQuoted: "",
        translationPromise: null,
        translationError: "",
        translationSkipped: false,
        translationLanguage: null,
        translationGeneration: 0,
        quick: null,
        quickPromise: null,
        quickError: "",
        project: null,
        projectPromise: null,
        projectError: "",
        projectSkipped: false,
        research: null,
        researchPromise: null,
        researchError: "",
        chatMessages: loadChatMessages(key),
        chatPromise: null,
        chatRemaining: null,
        chatError: "",
      };
      jobs.set(key, job);
      while (jobs.size > 32) {const oldKey=jobs.keys().next().value;
        const old=jobs.get(oldKey);if(old?.exportUrl)URL.revokeObjectURL(old.exportUrl);jobs.delete(oldKey);}
    }
    return job;
  }

  function tokenLabel(job) {
    const token = job?.context?.token ?? {};
    const name = String(token.name ?? "").trim();
    const ticker = String(token.ticker ?? "").trim();
    if (name && ticker && name.toLowerCase() !== ticker.toLowerCase()) return `${name} · ${ticker}`;
    return name || ticker || "Narrative";
  }

  function pageHasAttachedStatusLink() {
    return [...document.links].some((anchor) => {
      const href = String(anchor.href ?? "");
      return /^https?:\/\/(?:www\.)?(?:x|twitter)\.com\/[^/?#]+\/status\/\d+/i.test(href);
    });
  }

  async function prefetch(key, { force = false, includeSource = false } = {}) {
    if (!isActive(key)) return null;
    const api = client();
    if (!api || !key) return null;
    const job = jobFor(key);
    const sourceMissing = (c) => includeSource &&
      (c?.platform !== "axiom" || (c?.chain && c.chain !== "solana")) &&
      !c?.sourceResearchAttempted && !c?.attachedTweet?.text &&
      Boolean(c?.token?.attachedTweetUrl || c?.token?.xProfileUrl);
    if (job.context && !force && !sourceMissing(job.context)) return job.context;

    if (job.contextPromise) {
      const existing = await job.contextPromise;
      if (!force && !sourceMissing(existing)) return existing;
    }

    const promise = api.collect({ force, includeSource }).then((result) => {
      if (result?.ok && result.context) {
        job.context = result.context;
        job.contextAtMs = Date.now();
        renderIfOpen(key);
        return result.context;
      }
      return null;
    }).catch(() => null).finally(() => {
      if (job.contextPromise === promise) job.contextPromise = null;
    });
    job.contextPromise = promise;
    return promise;
  }

  function contextNeedsSourceRefresh(job) {
    if (!job?.context) return false;
    const insufficient = job.context.platform && job.context.platform !== "axiom" && (
      !job.context.token?.name || !job.context.token?.ticker ||
      (job.context.platform === "terminal" && !job.context.token?.tokenAddress)
    );
    if (insufficient && Date.now() - Number(job.lastSourceRefreshAtMs || 0) >= 2000) return true;
    const hasAttached = Boolean(String(job.context?.attachedTweet?.text ?? "").trim());
    if (hasAttached) return false;

    // First external analysis should hydrate the already collected context, not re-fetch the whole page.
    if (job.context.platform && job.context.platform !== "axiom" &&
        !job.context.sourceResearchAttempted) return false;
    const token = job.context?.token ?? {};
    const hasStatusEvidence = Boolean(
      String(token.attachedTweetUrl ?? "").trim() ||
      pageHasAttachedStatusLink()
    );
    if (!hasStatusEvidence) return false;

    // Axiom can expose the status URL before the actual tweet payload is ready.
    // Treat URL-without-text as stale even when xSource.type is already "post".
    const interval = job.context?.platform && job.context.platform !== "axiom" ? 60_000 : 1200;
    return Date.now() - Number(job.lastSourceRefreshAtMs || 0) >= interval;
  }

  function setThinking(key, value) {
    if (pairKey() !== key || !trigger?.isConnected) return;
    if (value && !isActive(key)) return;
    trigger.classList.toggle("is-thinking", Boolean(value));
    // a finished read waiting behind a collapsed launcher lights the pupil
    const job = jobs.get(key);
    trigger.classList.toggle("is-ready", !value && !popup && Boolean(job?.brief?.result || job?.quick?.result));
  }

  function syncThinking(key, job) {
    setThinking(
      key,
      Boolean(job.briefPromise || job.translationPromise || job.quickPromise || job.projectPromise),
    );
  }

  function startQuickNarrative(key, api, job) {
    if (!isActive(key) || job.quick || job.quickPromise) return;
    job.quickPromise = api.quick().then((result) => {
      if (result?.ok && result.result) {
        job.quick = result;
      } else {
        job.quickError = String(result?.error ?? "Нарратив недоступен");
      }
      renderIfOpen(key);
      return result;
    }).catch((error) => {
      job.quickError = String(error?.message ?? error ?? "Нарратив недоступен");
      renderIfOpen(key);
    }).finally(() => {
      job.quickPromise = null;
      syncThinking(key, job);
    });
    syncThinking(key, job);
  }

  function startProjectResearch(key, api, job) {
    if (!isActive(key)) return;
    const website = String(job.context?.token?.website ?? "").trim();
    if (!website || job.project || job.projectPromise || job.projectSkipped) return;

    job.projectPromise = api.project().then((result) => {
      if (result?.ok) {
        const projectText = String(result.result?.project_ru ?? "").trim();
        const narrative = String(result.result?.narrative_ru ?? "").trim();
        if (result.skipped === true || (!projectText && !narrative)) {
          job.projectSkipped = true;
        } else {
          job.project = result;
        }
      } else {
        job.projectError = String(result?.error ?? "Проект недоступен");
      }
      renderIfOpen(key);
      return result;
    }).catch((error) => {
      job.projectError = String(error?.message ?? error ?? "Проект недоступен");
      renderIfOpen(key);
    }).finally(() => {
      job.projectPromise = null;
      syncThinking(key, job);
    });
    renderIfOpen(key);
    syncThinking(key, job);
  }

  const ANALYSIS_WATCHDOG_MS = 30_000;

  function scheduleLateMetadataRefresh(key, api, job, context) {
    if (!isActive(key)) return;
    const token = context?.token || {};
    if (!context || context.platform === "axiom" ||
        token.website || token.twitter || token.telegram ||
        token.discord || token.attachedTweetUrl ||
        job.lateMetadataRefreshScheduled) return;
    // Some terminals paint the social/project links AFTER the title and mint.
    // Revisit the DOM once when it settles; refresh the AI only if new evidence
    // actually appeared. This does not cause periodic paid AI calls.
    job.lateMetadataRefreshScheduled = true;
    const delay = Math.max(250, Number(
      globalThis.__IPV2_NARRATIVE_LATE_LINK_DELAY_FOR_TEST__ ?? 3500
    ));
    setTimeout(async () => {
      if (!isActive(key)) {
        job.lateMetadataRefreshScheduled = false;
        return;
      }
      try {
        const response = await api.collect({ force: true, includeSource: !api.brief&&!api.compact });
        const fresh = response?.ok ? response.context : null;
        if (!fresh || !isActive(key)) return;
        const before = job.context?.token || {};
        const after = fresh.token || {};
        const newlyAvailable = ["website","twitter","telegram","discord","attachedTweetUrl"]
          .some(field => !before[field] && Boolean(after[field])) ||
          (!job.context?.attachedTweet?.text && Boolean(fresh.attachedTweet?.text));
        if (!newlyAvailable) return;
        if (job.quickPromise) await job.quickPromise;
        if (!isActive(key)) return;
        job.context = fresh;
        job.brief=null;
        job.contextAtMs = Date.now();
        job.lastSourceRefreshAtMs = Date.now();
        job.quick = null;
        job.quickError = "";
        job.project = null;
        job.projectError = "";
        job.projectSkipped = false;
        job.translation = "";
        job.translationMain = "";
        job.translationQuoted = "";
        job.translationSkipped = false;
        job.translationError = "";
        startAnalysis(key);
      } catch {}
    }, delay);
  }

  function startAnalysis(key) {
    if (!isActive(key)) return;
    const api = client();
    if (!key) return;
    const job = jobFor(key);
    if(api?.autonomous||api?.compact){startCompactAnalysis(key,api,job);return;}
    if(api?.brief){startEvidenceAnalysis(key,api,job);return;}
    if (!api) {
      job.quickError = "сборщик контекста не загружен, обнови страницу терминала";
      renderIfOpen(key);
      return;
    }
    setThinking(key, true);
    clearTimeout(job.watchdog);
    job.watchdog = setTimeout(() => {
      if (!isActive(key) || job.quick || job.quickError) return;
      job.quickError = job.context
        ? "агент не ответил за 30 секунд"
        : "не удалось собрать данные монеты со страницы терминала";
      setThinking(key, false);
      renderIfOpen(key);
    }, ANALYSIS_WATCHDOG_MS);

    const refresh = contextNeedsSourceRefresh(job);
    if (refresh) {
      job.lastSourceRefreshAtMs = Date.now();
      job.quick = null;
      job.quickError = "";
      job.project = null;
      job.projectError = "";
      job.projectSkipped = false;
      job.translation = "";
      job.translationMain = "";
      job.translationQuoted = "";
      job.translationSkipped = false;
    }

    void prefetch(key, { force: refresh, includeSource: true }).then((context) => {
      if (!isActive(key)) return;
      if (!context) throw new Error("CONTEXT_UNAVAILABLE");
      const hasSourcePost = Boolean(String(context?.attachedTweet?.text ?? "").trim());
      scheduleLateMetadataRefresh(key, api, job, context);

      startQuickNarrative(key, api, job);

      if (!hasSourcePost || !sourceTranslationEnabled()) {
        job.translationSkipped = true;
        job.translation = "";
        job.translationMain = "";
        job.translationQuoted = "";
        job.translationError = "";
        startProjectResearch(key, api, job);
        renderIfOpen(key);
        syncThinking(key, job);
        return;
      }

      if (job.translation || job.translationPromise) {
        startProjectResearch(key, api, job);
        syncThinking(key, job);
        return;
      }

      job.translationPromise = api.translate().then((result) => {
        if (result?.ok) {
          const main = String(result.result?.main_translation_ru ?? "").trim();
          const quoted = String(result.result?.quoted_translation_ru ?? "").trim();
          const combined = String(result.result?.post_translation_ru ?? "").trim();
          job.translationMain = main || combined;
          job.translationQuoted = quoted;
          job.translation = combined || [
            job.translationMain,
            quoted ? `Вложенный пост\n${quoted}` : "",
          ].filter(Boolean).join("\n\n");
          if (result.skipped === true || !job.translation) job.translationSkipped = true;
        } else {
          job.translationError = String(result?.error ?? "Перевод недоступен");
        }
        renderIfOpen(key);
        return result;
      }).catch((error) => {
        job.translationError = String(error?.message ?? error ?? "Перевод недоступен");
        renderIfOpen(key);
      }).finally(() => {
        job.translationPromise = null;
        if (isActive(key)) startProjectResearch(key, api, job);
        syncThinking(key, job);
      });
      syncThinking(key, job);
    }).catch(() => {
      if (!isActive(key)) return;
      job.quickError = "Контекст недоступен";
      setThinking(key, false);
      renderIfOpen(key);
    });
  }

  // Default single-shot analysis: one answer, one loading state.
  function startCompactAnalysis(key,api,job,{force=false}={}) {
    if(!isActive(key)||job.briefPromise)return;
    if(!force&&job.brief?.result&&job.brief.language===settings.language&&
        Date.now()-Date.parse(job.brief.collectedAt||0)<90000){
      renderIfOpen(key);return;
    }
    const generation=(job.briefGeneration||0)+1;
    job.briefGeneration=generation;
    job.briefError="";job.briefProgress=null;
    const active=()=>isActive(key)&&job.briefGeneration===generation;
    const runner=api.autonomous||api.compact;
    const promise=runner({language:settings.language,force,isActive:active,
      onProgress:data=>{
        if(!active())return;
        if(data.context){
          job.context=data.context;job.contextAtMs=Date.now();
          scheduleLateMetadataRefresh(key,api,job,data.context);
          // Start source translation IMMEDIATELY after the DOM context arrives.
          // It must NOT wait for X/web research or the final narrative.
          if(sourceTranslationEnabled())startOptionalTranslation(key,api,job);
          renderIfOpen(key);
        }
      }}).then(result=>{
        if(!active())return result;
        if(result?.ok){job.brief=result;}
        else if(result?.error!=="RESEARCH_CANCELLED")
          job.briefError=String(result?.error||"Analysis unavailable");
        renderIfOpen(key);
        if(sourceTranslationEnabled())startOptionalTranslation(key,api,job);
        return result;
      }).catch(error=>{
        if(active()){job.briefError=String(error?.message||error);renderIfOpen(key);}
      }).finally(()=>{
        if(job.briefPromise===promise){job.briefPromise=null;syncThinking(key,job);renderIfOpen(key);}
      });
    job.briefPromise=promise;syncThinking(key,job);renderIfOpen(key);
  }

  function startEvidenceAnalysis(key,api,job,{mode="fast",force=false}={}) {
    if(!isActive(key)||job.briefPromise)return;
    if(!force&&job.brief?.result&&job.brief.language===settings.language&&job.brief.mode===mode&&
      Date.now()-Date.parse(job.brief.collectedAt)<90000){renderIfOpen(key);return;}
    const generation=(job.briefGeneration||0)+1;
    job.briefGeneration=generation;
    const language=settings.language;
    const active=()=>isActive(key)&&job.briefGeneration===generation;
    job.quickError="";job.briefError="";
    const promise=api.brief({mode,language,force,isActive:active,onProgress:data=>{
      if(!active())return;
      if(data.context){job.context=data.context;job.contextAtMs=Date.now();
        scheduleLateMetadataRefresh(key,api,job,data.context);}
      job.briefProgress=data;
      renderIfOpen(key);
    }}).then(result=>{
      if(!active())return result;
      if(result?.ok){job.brief=result;if(result.synthesisError)job.briefError=result.synthesisError;}
      else if(result?.error!=="RESEARCH_CANCELLED")job.briefError=String(result?.error||"Research unavailable");
      renderIfOpen(key);
      if(sourceTranslationEnabled())startOptionalTranslation(key,api,job);
      return result;
    }).catch(e=>{if(active()){job.briefError=String(e?.message||e);renderIfOpen(key);}})
      .finally(()=>{if(job.briefPromise===promise){job.briefPromise=null;syncThinking(key,job);renderIfOpen(key);}});
    job.briefPromise=promise;syncThinking(key,job);renderIfOpen(key);
  }

  function startOptionalTranslation(key,api,job){
    // Only translate the actual source post, never arbitrary X research posts.
    if(!sourceTranslationEnabled()||!isActive(key)||!api?.translate)return;
    const language=settings.language;
    if(job.translationLanguage!==language){
      job.translationGeneration=(job.translationGeneration||0)+1;
      job.translationPromise=null;
      job.translation="";job.translationMain="";job.translationQuoted="";
      job.translationSkipped=false;job.translationError="";
      job.translationLanguage=language;
    }
    if(job.translationPromise||job.translation||job.translationSkipped)return;
    if(!String(job.context?.attachedTweet?.text||"").trim())return;
    const generation=(job.translationGeneration||0)+1;
    job.translationGeneration=generation;
    job.translationError="";
    const promise=api.translate({language}).then(result=>{
      if(job.translationGeneration!==generation||settings.language!==language||!settings.translate)return;
      if(result?.ok){
        job.translationMain=String(result.result?.main_translation_ru||"").trim();
        job.translationQuoted=String(result.result?.quoted_translation_ru||"").trim();
        job.translation=String(result.result?.post_translation_ru||"").trim();
        job.translationSkipped=result.skipped===true||!job.translation;
      }else job.translationError=String(result?.error||"Translation unavailable");
    }).catch(e=>{
      if(job.translationGeneration===generation)job.translationError=String(e?.message||e);
    }).finally(()=>{
      if(job.translationPromise===promise)job.translationPromise=null;
      renderIfOpen(key);
    });
    job.translationPromise=promise;
  }

  function quickAsChatResearch(job) {
    if(job.brief?.result)return {result:{
      narrative_ru:job.brief.result.story?.text||job.brief.result.narrative?.text||"",
      website_ru:job.brief.result.important?.kind!=="unknown"?job.brief.result.important?.text||"":"",
      x_ru:"",source_ru:""},evidence:job.brief.evidence||[],
      sources:{web:(job.brief.evidence||[]).filter(r=>r.kind!=="x_post"),x:null}};
    const projectResult = job?.project?.result ?? {};
    const narrative = String(
      projectResult.narrative_ru ?? job?.quick?.result?.narrative_ru ?? "",
    ).trim();
    const projectText = String(projectResult.project_ru ?? "").trim();
    if (!narrative && !projectText) return null;
    return {
      result: {
        narrative_ru: narrative,
        website_ru: projectText,
        x_ru: "",
        source_ru: "",
      },
      sources: {
        web: Array.isArray(job?.project?.sources?.web)
          ? job.project.sources.web
          : [],
        x: null,
      },
    };
  }

  async function waitForChatBase(key, api, job) {
    startAnalysis(key);
    if(api.autonomous||api.compact||api.brief){
      if(job.briefPromise)await job.briefPromise;return quickAsChatResearch(job);}
    const deadline = Date.now() + 15_000;
    while (!job.quick && !job.quickError && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
    while (job.projectPromise && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
    return quickAsChatResearch(job);
  }

  function chatQuestionsLeft(job){
    if(Number.isInteger(job?.chatRemaining))return Math.max(0,job.chatRemaining);
    const answered=normalizeChatMessages(job?.chatMessages).filter(m=>m.role==="assistant").length;
    return Math.max(0,2-answered);
  }

  function restoreUnansweredChat(key,job,previousHistory,message) {
    job.chatMessages=previousHistory;
    saveChatMessages(job);
    // Do not erase text typed while the old request was waiting.
    if(popup?.dataset.pair===key){
      const input=popup.querySelector('[data-role="chat-input"]');
      if(input&&!input.value.trim())input.value=message;
    }
  }

  function sendChatMessage(key, rawMessage) {
    const api = client();
    if (!api || !key) return;
    const job = jobFor(key);
    const message = String(rawMessage ?? "").trim();
    if (!message || job.chatPromise || chatQuestionsLeft(job)<=0) return;
    const questionId="q_"+String(globalThis.crypto?.randomUUID?.()||
      (Date.now().toString(36)+"-"+Math.random().toString(36).slice(2))).replace(/-/g,"");

    const previousHistory = normalizeChatMessages(job.chatMessages);
    job.chatMessages.push({ role: "user", content: message });
    job.chatMessages = normalizeChatMessages(job.chatMessages);
    job.chatError = "";
    saveChatMessages(job);
    renderIfOpen(key);

    job.chatPromise = (async () => {
      const baseResearch = await waitForChatBase(key, api, job);
      if (!isActive(key)){
        restoreUnansweredChat(key,job,previousHistory,message);
        return null;
      }
      const result = await api.chat({
        language: settings.language,
        message,
        questionId,
        history: previousHistory,
        translation: job.translation,
        research: baseResearch,
      });
      const answer=result?.ok?String(result.result?.answer_ru??"").trim():"";
      // Do not trust a zero remaining from a failed identity/model request:
      // it did not consume any question and must not permanently disable input.
      if(Number.isInteger(result?.remainingQuestions)&&
          (Boolean(answer)||result?.error==="CHAT_QUESTION_LIMIT_REACHED"))
        job.chatRemaining=Math.max(0,result.remainingQuestions);
      if(answer){
        job.freshAnswer=answer;
        job.freshReveal=null;
        job.chatMessages.push({role:"assistant",content:answer});
        job.chatMessages=normalizeChatMessages(job.chatMessages);
        saveChatMessages(job);
      }else{
        restoreUnansweredChat(key,job,previousHistory,message);
        const rawError=String(result?.error||"").trim();
        job.chatError=rawError==="CHAT_QUESTION_LIMIT_REACHED"
          ?"Лимит: максимум 2 вопроса к агенту на одну монету."
          :rawError==="CHAT_COIN_ID_REQUIRED"
            ?"Не удалось определить сеть монеты. Обнови страницу и попробуй снова."
          :rawError
            ?`Ошибка ответа агента: ${rawError.slice(0,220)}`
            :"Не удалось получить ответ от AI-сервера. Вопрос не потрачен.";
      }
      renderIfOpen(key);
      return result;
    })().catch((error) => {
      restoreUnansweredChat(key,job,previousHistory,message);
      job.chatError = `Ошибка чата: ${String(error?.message||error).slice(0,220)}. Вопрос не потрачен.`;
      renderIfOpen(key);
    }).finally(() => {
      job.chatPromise = null;
      renderIfOpen(key);
    });
  }

  function createTrigger() {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "ipv2-narrative-trigger";
    button.setAttribute("aria-label", copy("Open LORE","Открыть LORE"));
    button.setAttribute("data-ipv2-narrative-trigger", "1");
    button.innerHTML = `${LORE_MARK.replace('class="lore-mark"', 'class="lore-mark ipv2-narrative-trigger-icon"')}<span class="lore-word">LORE</span>`;
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (Date.now() < suppressTriggerClickUntil) return;
      const key = pairKey();
      if (!key) return;
      if (popup) {
        closePopup();
        return;
      }
      openPopup(key);
      startAnalysis(key);
    });
    button.addEventListener("pointerdown", (event) => startFloatingDrag(event, "trigger"));
    return button;
  }

  function ensureTrigger() {
    ensureQueued = false;
    if (!enabled) {
      // switched off from the toolbar popup: no launcher, no panel, no AI calls
      if (trigger?.isConnected) trigger.remove();
      trigger = null;
      closePopup({ preserveState: true });
      return;
    }
    const key = pairKey();
    if (!key) {
      if (currentPair) {
        currentPair = "";
        if (trigger?.isConnected) trigger.remove();
        trigger = null;
        closePopup({ preserveState: true });
      }
      return;
    }

    const changed = currentPair !== key;
    if (changed) {
      const previous=jobs.get(currentPair);
      if(previous){previous.briefGeneration=(previous.briefGeneration||0)+1;previous.briefPromise=null;}
      client()?.cancelBrief?.();
      currentPair = key;
      // A collapsed launcher must not request context or call the AI.
    }

    if (!trigger?.isConnected) {
      trigger = createTrigger();
      document.body.appendChild(trigger);
    }
    positionTrigger();

    if (changed && popup) {
      // Keep the same window open and at the same position, but swap coin-specific content.
      popup.dataset.pair = key;
      const chatInput = popup.querySelector('[data-role="chat-input"]');
      const chatSend = popup.querySelector('[data-role="chat-send"]');
      if (chatInput) chatInput.value = "";
      if (chatSend) chatSend.disabled = true;
      renderPopup();
      startAnalysis(key);
    } else if (!popup && floatingState.expanded) {
      openPopup(key);
      startAnalysis(key);
    }
  }

  function queueEnsure() {
    if (ensureQueued) return;
    ensureQueued = true;
    // requestAnimationFrame can be completely suspended in inactive Chrome tabs.
    // A short timer keeps the AI launcher alive when a terminal opens in the background.
    setTimeout(ensureTrigger, 0);
  }

  function section(label, role) {
    const node = document.createElement("section");
    node.className = "ipv2-narrative-section";
    node.dataset.role = `section-${role}`;
    node.innerHTML = `
      <div class="ipv2-narrative-label">${label}</div>
      <div class="ipv2-narrative-copy" data-role="${role}"></div>`;
    return node;
  }

  function loadingText(text) {
    const wrap = document.createElement("span");
    wrap.className = "ipv2-narrative-loading";
    wrap.innerHTML = `<span>${text}</span><span class="ipv2-narrative-dots"><i></i><i></i><i></i></span>`;
    return wrap;
  }

  function setLoading(el, text) {
    if (!el) return;
    if (el.dataset.loading === text) return;
    el.dataset.loading = text;
    delete el.dataset.value;
    el.replaceChildren(loadingText(text));
  }

  function setAnimatedText(el, value) {
    const text = String(value ?? "").trim();
    if (!el || !text) return;
    if (el.dataset.value === text) return;
    el.dataset.value = text;
    delete el.dataset.loading;
    el.textContent = "";

    // A long translated post is better displayed instantly than animated via
    // thousands of individual word spans (which also slows down the terminal).
    if (text.length > 1600) {
      el.textContent = text;
      return;
    }

    const fragment = document.createDocumentFragment();
    const parts = text.split(/(\s+)/);
    let word = 0;
    for (const part of parts) {
      if (!part) continue;
      if (/^\s+$/.test(part)) {
        fragment.appendChild(document.createTextNode(part));
        continue;
      }
      const span = document.createElement("span");
      span.className = "ipv2-narrative-word";
      span.textContent = part;
      span.style.setProperty("--word-delay", `${Math.min(word * 10, 420)}ms`);
      fragment.appendChild(span);
      word += 1;
    }
    el.appendChild(fragment);
  }

  // AGY can return small Markdown fragments in its narrative, such as
  // "**Что он делает:**". Render only paired inline **bold** markers.
  // Never feed model output to innerHTML: all content stays text nodes.
  function appendNarrativeFormatting(target, value, appendPart) {
    const raw=String(value??"");
    // Markdown bold must start and end with non-whitespace, so text like
    // "2 ** 3" cannot swallow the following emphasized heading.
    const bold=/\*\*(\S(?:[^\n]*?\S)?)\*\*/g;
    let cursor=0,match;
    const append=(content,emphasized)=>{
      if(!content)return;
      const holder=emphasized?document.createElement("strong"):target;
      if(emphasized)holder.className="lore-narrative-bold";
      appendPart(holder,content);
      if(emphasized)target.appendChild(holder);
    };
    while((match=bold.exec(raw))){
      append(raw.slice(cursor,match.index),false);
      append(match[1],true);
      cursor=bold.lastIndex;
    }
    append(raw.slice(cursor),false);
  }

  function setFormattedNarrative(target,value) {
    target.replaceChildren();
    appendNarrativeFormatting(target,value,(holder,content)=>{
      holder.appendChild(document.createTextNode(content));
    });
  }

  // The full text is in the DOM at once (selection, copy and screen readers get all of it); the words light up in order,
  // each one arriving in LORE violet and settling to the text colour, like the agent writing it.
  // A re-render picks up where the reveal was, because the start time is kept per text.
  const REVEAL_WORD_MS = 24;
  function revealText(el, text, store) {
    const value = String(text ?? "");
    el.textContent = "";
    const now = (globalThis.performance?.now?.() ?? Date.now());
    if (!store.revealT0 || store.revealText !== value) { store.revealText = value; store.revealT0 = now; }
    const elapsed = now - store.revealT0, fragment = document.createDocumentFragment();
    let word = 0;
    appendNarrativeFormatting(fragment,value,(holder,content)=>{
      for(const part of content.split(/(\s+)/)){
        if(!part)continue;
        if(/^\s+$/.test(part)){
          holder.appendChild(document.createTextNode(part));
          continue;
        }
        const span=document.createElement("span");
        span.className="lore-w";
        span.textContent=part;
        span.style.animationDelay=`${Math.round(word * REVEAL_WORD_MS - elapsed)}ms`;
        holder.appendChild(span);
        word+=1;
      }
    });
    if (elapsed < word * REVEAL_WORD_MS) {
      // a click shows the rest at once
      el.addEventListener("click", () => { store.revealT0 = -1e9; el.querySelectorAll(".lore-w").forEach(w => { w.style.animationDelay = "-9999ms"; }); }, { once: true });
    }
    el.appendChild(fragment);
  }

  // While the agent reads the coin: the shape of the text to come.
  function readingBlock() {
    const wrap = document.createElement("div");
    wrap.className = "lore-reading";
    wrap.setAttribute("role", "status");
    wrap.setAttribute("aria-label", copy("Reading the coin", "Разбираю монету"));
    wrap.innerHTML = '<div class="lore-skeleton" aria-hidden="true"><i></i><i></i><i></i></div>';
    return wrap;
  }

  function renderTranslation(el, job) {
    if (!el || !job) return;
    const quoted = String(job.translationQuoted || "").trim();
    const main = String(job.translationMain || (quoted ? "" : job.translation) || "").trim();
    const signature = JSON.stringify([main, quoted]);
    if (el.dataset.translationSignature === signature) return;

    el.dataset.translationSignature = signature;
    delete el.dataset.loading;
    delete el.dataset.value;
    el.replaceChildren();

    if (main) {
      const mainNode = document.createElement("div");
      mainNode.className = "ipv2-narrative-translation-main";
      el.appendChild(mainNode);
      setAnimatedText(mainNode, main);
    }

    if (quoted) {
      const quote = document.createElement("div");
      quote.className = "ipv2-narrative-translation-quoted";

      const label = document.createElement("div");
      label.className = "ipv2-narrative-translation-quoted-label";
      label.textContent = copy("Quoted post", "Вложенный пост");

      const body = document.createElement("div");
      body.className = "ipv2-narrative-translation-quoted-copy";

      quote.append(label, body);
      el.appendChild(quote);
      setAnimatedText(body, quoted);
    }
  }

  function showSection(role, visible) {
    const node = popup?.querySelector(`[data-role="section-${role}"]`);
    if (!node) return;
    node.hidden = !visible;
    if (visible) requestAnimationFrame(() => node.classList.add("is-visible"));
    else node.classList.remove("is-visible");
  }

  function renderChat(job) {
    if (!popup || !job) return;
    const messages = popup.querySelector('[data-role="chat-messages"]');
    const input = popup.querySelector('[data-role="chat-input"]');
    const send = popup.querySelector('[data-role="chat-send"]');
    if (!messages || !input || !send) return;

    const wasAtBottom = messages.scrollHeight - messages.scrollTop - messages.clientHeight < 24;
    messages.replaceChildren();

    for (const row of normalizeChatMessages(job.chatMessages)) {
      const item = document.createElement("div");
      item.className = `ipv2-narrative-chat-message is-${row.role}`;
      if (row.role === "assistant" && job.freshAnswer && row.content === job.freshAnswer) {
        job.freshReveal = job.freshReveal || {};
        revealText(item, row.content, job.freshReveal);
      } else if(row.role==="assistant")setFormattedNarrative(item,row.content);
      else item.textContent=row.content;
      messages.appendChild(item);
    }

    if (job.chatPromise) {
      const typing = document.createElement("div");
      typing.className = "ipv2-narrative-chat-message is-assistant is-typing";
      typing.innerHTML = '<span></span><span></span><span></span>';
      messages.appendChild(typing);
    } else if (job.chatError) {
      const error = document.createElement("div");
      error.className = "ipv2-narrative-chat-message is-assistant is-error";
      error.textContent = job.chatError;
      messages.appendChild(error);
    }

    messages.hidden = messages.childElementCount === 0;
    const remaining=chatQuestionsLeft(job);
    const quota=popup.querySelector('[data-role="chat-budget"]');
    if(quota)quota.textContent=remaining>0
      ?copy(`${remaining} of 2 questions left`, `Осталось вопросов: ${remaining} из 2`)
      :copy("Question limit reached (2 per token)","Лимит вопросов исчерпан (2 на монету)");
    input.disabled = Boolean(job.chatPromise)||remaining===0;
    if(remaining===0)input.placeholder=copy("Question limit reached","Лимит вопросов исчерпан");
    send.disabled = Boolean(job.chatPromise)||remaining===0||!String(input.value ?? "").trim();

    if (wasAtBottom || job.chatPromise) {
      requestAnimationFrame(() => {
        messages.scrollTop = messages.scrollHeight;
      });
    }
  }

  function extensionContextInvalidated(job) {
    // Reloading an unpacked extension invalidates scripts in already-open tabs.
    // No further chrome.runtime calls from that stale script can reconnect it.
    return [job?.briefError,job?.translationError,job?.quickError,
      job?.projectError,job?.researchError,job?.chatError]
      .some(value => /extension context invalidated|context invalidated/i.test(String(value||"")));
  }

  function renderExtensionReloadNotice(job) {
    if(!extensionContextInvalidated(job))return false;
    const body=popup.querySelector(".ipv2-narrative-body");
    body.replaceChildren();
    const notice=document.createElement("div");
    notice.className="pulse-brief-story";
    notice.dataset.role="extension-reload-notice";
    notice.textContent=copy(
      "LORE was updated while this tab was open. Refresh the terminal tab to reconnect.",
      "LORE обновился, пока вкладка была открыта. Обнови вкладку терминала, чтобы восстановить соединение."
    );
    body.appendChild(notice);
    const retry=popup.querySelector('[data-role="retry"]');
    retry.hidden=false;
    retry.textContent=copy("Reload tab","Обновить вкладку");
    popup.querySelector(".ipv2-narrative-chat").hidden=true;
    positionPopup();
    return true;
  }

  function renderPopup() {
    if (!popup) return;
    const key = popup.dataset.pair;
    const job = jobs.get(key);
    if (!job) return;

    const title = popup.querySelector('[data-role="title"]');
    if (title) title.textContent = tokenLabel(job);
    if(renderExtensionReloadNotice(job))return;
    if(client()?.autonomous||client()?.compact){renderCompact(job);return;}
    if(client()?.brief){renderEvidenceBrief(job);return;}

    const translationEl = popup.querySelector('[data-role="translation"]');
    const narrativeEl = popup.querySelector('[data-role="narrative"]');
    const projectEl = popup.querySelector('[data-role="project"]');
    const retry = popup.querySelector('[data-role="retry"]');

    const contextReady = Boolean(job.context);
    const hasSourcePost = Boolean(String(job.context?.attachedTweet?.text ?? "").trim());

    if (!contextReady) {
      showSection("translation", false);
      showSection("narrative", true);
      showSection("project", false);
      setLoading(narrativeEl, "Собираю контекст");
      retry.hidden = true;
      renderChat(job);
      positionPopup();
      return;
    }

    if (sourceTranslationEnabled() && hasSourcePost && !job.translationSkipped && !job.translationError) {
      showSection("translation", true);
      if (job.translation) renderTranslation(translationEl, job);
      else setLoading(translationEl, "Перевожу");
    } else {
      showSection("translation", false);
    }

    const waitingForTranslation = sourceTranslationEnabled() && hasSourcePost &&
      !job.translation && !job.translationSkipped && !job.translationError;

    const projectNarrative = String(job.project?.result?.narrative_ru ?? "").trim();
    const quickNarrative = String(job.quick?.result?.narrative_ru ?? "").trim();
    const narrative = projectNarrative || quickNarrative;
    if (narrative && !waitingForTranslation) {
      showSection("narrative", true);
      setAnimatedText(narrativeEl, narrative);
    } else if (!waitingForTranslation && (job.quickPromise || !job.quickError)) {
      showSection("narrative", true);
      setLoading(narrativeEl, "Разбираю нарратив");
    } else if (job.quickError && !job.quick && !job.quickPromise) {
      showSection("narrative", true);
      narrativeEl.textContent = /context invalidated/i.test(job.quickError)
        ? "Расширение обновилось, а страница ещё держит старую версию. Обнови вкладку Axiom (Cmd+R)."
        : `Не удалось получить нарратив: ${job.quickError}`;
    } else {
      showSection("narrative", false);
    }

    const projectText = String(job.project?.result?.project_ru ?? "").trim();
    if (projectText) {
      showSection("project", true);
      setAnimatedText(projectEl, projectText);
    } else if (job.projectPromise) {
      showSection("project", true);
      setLoading(projectEl, "Изучаю проект");
    } else {
      showSection("project", false);
    }

    const failed = !job.quick && !job.quickPromise && Boolean(job.quickError);
    retry.hidden = !failed;
    if (failed) retry.textContent = "Повторить";

    renderChat(job);
    positionPopup();
  }

  function renderCompact(job){
    if(!popup)return;
    const body=popup.querySelector(".ipv2-narrative-body");
    popup.classList.add("is-evidence-brief","is-compact");
    const controls=popup.querySelector('[data-role="research-controls"]');
    if(controls){
      controls.querySelector('[data-role="language"]').value=settings.languageMode;
      controls.querySelector('[data-role="translate-toggle"]').checked=settings.translate;
      controls.querySelector('[data-role="translate-label"]').textContent=
        copy("Translate source posts","Переводить исходные посты");
    }
    body.replaceChildren();
    // Source translation always precedes narrative, as in the original UX.
    // A nested/quoted translation is rendered as a distinct labeled block.
    if(sourceTranslationEnabled() && !job.translationSkipped && String(job.context?.attachedTweet?.text||"").trim()){
      const node=section(copy("Translation","Перевод"),"translation");
      node.classList.add("is-visible");
      body.appendChild(node);
      const target=node.querySelector('[data-role="translation"]');
      if(job.translation)renderTranslation(target,job);
      else if(job.translationPromise)setLoading(target,copy("Translating source posts","Перевожу посты"));
      else if(job.translationError)target.textContent=job.translationError;
    }
    const result=job.brief?.result;
    const story=result?.story?.text||result?.narrative?.text||"";
    if(story){
      const textNode=document.createElement("div");
      textNode.className="pulse-brief-story";
      textNode.dataset.role="trader-story";
      revealText(textNode,story,job);
      body.appendChild(textNode);
    }else if(job.briefError){
      const error=document.createElement("div");
      error.className="pulse-brief-story";
      const reason=String(job.briefError||"");
      const category=/MODEL_QUEUE_TIMEOUT|MODEL_QUEUE_FULL|REMOTE_QUEUE_FULL/i.test(reason)?"busy":
        /timeout|timed.?out|deadline/i.test(reason)?"timeout":
        /REMOTE_MODEL_OFFLINE|REMOTE_WORKER_NOT_READY|REMOTE_MODEL_ERROR/i.test(reason)?"worker":
        /LORE_SESSION_QUOTA_EXCEEDED|LORE_RATE_LIMITED|HTTP_429|rate.?limit/i.test(reason)?"limit":
        /TOKEN_HEADER_NOT_READY|TOKEN_IDENTITY_MISSING|NARRATIVE_BRIDGE_TIMEOUT|NARRATIVE_CONTEXT|CONTEXT_UNAVAILABLE/i.test(reason)?"context":"other";
      error.dataset.errorCategory=category;
      error.textContent=category==="busy"?
        copy("The AI is busy with other coins. Retry shortly.","Агент занят другими монетами. Повтори запрос чуть позже."):
        category==="timeout"?
        copy("The AI response took too long. Retry the request.","Ответ ИИ занял слишком много времени. Повтори запрос."):
        category==="worker"?
        copy("The AI service is temporarily unavailable. Retry shortly.","ИИ-сервис временно недоступен. Попробуй ещё раз."):
        category==="limit"?
        copy("Too many requests right now. Try again later.","Слишком много запросов. Попробуй позже."):
        category==="context"?
        copy("Could not read the token page. Refresh the terminal tab.","Не удалось прочитать данные монеты. Обнови вкладку терминала."):
        copy("Could not analyze this token. Retry the request.","Не удалось разобрать монету. Повтори запрос.");
      // Display a short non-sensitive error code for debugging without
      // exposing model output, user input, server paths or credentials.
      const code=/^[A-Z][A-Z0-9_]{3,70}/.exec(reason)?.[0];
      if(code)error.dataset.errorCode=code;
      body.appendChild(error);
    }else{
      const loading=readingBlock();
      loading.classList.add("pulse-compact-loading");
      body.appendChild(loading);
    }
    const retry=popup.querySelector('[data-role="retry"]');
    retry.hidden=!job.briefError;
    retry.textContent=copy("Retry","Повторить");
    const chat=popup.querySelector(".ipv2-narrative-chat");
    chat.hidden=false;
    popup.querySelector('[data-role="chat-input"]').placeholder=
      copy("Ask about the news, people or project…","Спроси про новость, людей или проект…");
    renderChat(job);positionPopup();
  }

  function renderEvidenceBrief(job){
    if(!popup)return;
    const body=popup.querySelector(".ipv2-narrative-body");
    body.replaceChildren();
    popup.classList.add("is-evidence-brief");
    const toolbar=popup.querySelector('[data-role="research-controls"]');
    toolbar.hidden=false;
    toolbar.querySelector('[data-role="language"]').value=settings.languageMode;
    toolbar.querySelector('[data-role="translate-toggle"]').checked=settings.translate;
    toolbar.querySelector('[data-role="translate-label"]').textContent=copy("Translate source posts","Переводить исходные посты");
    toolbar.querySelector('[data-role="deep"]').textContent=job.briefPromise&&job.brief?.mode==="deep"?
      copy("Researching…","Исследую…"):copy("Deep Research","Глубокое исследование");
    toolbar.querySelector('[data-role="deep"]').disabled=Boolean(job.briefPromise);
    const add=(label,content)=>{
      const node=section(label,"brief-"+body.childElementCount);
      node.classList.add("is-visible");
      node.querySelector(".ipv2-narrative-copy").textContent=content;
      body.appendChild(node);return node;
    };
    const brief=job.brief;
    if(brief?.result){
      // A trader needs one grounded answer, not five generic essay sections.
      const story=brief.result.story;
      const legacy=["narrative","why_now","connection","social","important"]
        .map(k=>brief.result[k]).filter(c=>c?.text&&!/^(?:not established|no readable source|по доступным источникам не установлено)/i.test(c.text));
      const bodyText=(story?.kind!=="unknown"&&story?.text) ||
        legacy.slice(0,3).map(c=>c.text).join(" ") ||
        story?.text || copy("The original narrative is not established by the available sources.",
                           "Нарратив по доступным источникам не установлен.");
      const textNode=document.createElement("div");
      textNode.className="pulse-brief-story";
      textNode.dataset.role="trader-story";
      setFormattedNarrative(textNode,bodyText);
      body.appendChild(textNode);
      const sources=story?.sourceIds?.length?story.sourceIds:
        [...new Set(legacy.flatMap(c=>c.sourceIds||[]))];
      const cited=new Set(sources);
      const refs=document.createElement("div");refs.className="pulse-brief-source-row";
      for(const id of sources.slice(0,4)){
        const i=brief.evidence.findIndex(r=>r.id===id),source=brief.evidence[i];
        if(!source||!/^https:\/\//.test(source.url))continue;
        const a=document.createElement("a");
        a.href=source.url;a.target="_blank";a.rel="noopener noreferrer";
        a.textContent=source.kind==="x_post"?"X":source.kind==="github_repository"?"GitHub":
          source.kind==="x_profile"?"X profile":(source.title||source.publisher||"Source").slice(0,28);
        a.title=source.url;refs.appendChild(a);
      }
      if(refs.childElementCount)body.appendChild(refs);
      const v=brief.result.verification;
      const social=brief.social;
      const details=document.createElement("details");details.className="pulse-sources";
      const summary=document.createElement("summary");summary.textContent=copy(`Sources (${brief.evidence.length})`,`Источники (${brief.evidence.length})`);
      details.appendChild(summary);
      if(v?.status!=="Not applicable"){
        const verified=document.createElement("p");verified.textContent=`${copy("Verification","Проверка")}: ${v.status}. ${v.reason}`;details.appendChild(verified);
      }
      if(social){const sample=document.createElement("p");sample.textContent=
        copy(`Observed sample: trend ${social.trend.status} (${social.trend.distinctAuthors} authors), token ${social.token.status} (${social.token.distinctAuthors} authors). Distinct accounts do not establish independent ownership.`,
          `Выборка: тема ${social.trend.status} (авторов: ${social.trend.distinctAuthors}), токен ${social.token.status} (авторов: ${social.token.distinctAuthors}). Разные аккаунты не доказывают независимость владельцев.`);details.appendChild(sample);}
      if(typeof URL.createObjectURL==="function"){
        if(job.exportBrief!==brief){if(job.exportUrl)URL.revokeObjectURL(job.exportUrl);
          job.exportBrief=brief;job.exportUrl=URL.createObjectURL(new Blob([JSON.stringify(brief,null,2)],{type:"application/json"}));}
        const download=document.createElement("a");download.href=job.exportUrl;
        download.download=`pulse-${String(job.context?.token?.ticker||"research").replace(/[^a-zA-Z0-9_-]/g,"")}-${brief.mode}.json`;
        download.textContent=copy("Export research","Скачать исследование");details.appendChild(download);
      }
      const other=document.createElement("details"),otherSummary=document.createElement("summary");
      otherSummary.textContent=copy("Other collected sources","Другие собранные источники");other.appendChild(otherSummary);
      for(const [i,s]of brief.evidence.entries()){
        const row=document.createElement("div"),a=document.createElement("a");
        a.textContent=`${i+1}. ${s.title||s.author||s.publisher} · ${s.kind}`;a.href=s.url;a.target="_blank";a.rel="noopener noreferrer";
        row.appendChild(a);
        const info=document.createElement("small");info.textContent=`${s.scope} · ${s.createdAt||copy("Date unknown","Дата неизвестна")} · ${copy("Read","Прочитано")}: ${s.retrievedAt||"?"} · ${s.text.slice(0,220)}`;
        row.appendChild(info);(cited.has(s.id)?details:other).appendChild(row);
      }
      details.appendChild(other);
      const limited=document.createElement("p");limited.textContent=(brief.limitations||[]).join(" ");details.appendChild(limited);
      body.appendChild(details);
      for(const contradiction of brief.result.contradictions||[])add(copy("Conflicting evidence","Противоречия"),contradiction.text);
      const timestamp=document.createElement("small");timestamp.className="pulse-research-time";
      timestamp.textContent=`${copy("Collected","Собрано")}: ${new Date(brief.collectedAt).toLocaleTimeString()}${brief.cached?copy(" · cached"," · кеш"):""}`;
      body.appendChild(timestamp);
    }else{
      const preview=job.briefProgress?.preview;
      if(preview?.text&&preview.kind!=="unknown"){
        const paragraph=document.createElement("div");
        paragraph.className="pulse-brief-story";
        paragraph.dataset.role="trader-preview";
        setFormattedNarrative(paragraph,preview.text);
        body.appendChild(paragraph);
      }else{
        const source=job.briefProgress?.evidence?.find(r=>r.scope==="project"&&r.pinned) ||
          job.briefProgress?.evidence?.find(r=>r.kind==="x_profile") ||
          (job.context?.token?.attachedTweetUrl?job.context?.attachedTweet:null);
        if(source?.text)add(copy("Source says · not yet verified","Источник сообщает · ещё не проверено"),source.text.slice(0,300));
      }
      const status=document.createElement("small");
      status.className="pulse-research-time";
      status.textContent=job.briefError||
        copy("Checking independent sources and X discussion…","Проверяю независимые источники и обсуждение в X…");
      body.appendChild(status);
    }
    if(job.briefPromise&&brief?.result)add(copy("Research","Исследование"),copy("Checking more sources…","Проверяю дополнительные источники…"));
    if(job.briefError&&brief?.result)add(copy("Research error","Ошибка исследования"),job.briefError);
    if(sourceTranslationEnabled()){
      if(job.translation){const node=add(copy("Source translation","Перевод исходного поста"),"");renderTranslation(node.querySelector(".ipv2-narrative-copy"),job);}
      else if(job.translationError)add(copy("Translation","Перевод"),job.translationError);
    }
    const retry=popup.querySelector('[data-role="retry"]');retry.hidden=!job.briefError;
    retry.textContent=copy("Retry","Повторить");
    const chat=popup.querySelector(".ipv2-narrative-chat");chat.hidden=!job.chatExpanded;
    popup.querySelector('[data-role="chat-input"]').placeholder=copy("Ask about this token…","Спроси об этой монете…");
    renderChat(job);positionPopup();
  }

  function applySettings(next,{share=false}={}){
    // An explicit UI choice wins immediately, even if the shared-settings
    // snapshot from another extension context has not finished loading.
    if(share)sharedSettingsResolved=true;
    const requested=next.languageMode||next.language||settings.languageMode;
    const mode=requested==="auto"||SUPPORTED_LANGUAGES.has(requested)?requested:"auto";
    const language=mode==="auto"?browserLang():mode;
    const changed=language!==settings.language||mode!==settings.languageMode;
    settings={languageMode:mode,language,translate:typeof next.translate==="boolean"?next.translate:settings.translate};
    try{window.localStorage.setItem(SETTINGS_KEY,JSON.stringify({
      language:mode,translate:settings.translate
    }));}catch{}
    if(share)try{globalThis.chrome?.storage?.local?.set({[SHARED_SETTINGS_KEY]:{
      language:settings.languageMode,translate:settings.translate,enabled}});}catch{}
    if(!popup)return;
    const k=popup.dataset.pair,job=jobFor(k);
    if(changed){
      job.translationGeneration=(job.translationGeneration||0)+1;
      job.translationPromise=null;job.translationLanguage=null;
      job.translation="";job.translationMain="";job.translationQuoted="";
      job.translationError="";job.translationSkipped=false;
      job.briefGeneration=(job.briefGeneration||0)+1;job.briefPromise=null;job.brief=null;
      client()?.cancelBrief?.();
      if(client()?.autonomous||client()?.compact)startCompactAnalysis(k,client(),job);
      else startEvidenceAnalysis(k,client(),job);}
    if(sourceTranslationEnabled())startOptionalTranslation(k,client(),job);
    renderPopup();
  }
  // the toolbar popup writes the same settings; follow them here
  try{
    const area=globalThis.chrome?.storage?.local;
    area?.get?.(SHARED_SETTINGS_KEY,(stored)=>{
      if(sharedSettingsResolved)return; // newer explicit UI change already won
      sharedSettingsResolved=true;
      const v=stored?.[SHARED_SETTINGS_KEY];
      if(v)enabled=v.enabled!==false;
      applySettings(v||{language:settings.languageMode,translate:settings.translate});
      queueEnsure();
    });
    globalThis.chrome?.storage?.onChanged?.addListener?.((changes,name)=>{
      if(name!=="local"||!changes[SHARED_SETTINGS_KEY])return;
      const v=changes[SHARED_SETTINGS_KEY].newValue||{};
      sharedSettingsResolved=true;
      enabled=v.enabled!==false;applySettings(v);queueEnsure();
    });
  }catch{sharedSettingsResolved=true;}

  function renderIfOpen(key) {
    if (popup?.dataset.pair === key) renderPopup();
  }

  function positionPopup() {
    if (!popup) return;
    normalizeFloatingState();
    const pad = 12;
    const width = panelWidth();
    const minHeight = Math.min(180, Math.max(120, window.innerHeight - pad * 2));
    const top = clamp(floatingState.y, pad, window.innerHeight - minHeight - pad);
    const maxHeight = Math.max(minHeight, Math.min(540, window.innerHeight - top - pad));
    popup.style.width = `${Math.round(width)}px`;
    popup.style.left = `${Math.round(floatingState.x)}px`;
    popup.style.top = `${Math.round(top)}px`;
    popup.style.height = "auto";
    popup.style.minHeight = `${Math.round(minHeight)}px`;
    popup.style.maxHeight = `${Math.round(maxHeight)}px`;
    positionTrigger();
  }

  function openPopup(key) {
    if (popup) return;
    floatingState.expanded = true;
    persistFloatingState();
    // If the user reopens immediately, remove the closing ghost first.
    // Otherwise duplicate DOM IDs can leave a stale popup over the new one.
    document.querySelectorAll(`#${POPUP_ID}.is-closing`).forEach((old) => old.remove());

    const node = document.createElement("div");
    node.id = POPUP_ID;
    node.className = "ipv2-narrative-popup";
    node.dataset.pair = key;
    node.innerHTML = `
      <div class="ipv2-narrative-head">
        <div class="lore-head-id">${LORE_MARK}<div class="ipv2-narrative-title" data-role="title">Narrative</div></div>
        <div class="pulse-head-actions">
          <button type="button" class="pulse-settings-toggle" data-role="settings-button"
            aria-label="Настройки" aria-expanded="false" title="Настройки">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none"
              stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"
              aria-hidden="true"><circle cx="12" cy="12" r="3"/><path
              d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06-1.9 1.9-.06-.06A1.65 1.65 0 0 0 16 18.4a1.65 1.65 0 0 0-1 1.5V20h-6v-.1A1.65 1.65 0 0 0 8 18.4a1.65 1.65 0 0 0-1.82.33l-.06.06-1.9-1.9.06-.06A1.65 1.65 0 0 0 4.6 15a1.65 1.65 0 0 0-1.5-1H3v-4h.1A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06 1.9-1.9.06.06A1.65 1.65 0 0 0 8 5.6 1.65 1.65 0 0 0 9 4.1V4h6v.1a1.65 1.65 0 0 0 1 1.5 1.65 1.65 0 0 0 1.82-.33l.06-.06 1.9 1.9-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.5 1h.1v4h-.1a1.65 1.65 0 0 0-1.5 1z"/></svg>
          </button>
          <button type="button" class="ipv2-narrative-close" aria-label="Свернуть"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M6 12h12"/></svg></button>
        </div>
      </div>
      <div class="pulse-research-controls pulse-settings-panel" data-role="research-controls" hidden>
        <label><span>Язык</span><select data-role="language" aria-label="Output language">
          <option value="auto">Auto · browser language</option>
          <option value="en">English</option><option value="ru">Русский</option>
          <option value="es">Español</option><option value="fr">Français</option>
          <option value="de">Deutsch</option><option value="pt">Português</option>
          <option value="it">Italiano</option><option value="zh">中文</option>
          <option value="ja">日本語</option><option value="ko">한국어</option>
          <option value="vi">Tiếng Việt</option><option value="tr">Türkçe</option>
          <option value="id">Bahasa Indonesia</option><option value="hi">हिन्दी</option>
          <option value="ar">العربية</option><option value="uk">Українська</option>
          <option value="pl">Polski</option>
        </select></label>
        <label><input type="checkbox" data-role="translate-toggle"><span data-role="translate-label">Переводить посты</span></label>
        <!-- Legacy controls remain hidden for backward compatibility with
             previous research sessions, but not part of the compact UI. -->
        <button type="button" data-role="deep" hidden aria-hidden="true">Deep Research</button>
        <button type="button" data-role="chat-toggle" hidden aria-hidden="true">Chat</button>
      </div>
      <div class="ipv2-narrative-body"></div>
      <button type="button" class="ipv2-narrative-retry" data-role="retry" hidden>Повторить</button>
      <div class="ipv2-narrative-chat">
        <div class="ipv2-narrative-chat-messages" data-role="chat-messages" hidden></div>
        <form class="ipv2-narrative-chat-form" data-role="chat-form">
          <input
            class="ipv2-narrative-chat-input"
            data-role="chat-input"
            type="text"
            autocomplete="off"
            spellcheck="false"
            maxlength="1800"
            placeholder="Спроси что-нибудь…"
          />
          <button
            class="ipv2-narrative-chat-send"
            data-role="chat-send"
            type="submit"
            aria-label="Отправить"
            disabled
          >
            <svg viewBox="0 0 18 18" aria-hidden="true">
              <path d="M3.25 9h10.5M9.75 5l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
          </button>
        </form>
        <div class="ipv2-narrative-chat-budget" data-role="chat-budget">2 вопроса на монету</div>
      </div>`;

    const body = node.querySelector(".ipv2-narrative-body");
    body.append(
      section("Перевод", "translation"),
      section("Нарратив", "narrative"),
      section("Проект", "project"),
    );
    node.querySelector('[data-role="deep"]').addEventListener("click",()=>{
      const k=node.dataset.pair;startEvidenceAnalysis(k,client(),jobFor(k),{mode:"deep",force:true});
    });
    node.querySelector('[data-role="chat-toggle"]').addEventListener("click",()=>{
      const job=jobFor(node.dataset.pair);job.chatExpanded=!job.chatExpanded;renderPopup();
    });
    const settingsButton=node.querySelector('[data-role="settings-button"]');
    settingsButton.addEventListener("click",()=>{
      const panel=node.querySelector('[data-role="research-controls"]');
      panel.hidden=!panel.hidden;
      settingsButton.setAttribute("aria-expanded",String(!panel.hidden));
      positionPopup();
    });
    const settingsChanged=()=>{
      applySettings({language:node.querySelector('[data-role="language"]').value,
        translate:node.querySelector('[data-role="translate-toggle"]').checked},{share:true});
    };
    node.querySelector('[data-role="language"]').addEventListener("change",settingsChanged);
    node.querySelector('[data-role="translate-toggle"]').addEventListener("change",settingsChanged);

    node.querySelector(".ipv2-narrative-head").addEventListener("pointerdown", (event) => {
      startFloatingDrag(event, "popup");
    });
    node.querySelector(".ipv2-narrative-close").addEventListener("click", (event) => {
      event.stopPropagation();
      closePopup();
    });
    const chatForm = node.querySelector('[data-role="chat-form"]');
    const chatInput = node.querySelector('[data-role="chat-input"]');
    const chatSend = node.querySelector('[data-role="chat-send"]');

    chatInput.addEventListener("input", () => {
      const activeKey = node.dataset.pair;
      chatSend.disabled = !activeKey || Boolean(jobFor(activeKey).chatPromise) ||
        chatQuestionsLeft(jobFor(activeKey))<=0 || !chatInput.value.trim();
    });

    chatForm.addEventListener("submit", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const activeKey = node.dataset.pair;
      const message = chatInput.value.trim();
      if (!activeKey || !message || jobFor(activeKey).chatPromise ||
          chatQuestionsLeft(jobFor(activeKey))<=0) return;
      chatInput.value = "";
      chatSend.disabled = true;
      sendChatMessage(activeKey, message);
      renderIfOpen(activeKey);
    });

    node.querySelector('[data-role="retry"]').addEventListener("click", () => {
      const activeKey = node.dataset.pair;
      const job = jobFor(activeKey);
      if(extensionContextInvalidated(job)){
        // This is a stale content-script context, not an AI retryable failure.
        // Reload only after an explicit user click to avoid disrupting trades.
        window.location.reload();
        return;
      }
      if(client()?.autonomous||client()?.compact){
        startCompactAnalysis(activeKey,client(),job,{force:true});return;}
      if(client()?.brief){startEvidenceAnalysis(activeKey,client(),job,{force:true});return;}
      job.quick = null;
      job.quickError = "";
      job.quickPromise = null;
      job.project = null;
      job.projectError = "";
      job.projectPromise = null;
      job.projectSkipped = false;
      job.translationError = "";
      if (!job.translation) job.translationSkipped = false;
      startAnalysis(activeKey);
      renderPopup();
    });

    document.body.appendChild(node);
    popup = node;
    positionPopup();
    requestAnimationFrame(() => node.classList.add("is-open"));
    renderPopup();
  }

  function closePopup({ preserveState = false } = {}) {
    if (!preserveState) {
      floatingState.expanded = false;
      persistFloatingState();
    }
    if (!popup) return;
    const node = popup;
    const job = jobs.get(node.dataset.pair);
    if(job){job.briefGeneration=(job.briefGeneration||0)+1;job.briefPromise=null;}
    client()?.cancelBrief?.();
    if (job?.watchdog) clearTimeout(job.watchdog);
    if (trigger) trigger.classList.remove("is-thinking");
    popup = null;
    node.classList.remove("is-open");
    node.classList.add("is-closing");
    positionTrigger();
    setTimeout(() => node.remove(), 150);
  }

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closePopup();
  });

  addEventListener("resize", () => {
    positionPopup();
    positionTrigger();
  });

  const observer = new MutationObserver(queueEnsure);
  observer.observe(document.documentElement, { childList: true, subtree: true });

  const routeTimer = setInterval(() => {
    const key = pairKey();
    if (key !== currentPair || (key && !trigger?.isConnected)) queueEnsure();
  }, 700);
  routeTimer.unref?.();

  queueEnsure();
})();
