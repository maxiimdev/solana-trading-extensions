(() => {
  if (globalThis.__IPV2_NARRATIVE_UI__) return;
  globalThis.__IPV2_NARRATIVE_UI__ = true;
  document.documentElement.dataset.ipv2NarrativeUiLoaded = "1";

  const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
  const COMMUNITY_SELECTOR = 'button[aria-label="Show communities"]';
  const TRIGGER_SELECTOR = '[data-ipv2-narrative-trigger="1"]';
  const POPUP_ID = "ipv2-narrative-popup";
  const CHAT_STORAGE_PREFIX = "ipv2:narrative-chat:";
  const jobs = new Map();

  let currentPair = "";
  let trigger = null;
  let nativeButton = null;
  let popup = null;
  let ensureQueued = false;

  function pairKey() {
    const value = /^\/meme\/([1-9A-HJ-NP-Za-km-z]{32,44})\/?$/i.exec(location.pathname)?.[1] ?? "";
    return BASE58.test(value) ? value : "";
  }

  function client() {
    return globalThis.__IPV2_NARRATIVE_COLLECTOR_CLIENT__ ?? null;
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
      return normalizeChatMessages(JSON.parse(window.sessionStorage.getItem(chatStorageKey(key)) || "[]"));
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
        translation: "",
        translationMain: "",
        translationQuoted: "",
        translationPromise: null,
        translationError: "",
        translationSkipped: false,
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
        chatError: "",
      };
      jobs.set(key, job);
      while (jobs.size > 32) jobs.delete(jobs.keys().next().value);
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

  async function prefetch(key, { force = false } = {}) {
    const api = client();
    if (!api || !key) return null;
    const job = jobFor(key);
    if (job.context && !force) return job.context;

    if (job.contextPromise) {
      const existing = await job.contextPromise;
      if (!force) return existing;
    }

    const promise = api.collect({ force }).then((result) => {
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
    const hasAttached = Boolean(String(job.context?.attachedTweet?.text ?? "").trim());
    if (hasAttached) return false;

    const token = job.context?.token ?? {};
    const hasStatusEvidence = Boolean(
      String(token.attachedTweetUrl ?? "").trim() ||
      pageHasAttachedStatusLink()
    );
    if (!hasStatusEvidence) return false;

    // Axiom can expose the status URL before the actual tweet payload is ready.
    // Treat URL-without-text as stale even when xSource.type is already "post".
    return Date.now() - Number(job.lastSourceRefreshAtMs || 0) >= 1200;
  }

  function setThinking(key, value) {
    if (pairKey() !== key || !trigger?.isConnected) return;
    trigger.classList.toggle("is-thinking", Boolean(value));
  }

  function syncThinking(key, job) {
    setThinking(
      key,
      Boolean(job.translationPromise || job.quickPromise || job.projectPromise),
    );
  }

  function startQuickNarrative(key, api, job) {
    if (job.quick || job.quickPromise) return;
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

  function startAnalysis(key) {
    const api = client();
    if (!api || !key) return;
    const job = jobFor(key);
    setThinking(key, true);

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

    void prefetch(key, { force: refresh }).then((context) => {
      if (!context) throw new Error("CONTEXT_UNAVAILABLE");
      const hasSourcePost = Boolean(String(context?.attachedTweet?.text ?? "").trim());

      startQuickNarrative(key, api, job);

      if (!hasSourcePost) {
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
        startProjectResearch(key, api, job);
        syncThinking(key, job);
      });
      syncThinking(key, job);
    }).catch(() => {
      job.quickError = "Контекст недоступен";
      setThinking(key, false);
      renderIfOpen(key);
    });
  }

  function quickAsChatResearch(job) {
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
    const deadline = Date.now() + 15_000;
    while (!job.quick && !job.quickError && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
    while (job.projectPromise && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
    return quickAsChatResearch(job);
  }

  function sendChatMessage(key, rawMessage) {
    const api = client();
    if (!api || !key) return;
    const job = jobFor(key);
    const message = String(rawMessage ?? "").trim();
    if (!message || job.chatPromise) return;

    const previousHistory = normalizeChatMessages(job.chatMessages);
    job.chatMessages.push({ role: "user", content: message });
    job.chatMessages = normalizeChatMessages(job.chatMessages);
    job.chatError = "";
    saveChatMessages(job);
    renderIfOpen(key);

    job.chatPromise = (async () => {
      const baseResearch = await waitForChatBase(key, api, job);
      const result = await api.chat({
        message,
        history: previousHistory,
        translation: job.translation,
        research: baseResearch,
      });
      if (result?.ok) {
        const answer = String(result.result?.answer_ru ?? "").trim();
        if (answer) {
          job.chatMessages.push({ role: "assistant", content: answer });
          job.chatMessages = normalizeChatMessages(job.chatMessages);
          saveChatMessages(job);
        } else {
          job.chatError = "Не получилось ответить.";
        }
      } else {
        job.chatError = "Не получилось ответить.";
      }
      renderIfOpen(key);
      return result;
    })().catch(() => {
      job.chatError = "Не получилось ответить.";
      renderIfOpen(key);
    }).finally(() => {
      job.chatPromise = null;
      renderIfOpen(key);
    });
  }

  function createTrigger(native) {
    const nativeRect = native.getBoundingClientRect();
    const button = native.cloneNode(false);
    button.style.removeProperty("display");
    delete button.dataset.ipv2NarrativeHidden;
    if (nativeRect.width > 0) {
      button.style.setProperty("width", `${nativeRect.width}px`, "important");
      button.style.setProperty("min-width", `${nativeRect.width}px`, "important");
    }
    if (nativeRect.height > 0) {
      button.style.setProperty("height", `${nativeRect.height}px`, "important");
      button.style.setProperty("min-height", `${nativeRect.height}px`, "important");
    }
    button.removeAttribute("aria-label");
    button.setAttribute("aria-label", "AI narrative");
    button.setAttribute("data-ipv2-narrative-trigger", "1");
    button.classList.add("ipv2-narrative-trigger");
    button.innerHTML = `
      <svg class="ipv2-narrative-trigger-icon" viewBox="0 0 18 18" aria-hidden="true">
        <path d="M9 1.75c.32 3.32 1.93 4.93 5.25 5.25C10.93 7.32 9.32 8.93 9 12.25 8.68 8.93 7.07 7.32 3.75 7 7.07 6.68 8.68 5.07 9 1.75Z" fill="currentColor"/>
        <path d="M14.5 10.5c.16 1.66.84 2.34 2.5 2.5-1.66.16-2.34.84-2.5 2.5-.16-1.66-.84-2.34-2.5-2.5 1.66-.16 2.34-.84 2.5-2.5Z" fill="currentColor" opacity=".62"/>
      </svg>`;
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const key = pairKey();
      if (!key) return;
      if (popup?.dataset.pair === key) {
        closePopup();
        return;
      }
      openPopup(key, button);
      startAnalysis(key);
    });
    button.addEventListener("mouseenter", () => {
      const key = pairKey();
      if (key) startAnalysis(key);
    });
    return button;
  }

  function restoreNative() {
    if (nativeButton?.isConnected && nativeButton.dataset.ipv2NarrativeHidden === "1") {
      nativeButton.style.removeProperty("display");
      delete nativeButton.dataset.ipv2NarrativeHidden;
    }
    nativeButton = null;
    if (trigger?.isConnected) trigger.remove();
    trigger = null;
  }

  function ensureTrigger() {
    ensureQueued = false;
    document.documentElement.dataset.ipv2NarrativeUiEnsure = String(Date.now());
    const key = pairKey();

    if (!key) {
      if (currentPair) {
        currentPair = "";
        restoreNative();
        closePopup();
      }
      return;
    }

    if (currentPair !== key) {
      currentPair = key;
      restoreNative();
      closePopup();
      void prefetch(key);
    }

    if (trigger?.isConnected) return;
    const native = document.querySelector(COMMUNITY_SELECTOR);
    if (!native || native.matches(TRIGGER_SELECTOR)) {
      document.documentElement.dataset.ipv2NarrativeUiState = "native-missing";
      return;
    }

    document.documentElement.dataset.ipv2NarrativeUiState = "injecting";
    nativeButton = native;
    native.dataset.ipv2NarrativeHidden = "1";
    native.style.setProperty("display", "none", "important");

    trigger = createTrigger(native);
    native.insertAdjacentElement("afterend", trigger);
    document.documentElement.dataset.ipv2NarrativeUiState = "ready";
    void prefetch(key);
  }

  function queueEnsure() {
    if (ensureQueued) return;
    ensureQueued = true;
    requestAnimationFrame(ensureTrigger);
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

  function renderTranslation(el, job) {
    if (!el || !job) return;
    const main = String(job.translationMain || job.translation || "").trim();
    const quoted = String(job.translationQuoted || "").trim();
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
      label.textContent = "Вложенный пост";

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
      item.textContent = row.content;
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
    input.disabled = Boolean(job.chatPromise);
    send.disabled = Boolean(job.chatPromise) || !String(input.value ?? "").trim();

    if (wasAtBottom || job.chatPromise) {
      requestAnimationFrame(() => {
        messages.scrollTop = messages.scrollHeight;
      });
    }
  }

  function renderPopup() {
    if (!popup) return;
    const key = popup.dataset.pair;
    const job = jobs.get(key);
    if (!job) return;

    const title = popup.querySelector('[data-role="title"]');
    if (title) title.textContent = tokenLabel(job);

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

    if (hasSourcePost && !job.translationSkipped && !job.translationError) {
      showSection("translation", true);
      if (job.translation) renderTranslation(translationEl, job);
      else setLoading(translationEl, "Перевожу");
    } else {
      showSection("translation", false);
    }

    const waitingForTranslation = hasSourcePost &&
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

  function renderIfOpen(key) {
    if (popup?.dataset.pair === key) renderPopup();
  }

  function positionPopup() {
    if (!popup || !trigger?.isConnected) return;
    const rect = trigger.getBoundingClientRect();
    const pad = 12;
    const width = Math.min(330, Math.max(240, window.innerWidth - pad * 2));
    const left = Math.max(
      pad,
      Math.min(window.innerWidth - width - pad, rect.left - width - 10),
    );
    const minHeight = Math.min(180, Math.max(120, window.innerHeight - pad * 2));
    const preferredTop = rect.top - 28;
    const top = Math.max(
      pad,
      Math.min(window.innerHeight - minHeight - pad, preferredTop),
    );
    const maxHeight = Math.max(
      minHeight,
      Math.min(540, window.innerHeight - top - pad),
    );

    popup.style.width = `${Math.round(width)}px`;
    popup.style.left = `${Math.round(left)}px`;
    popup.style.top = `${Math.round(top)}px`;
    popup.style.height = "auto";
    popup.style.minHeight = `${Math.round(minHeight)}px`;
    popup.style.maxHeight = `${Math.round(maxHeight)}px`;
  }

  function openPopup(key, anchor) {
    closePopup();
    trigger = anchor;

    const node = document.createElement("div");
    node.id = POPUP_ID;
    node.className = "ipv2-narrative-popup";
    node.dataset.pair = key;
    node.innerHTML = `
      <div class="ipv2-narrative-head">
        <div class="ipv2-narrative-title" data-role="title">Narrative</div>
        <button type="button" class="ipv2-narrative-close" aria-label="Закрыть">×</button>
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
      </div>`;

    const body = node.querySelector(".ipv2-narrative-body");
    body.append(
      section("Перевод", "translation"),
      section("Нарратив", "narrative"),
      section("Проект", "project"),
    );

    node.querySelector(".ipv2-narrative-close").addEventListener("click", (event) => {
      event.stopPropagation();
      closePopup();
    });
    const chatForm = node.querySelector('[data-role="chat-form"]');
    const chatInput = node.querySelector('[data-role="chat-input"]');
    const chatSend = node.querySelector('[data-role="chat-send"]');

    chatInput.addEventListener("input", () => {
      chatSend.disabled = Boolean(jobFor(key).chatPromise) || !chatInput.value.trim();
    });

    chatForm.addEventListener("submit", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const message = chatInput.value.trim();
      if (!message || jobFor(key).chatPromise) return;
      chatInput.value = "";
      chatSend.disabled = true;
      sendChatMessage(key, message);
      renderIfOpen(key);
    });

    node.querySelector('[data-role="retry"]').addEventListener("click", () => {
      const job = jobFor(key);
      job.quick = null;
      job.quickError = "";
      job.quickPromise = null;
      job.project = null;
      job.projectError = "";
      job.projectPromise = null;
      job.projectSkipped = false;
      job.translationError = "";
      if (!job.translation) job.translationSkipped = false;
      startAnalysis(key);
      renderPopup();
    });

    document.body.appendChild(node);
    popup = node;
    positionPopup();
    requestAnimationFrame(() => node.classList.add("is-open"));
    renderPopup();
  }

  function closePopup() {
    if (!popup) return;
    const node = popup;
    popup = null;
    node.classList.remove("is-open");
    node.classList.add("is-closing");
    setTimeout(() => node.remove(), 150);
  }

  document.addEventListener("pointerdown", (event) => {
    if (!popup) return;
    if (popup.contains(event.target) || trigger?.contains(event.target)) return;
    closePopup();
  }, true);

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closePopup();
  });

  addEventListener("resize", positionPopup);
  addEventListener("scroll", positionPopup, true);

  const observer = new MutationObserver(queueEnsure);
  observer.observe(document.documentElement, { childList: true, subtree: true });

  const routeTimer = setInterval(() => {
    if (pairKey() !== currentPair || !trigger?.isConnected) queueEnsure();
  }, 700);
  routeTimer.unref?.();

  queueEnsure();
})();
