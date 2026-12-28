(() => {
  if (globalThis.__IPV2_NARRATIVE_COLLECTOR_CLIENT__) return;

  const REQUEST = "IPV2_NARRATIVE_COLLECT_V1";
  const RESPONSE = "IPV2_NARRATIVE_CONTEXT_V1";
  const FAST_PAGE_REQUEST = "IPV2_NARRATIVE_FAST_REQUEST_V1";
  const FAST_PAGE_RESPONSE = "IPV2_NARRATIVE_FAST_RESULT_V1";
  const CACHE_TTL_MS = 15_000;
  const BRIDGE_TIMEOUT_MS = 3_000;
  const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

  const pending = new Map();
  const cache = new Map();
  const inFlight = new Map();
  const fastInFlight = new Map();
  const translationInFlight = new Map();
  const quickInFlight = new Map();
  const projectInFlight = new Map();
  const researchInFlight = new Map();
  const chatInFlight = new Map();
  let seq = 0;

  function pageKey() {
    const pair = /^\/meme\/([1-9A-HJ-NP-Za-km-z]{32,44})\/?$/i.exec(location.pathname)?.[1] ?? "";
    return BASE58.test(pair) ? pair : "";
  }

  function pruneCache(now = Date.now()) {
    for (const [key, value] of cache) {
      if (!value || value.expiresAtMs <= now) cache.delete(key);
    }
    while (cache.size > 64) cache.delete(cache.keys().next().value);
  }

  function cachedContext(key) {
    pruneCache();
    const entry = cache.get(key);
    return entry?.context ?? null;
  }

  function bridgeCollect(key) {
    const requestId = `nar:${Date.now().toString(36)}:${(++seq).toString(36)}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pending.delete(requestId);
        resolve({ ok: false, error: "NARRATIVE_BRIDGE_TIMEOUT" });
      }, BRIDGE_TIMEOUT_MS);
      timer.unref?.();
      pending.set(requestId, { key, resolve, timer });
      window.postMessage({ type: REQUEST, requestId }, location.origin);
    });
  }

  async function collectNarrativeContext(options = {}) {
    const key = pageKey();
    if (!key) return { ok: false, error: "NOT_AXIOM_COIN_PAGE", cached: false };

    if (!options.force) {
      const cached = cachedContext(key);
      if (cached) return { ok: true, cached: true, context: cached };
      const running = inFlight.get(key);
      if (running) return running;
    }

    const promise = bridgeCollect(key).then((response) => {
      if (response?.ok === true && response.context) {
        cache.set(key, {
          context: response.context,
          expiresAtMs: Date.now() + CACHE_TTL_MS,
        });
        pruneCache();
        return { ok: true, cached: false, context: response.context };
      }
      return {
        ok: false,
        cached: false,
        error: String(response?.error ?? "NARRATIVE_COLLECT_FAILED"),
      };
    }).finally(() => {
      if (inFlight.get(key) === promise) inFlight.delete(key);
    });

    inFlight.set(key, promise);
    return promise;
  }

  async function runTranslation(options = {}) {
    const key = pageKey();
    if (!key) return { ok: false, error: "NOT_AXIOM_COIN_PAGE", cached: false };

    if (!options.force) {
      const running = translationInFlight.get(key);
      if (running) return running;
    }

    const started = performance.now();
    const promise = (async () => {
      const collectorStarted = performance.now();
      const collected = await collectNarrativeContext({ force: options.force === true });
      const collectorMs = Math.round(performance.now() - collectorStarted);
      if (!collected?.ok || !collected.context) {
        return {
          ok: false,
          error: String(collected?.error ?? "NARRATIVE_CONTEXT_FAILED"),
          collectorMs,
          totalMs: Math.round(performance.now() - started),
        };
      }

      const sourceText = String(collected.context?.attachedTweet?.text ?? "").trim();
      if (!sourceText) {
        return {
          ok: true,
          cached: true,
          skipped: true,
          result: { post_translation_ru: "" },
          collectorCached: collected.cached === true,
          collectorMs,
          totalMs: Math.round(performance.now() - started),
        };
      }

      let agent;
      try {
        agent = await chrome.runtime.sendMessage({
          type: "PULSE_NARRATIVE_AGENT_TRANSLATE",
          context: collected.context,
          force: options.force === true,
        });
      } catch (error) {
        return {
          ok: false,
          error: `NARRATIVE_AGENT_MESSAGE_FAILED:${String(error?.message ?? error)}`,
          collectorMs,
          totalMs: Math.round(performance.now() - started),
        };
      }

      return {
        ...(agent && typeof agent === "object"
          ? agent
          : { ok: false, error: "NARRATIVE_AGENT_EMPTY_RESPONSE" }),
        collectorCached: collected.cached === true,
        collectorMs,
        totalMs: Math.round(performance.now() - started),
      };
    })().finally(() => {
      if (translationInFlight.get(key) === promise) translationInFlight.delete(key);
    });

    if (!options.force) translationInFlight.set(key, promise);
    return promise;
  }

  async function runQuickNarrative(options = {}) {
    const key = pageKey();
    if (!key) return { ok: false, error: "NOT_AXIOM_COIN_PAGE", cached: false };

    if (!options.force) {
      const running = quickInFlight.get(key);
      if (running) return running;
    }

    const started = performance.now();
    const promise = (async () => {
      const collectorStarted = performance.now();
      const collected = await collectNarrativeContext({ force: options.force === true });
      const collectorMs = Math.round(performance.now() - collectorStarted);
      if (!collected?.ok || !collected.context) {
        return {
          ok: false,
          error: String(collected?.error ?? "NARRATIVE_CONTEXT_FAILED"),
          collectorMs,
          totalMs: Math.round(performance.now() - started),
        };
      }

      try {
        const agent = await chrome.runtime.sendMessage({
          type: "PULSE_NARRATIVE_AGENT_QUICK",
          context: collected.context,
          force: options.force === true,
        });
        return {
          ...(agent && typeof agent === "object"
            ? agent
            : { ok: false, error: "NARRATIVE_AGENT_EMPTY_RESPONSE" }),
          collectorCached: collected.cached === true,
          collectorMs,
          totalMs: Math.round(performance.now() - started),
        };
      } catch (error) {
        return {
          ok: false,
          error: `NARRATIVE_AGENT_MESSAGE_FAILED:${String(error?.message ?? error)}`,
          collectorMs,
          totalMs: Math.round(performance.now() - started),
        };
      }
    })().finally(() => {
      if (quickInFlight.get(key) === promise) quickInFlight.delete(key);
    });

    if (!options.force) quickInFlight.set(key, promise);
    return promise;
  }

  async function runProjectResearch(options = {}) {
    const key = pageKey();
    if (!key) return { ok: false, error: "NOT_AXIOM_COIN_PAGE", cached: false };

    if (!options.force) {
      const running = projectInFlight.get(key);
      if (running) return running;
    }

    const started = performance.now();
    const promise = (async () => {
      const collectorStarted = performance.now();
      const collected = await collectNarrativeContext({ force: options.force === true });
      const collectorMs = Math.round(performance.now() - collectorStarted);
      if (!collected?.ok || !collected.context) {
        return {
          ok: false,
          error: String(collected?.error ?? "NARRATIVE_CONTEXT_FAILED"),
          collectorMs,
          totalMs: Math.round(performance.now() - started),
        };
      }

      try {
        const agent = await chrome.runtime.sendMessage({
          type: "PULSE_NARRATIVE_AGENT_PROJECT",
          context: collected.context,
          force: options.force === true,
        });
        return {
          ...(agent && typeof agent === "object"
            ? agent
            : { ok: false, error: "NARRATIVE_AGENT_EMPTY_RESPONSE" }),
          collectorCached: collected.cached === true,
          collectorMs,
          totalMs: Math.round(performance.now() - started),
        };
      } catch (error) {
        return {
          ok: false,
          error: `NARRATIVE_AGENT_MESSAGE_FAILED:${String(error?.message ?? error)}`,
          collectorMs,
          totalMs: Math.round(performance.now() - started),
        };
      }
    })().finally(() => {
      if (projectInFlight.get(key) === promise) projectInFlight.delete(key);
    });

    if (!options.force) projectInFlight.set(key, promise);
    return promise;
  }

  async function runResearch(options = {}) {
    const key = pageKey();
    if (!key) return { ok: false, error: "NOT_AXIOM_COIN_PAGE", cached: false };

    if (!options.force) {
      const running = researchInFlight.get(key);
      if (running) return running;
    }

    const started = performance.now();
    const promise = (async () => {
      const collectorStarted = performance.now();
      const collected = await collectNarrativeContext({ force: options.force === true });
      const collectorMs = Math.round(performance.now() - collectorStarted);
      if (!collected?.ok || !collected.context) {
        return {
          ok: false,
          error: String(collected?.error ?? "NARRATIVE_CONTEXT_FAILED"),
          collectorMs,
          totalMs: Math.round(performance.now() - started),
        };
      }

      const context = collected.context;
      const xSource = context?.token?.xSource ?? null;
      const xUrl = xSource?.type === "profile" ? context?.token?.xProfileUrl :
        xSource?.type === "community" ? context?.token?.xCommunityUrl : "";
      let xResearch = null;
      let xResearchError = "";

      if (xUrl) {
        try {
          const xResponse = await chrome.runtime.sendMessage({
            type: "PULSE_NARRATIVE_X_RESEARCH",
            url: xUrl,
            force: options.force === true,
          });
          if (xResponse?.ok && xResponse.snapshot) xResearch = xResponse.snapshot;
          else xResearchError = String(xResponse?.error ?? "");
        } catch (error) {
          xResearchError = String(error?.message ?? error ?? "");
        }
      }

      let agent;
      try {
        agent = await chrome.runtime.sendMessage({
          type: "PULSE_NARRATIVE_AGENT_RESEARCH",
          context,
          xResearch,
          force: options.force === true,
        });
      } catch (error) {
        return {
          ok: false,
          error: `NARRATIVE_AGENT_MESSAGE_FAILED:${String(error?.message ?? error)}`,
          collectorMs,
          xResearchError,
          totalMs: Math.round(performance.now() - started),
        };
      }

      return {
        ...(agent && typeof agent === "object"
          ? agent
          : { ok: false, error: "NARRATIVE_AGENT_EMPTY_RESPONSE" }),
        collectorCached: collected.cached === true,
        collectorMs,
        xResearchError,
        totalMs: Math.round(performance.now() - started),
      };
    })().finally(() => {
      if (researchInFlight.get(key) === promise) researchInFlight.delete(key);
    });

    if (!options.force) researchInFlight.set(key, promise);
    return promise;
  }

  async function runChat(options = {}) {
    const key = pageKey();
    if (!key) return { ok: false, error: "NOT_AXIOM_COIN_PAGE" };

    const message = String(options.message ?? "").trim();
    if (!message) return { ok: false, error: "CHAT_MESSAGE_REQUIRED" };

    if (chatInFlight.has(key)) return { ok: false, error: "CHAT_BUSY" };

    const started = performance.now();
    const promise = (async () => {
      const collectorStarted = performance.now();
      const collected = await collectNarrativeContext();
      const collectorMs = Math.round(performance.now() - collectorStarted);
      if (!collected?.ok || !collected.context) {
        return {
          ok: false,
          error: String(collected?.error ?? "NARRATIVE_CONTEXT_FAILED"),
          collectorMs,
          totalMs: Math.round(performance.now() - started),
        };
      }

      try {
        const basePayload = {
          type: "PULSE_NARRATIVE_AGENT_CHAT",
          context: collected.context,
          translation: String(options.translation ?? ""),
          research: options.research && typeof options.research === "object"
            ? options.research : null,
          history: Array.isArray(options.history) ? options.history.slice(-12) : [],
          message,
        };

        let agent = await chrome.runtime.sendMessage(basePayload);
        let onlineSearch = null;
        let onlineSearchMs = 0;

        if (agent?.ok && agent?.result?.needs_online_research === true) {
          const token = collected.context?.token ?? {};
          const fallbackEntity = [token.name, token.ticker]
            .map((value) => String(value ?? "").trim())
            .filter(Boolean)
            .join(" ");
          const webQuery = String(agent.result.web_query ?? "").trim() ||
            `${fallbackEntity} ${message}`.trim();
          const xQuery = String(agent.result.x_query ?? "").trim() ||
            fallbackEntity || message;

          const searchStarted = performance.now();
          onlineSearch = await chrome.runtime.sendMessage({
            type: "PULSE_NARRATIVE_ONLINE_SEARCH",
            webQuery,
            xQuery,
          });
          onlineSearchMs = Math.round(performance.now() - searchStarted);

          agent = await chrome.runtime.sendMessage({
            ...basePayload,
            onlineResearch: onlineSearch && typeof onlineSearch === "object"
              ? onlineSearch
              : { ok: false, error: "ONLINE_SEARCH_EMPTY" },
          });
        }

        return {
          ...(agent && typeof agent === "object"
            ? agent
            : { ok: false, error: "NARRATIVE_AGENT_EMPTY_RESPONSE" }),
          collectorCached: collected.cached === true,
          collectorMs,
          onlineSearchMs,
          onlineSearchUsed: Boolean(onlineSearch),
          totalMs: Math.round(performance.now() - started),
        };
      } catch (error) {
        return {
          ok: false,
          error: `NARRATIVE_AGENT_MESSAGE_FAILED:${String(error?.message ?? error)}`,
          collectorMs,
          totalMs: Math.round(performance.now() - started),
        };
      }
    })().finally(() => {
      if (chatInFlight.get(key) === promise) chatInFlight.delete(key);
    });

    chatInFlight.set(key, promise);
    return promise;
  }

  async function runFastAnalysis(options = {}) {
    const key = pageKey();
    if (!key) return { ok: false, error: "NOT_AXIOM_COIN_PAGE", cached: false };

    if (!options.force) {
      const running = fastInFlight.get(key);
      if (running) return running;
    }

    const started = performance.now();
    const promise = (async () => {
      const collectorStarted = performance.now();
      const collected = await collectNarrativeContext({ force: options.force === true });
      const collectorMs = Math.round(performance.now() - collectorStarted);
      if (!collected?.ok || !collected.context) {
        return {
          ok: false,
          error: String(collected?.error ?? "NARRATIVE_CONTEXT_FAILED"),
          collectorMs,
          totalMs: Math.round(performance.now() - started),
        };
      }

      let agent;
      try {
        agent = await chrome.runtime.sendMessage({
          type: "PULSE_NARRATIVE_AGENT_FAST",
          context: collected.context,
          force: options.force === true,
        });
      } catch (error) {
        return {
          ok: false,
          error: `NARRATIVE_AGENT_MESSAGE_FAILED:${String(error?.message ?? error)}`,
          collectorMs,
          totalMs: Math.round(performance.now() - started),
        };
      }

      return {
        ...(agent && typeof agent === "object"
          ? agent
          : { ok: false, error: "NARRATIVE_AGENT_EMPTY_RESPONSE" }),
        collectorCached: collected.cached === true,
        collectorMs,
        totalMs: Math.round(performance.now() - started),
      };
    })().finally(() => {
      if (fastInFlight.get(key) === promise) fastInFlight.delete(key);
    });

    if (!options.force) fastInFlight.set(key, promise);
    return promise;
  }

  async function narrativeAgentHealth() {
    try {
      return await chrome.runtime.sendMessage({ type: "PULSE_NARRATIVE_AGENT_HEALTH" });
    } catch (error) {
      return { ok: false, error: `NARRATIVE_AGENT_MESSAGE_FAILED:${String(error?.message ?? error)}` };
    }
  }

  function peekNarrativeContext() {
    const key = pageKey();
    if (!key) return null;
    return cachedContext(key);
  }

  function clearNarrativeContext() {
    const key = pageKey();
    if (key) cache.delete(key);
  }

  addEventListener("message", (event) => {
    if (event.source !== window || event.origin !== location.origin) return;
    const message = event.data;
    if (!message) return;

    if (message.type === FAST_PAGE_REQUEST) {
      const requestId = String(message.requestId ?? "");
      if (!/^[a-z0-9:_-]{1,96}$/i.test(requestId)) return;
      runFastAnalysis({ force: message.force === true }).then((result) => {
        window.postMessage({
          type: FAST_PAGE_RESPONSE,
          requestId,
          result,
        }, location.origin);
      });
      return;
    }

    if (message.type !== RESPONSE) return;
    const requestId = String(message.requestId ?? "");
    const entry = pending.get(requestId);
    if (!entry) return;
    pending.delete(requestId);
    clearTimeout(entry.timer);
    entry.resolve(message);
  });

  try {
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (message?.type === "PULSE_NARRATIVE_CONTEXT_GET") {
        collectNarrativeContext({ force: message.force === true }).then(sendResponse);
        return true;
      }
      if (message?.type === "PULSE_NARRATIVE_FAST_GET") {
        runFastAnalysis({ force: message.force === true }).then(sendResponse);
        return true;
      }
      if (message?.type === "PULSE_NARRATIVE_TRANSLATE_GET") {
        runTranslation({ force: message.force === true }).then(sendResponse);
        return true;
      }
      if (message?.type === "PULSE_NARRATIVE_QUICK_GET") {
        runQuickNarrative({ force: message.force === true }).then(sendResponse);
        return true;
      }
      if (message?.type === "PULSE_NARRATIVE_PROJECT_GET") {
        runProjectResearch({ force: message.force === true }).then(sendResponse);
        return true;
      }
      if (message?.type === "PULSE_NARRATIVE_RESEARCH_GET") {
        runResearch({ force: message.force === true }).then(sendResponse);
        return true;
      }
      if (message?.type === "PULSE_NARRATIVE_CHAT_GET") {
        runChat({
          message: message.message,
          translation: message.translation,
          research: message.research,
          history: message.history,
        }).then(sendResponse);
        return true;
      }
      if (message?.type === "PULSE_NARRATIVE_AGENT_HEALTH") {
        narrativeAgentHealth().then(sendResponse);
        return true;
      }
    });
  } catch {}

  globalThis.__IPV2_NARRATIVE_COLLECTOR_CLIENT__ = {
    collect: collectNarrativeContext,
    translate: runTranslation,
    quick: runQuickNarrative,
    project: runProjectResearch,
    research: runResearch,
    chat: runChat,
    fast: runFastAnalysis,
    health: narrativeAgentHealth,
    peek: peekNarrativeContext,
    clear: clearNarrativeContext,
  };
})();
