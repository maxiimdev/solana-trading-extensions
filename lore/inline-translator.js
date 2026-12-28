(() => {
  if (globalThis.__IPV2_INLINE_TRANSLATOR__) return;
  globalThis.__IPV2_INLINE_TRANSLATOR__ = true;

  const cache = new Map();
  const inFlight = new Map();
  const MAX_CACHE = 512;

  function cleanText(value, max = 6000) {
    const text = String(value ?? "")
      .replace(/\u00a0/g, " ")
      .replace(/[ \t]+/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    return text.length > max ? text.slice(0, max) : text;
  }

  function hashText(value) {
    let hash = 2166136261;
    const text = String(value ?? "");
    for (let i = 0; i < text.length; i += 1) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
  }

  function cacheKey(mainText, quotedText) {
    return `${hashText(mainText)}:${hashText(quotedText)}:${mainText.length}:${quotedText.length}`;
  }

  function remember(key, value) {
    cache.set(key, value);
    while (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value);
  }

  async function translateText(mainText, quotedText = "") {
    const main = cleanText(mainText, 5000);
    const quoted = cleanText(quotedText, 3500);
    if (!main && !quoted) return { ok: false, error: "TEXT_REQUIRED" };

    const key = cacheKey(main, quoted);
    if (cache.has(key)) return { ok: true, cached: true, result: cache.get(key) };
    if (inFlight.has(key)) return inFlight.get(key);

    const promise = chrome.runtime.sendMessage({
      type: "PULSE_INLINE_TRANSLATE_TEXT",
      mainText: main,
      quotedText: quoted,
    }).then((response) => {
      if (response?.ok && response.result) remember(key, response.result);
      return response;
    }).catch((error) => ({
      ok: false,
      error: String(error?.message ?? error ?? "INLINE_TRANSLATE_FAILED"),
    })).finally(() => {
      if (inFlight.get(key) === promise) inFlight.delete(key);
    });

    inFlight.set(key, promise);
    return promise;
  }

  function makeRuButton() {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "ipv2-inline-ru-button";
    button.textContent = "RU";
    button.setAttribute("aria-label", "Перевести на русский");
    button.setAttribute("title", "Перевести");
    return button;
  }

  function makeTranslationBlock() {
    const block = document.createElement("div");
    block.className = "ipv2-inline-translation";
    block.hidden = true;
    block.innerHTML = `
      <div class="ipv2-inline-translation-label">Перевод</div>
      <div class="ipv2-inline-translation-main"></div>
      <div class="ipv2-inline-translation-quoted" hidden>
        <div class="ipv2-inline-translation-quoted-label">Вложенный пост</div>
        <div class="ipv2-inline-translation-quoted-copy"></div>
      </div>`;
    return block;
  }

  function setLoading(block) {
    block.hidden = false;
    const main = block.querySelector(".ipv2-inline-translation-main");
    if (main) {
      main.innerHTML = '<span class="ipv2-inline-loading">Перевожу<span>•</span><span>•</span><span>•</span></span>';
    }
    const quoted = block.querySelector(".ipv2-inline-translation-quoted");
    if (quoted) quoted.hidden = true;
  }

  function setResult(block, result) {
    const mainText = cleanText(result?.main_ru, 6000);
    const quotedText = cleanText(result?.quoted_ru, 4500);
    const main = block.querySelector(".ipv2-inline-translation-main");
    const quoted = block.querySelector(".ipv2-inline-translation-quoted");
    const quotedCopy = block.querySelector(".ipv2-inline-translation-quoted-copy");

    block.hidden = false;
    if (main) main.textContent = mainText || "";
    if (quoted) quoted.hidden = !quotedText;
    if (quotedCopy) quotedCopy.textContent = quotedText || "";
  }

  function setError(block) {
    block.hidden = false;
    const main = block.querySelector(".ipv2-inline-translation-main");
    if (main) main.textContent = "Перевод недоступен";
    const quoted = block.querySelector(".ipv2-inline-translation-quoted");
    if (quoted) quoted.hidden = true;
  }

  function visibleLeafTextElements(root) {
    return [...root.querySelectorAll("span,p,div")].filter((el) => {
      if (el.closest(".ipv2-inline-translation")) return false;
      const text = cleanText(el.innerText || el.textContent || "", 5000);
      if (!text || text.length < 2) return false;
      const rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height) return false;
      const ownChildren = [...el.children].some((child) => {
        const childText = cleanText(child.innerText || child.textContent || "", 5000);
        return childText === text && child.getBoundingClientRect().width > 0;
      });
      return !ownChildren;
    });
  }

  function tweetTextCandidates(root) {
    return visibleLeafTextElements(root)
      .map((el) => {
        const cs = getComputedStyle(el);
        const font = Number.parseFloat(cs.fontSize) || 0;
        const text = cleanText(el.innerText || el.textContent || "", 5000);
        return { el, text, font, rect: el.getBoundingClientRect() };
      })
      .filter((row) => {
        if (row.font < 15.5 || row.text.length < 3) return false;
        if (/^(Joined |Read more on X$|\d+[smhd]$|[\d,.]+[KMB]? followers$)/i.test(row.text)) return false;
        if (/^@\w+$/.test(row.text)) return false;
        return true;
      })
      .sort((a, b) => a.rect.top - b.rect.top);
  }

  function tweetCardCandidates(root) {
    return [...root.querySelectorAll("div")]
      .filter((el) => {
        const cls = String(el.className || "");
        if (!cls.includes("rounded-[12px]")) return false;
        if (!cls.includes("border-[#425464]") && !cls.includes("border-primaryStroke")) return false;
        if (!cls.includes("p-[8px]")) return false;
        const text = cleanText(el.innerText || el.textContent || "", 5000);
        return text.length >= 3;
      })
      .sort((a, b) => {
        const ar = a.getBoundingClientRect();
        const br = b.getBoundingClientRect();
        return ar.top - br.top;
      });
  }

  function nestedTweetCard(root, mainEl) {
    return tweetCardCandidates(root)
      .filter((card) => !(mainEl && card.contains(mainEl)))[0] ?? null;
  }

  function quotedBodyFromCard(card) {
    if (!card) return null;

    const preferred = [...card.querySelectorAll("span")].find((el) => {
      const cls = String(el.className || "");
      const text = cleanText(el.innerText || el.textContent || "", 5000);
      return text &&
        cls.includes("text-wrap") &&
        (cls.includes("break-words") || cls.includes("break-all"));
    });
    if (preferred) {
      return {
        el: preferred,
        text: cleanText(preferred.innerText || preferred.textContent || "", 5000),
      };
    }

    const candidates = visibleLeafTextElements(card)
      .map((el) => {
        const text = cleanText(el.innerText || el.textContent || "", 5000);
        const cls = String(el.className || "");
        const rect = el.getBoundingClientRect();
        return { el, text, cls, rect };
      })
      .filter((row) => {
        if (row.text.length < 3) return false;
        if (/^@\w+$/.test(row.text)) return false;
        if (/^\d+[smhd]$/i.test(row.text)) return false;
        if (/^[\d.,]+[KMB]?$/i.test(row.text)) return false;
        if (/followers?$/i.test(row.text)) return false;
        if (row.cls.includes("font-semibold") && row.text.length < 80) return false;
        return true;
      })
      .sort((a, b) => {
        const scoreA =
          (a.cls.includes("text-wrap") ? 5000 : 0) +
          Math.min(a.text.length, 4000);
        const scoreB =
          (b.cls.includes("text-wrap") ? 5000 : 0) +
          Math.min(b.text.length, 4000);
        return scoreB - scoreA;
      });

    return candidates[0] ?? null;
  }

  function tweetParts(root) {
    const candidates = tweetTextCandidates(root);
    if (!candidates.length) return null;

    const quotedCardCandidates = [...root.querySelectorAll("div")].filter((el) => {
      const cls = String(el.className || "");
      return cls.includes("rounded-[12px]") &&
        (cls.includes("border-[#425464]") || cls.includes("border-primaryStroke")) &&
        cls.includes("p-[8px]");
    });

    const mainCandidates = candidates.filter((row) =>
      !quotedCardCandidates.some((card) => card.contains(row.el))
    );
    const main = mainCandidates.find((row) => row.font >= 17) ||
      mainCandidates[0] ||
      candidates[0];

    const quotedCard = nestedTweetCard(root, main.el);
    const quoted = quotedBodyFromCard(quotedCard);

    return {
      mainEl: main.el,
      mainText: main.text,
      quotedEl: quoted?.el ?? null,
      quotedText: quoted?.text ?? "",
    };
  }

  function isTrendingRoot(root) {
    const text = cleanText(root?.innerText || root?.textContent || "", 8000);
    return text.includes("Trending page:") && text.includes("More posts:");
  }

  function trendingRootCandidates(scope = document) {
    return [...scope.querySelectorAll("div.pointer-events-auto.fixed.z-elevated")]
      .filter((root) => isTrendingRoot(root));
  }

  function trendingParts(root) {
    const cards = tweetCardCandidates(root);
    if (!cards.length) return null;

    const topLevelCards = cards.filter((card) =>
      !cards.some((other) => other !== card && other.contains(card))
    );
    const mainCard = topLevelCards[0] || cards[0];
    const main = quotedBodyFromCard(mainCard);
    if (!main?.text) return null;

    const quotedCard = nestedTweetCard(mainCard, main.el);
    const quoted = quotedBodyFromCard(quotedCard);

    return {
      mainEl: main.el,
      mainText: main.text,
      quotedEl: quoted?.el ?? null,
      quotedText: quoted?.text ?? "",
      cardEl: mainCard,
    };
  }

  function findTweetRoots(scope = document) {
    return [...scope.querySelectorAll("div.pointer-events-auto.fixed.z-elevated")]
      .filter((root) => {
        if (isTrendingRoot(root)) return false;
        const text = String(root.innerText || root.textContent || "");
        return text.includes("Read more on X") && root.querySelector("i.ri-twitter-x-line");
      });
  }

  function tweetHeaderActionRow(root) {
    const xIcon = [...root.querySelectorAll("i.ri-twitter-x-line")].find((icon) => {
      const link = icon.closest("a[href]");
      if (!link) return false;
      const href = String(link.href || "");
      return (href.includes("x.com/") || href.includes("twitter.com/")) &&
        !href.includes("/status/");
    });
    return xIcon?.closest("a[href]")?.parentElement ?? null;
  }

  function attachTranslator(
    root,
    parts,
    headerRow,
    insertionTarget,
    kind,
    { blockPlacement = "afterend", floatingButton = false } = {},
  ) {
    if (!root || !parts?.mainText || !insertionTarget) return;
    if (root.dataset.ipv2InlineTranslator === "1") return;

    const existingButton =
      headerRow?.querySelector?.(".ipv2-inline-ru-button") ||
      root.querySelector?.(".ipv2-inline-ru-button");
    if (existingButton) {
      root.dataset.ipv2InlineTranslator = "1";
      root.dataset.ipv2InlineKind = kind;
      return;
    }

    root.dataset.ipv2InlineTranslator = "1";
    root.dataset.ipv2InlineKind = kind;

    const button = makeRuButton();
    const block = makeTranslationBlock();
    let expanded = false;
    let result = null;
    let pending = null;

    if (floatingButton || !headerRow) {
      button.classList.add("is-floating");
      root.appendChild(button);
    } else {
      headerRow.insertBefore(button, headerRow.firstChild);
    }

    insertionTarget.insertAdjacentElement(blockPlacement, block);

    const start = () => {
      if (result) return Promise.resolve(result);
      if (pending) return pending;
      button.classList.add("is-loading");
      pending = translateText(parts.mainText, parts.quotedText).then((response) => {
        if (response?.ok && response.result) {
          result = response.result;
          button.classList.add("is-ready");
          if (expanded) setResult(block, result);
        } else if (expanded) {
          setError(block);
        }
        return response;
      }).finally(() => {
        button.classList.remove("is-loading");
        pending = null;
      });
      return pending;
    };

    // No paid translation prewarm on hover; only an explicit RU click requests AI.

    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      expanded = !expanded;
      button.classList.toggle("is-active", expanded);
      if (!expanded) {
        block.hidden = true;
        return;
      }

      if (result) {
        setResult(block, result);
        return;
      }

      setLoading(block);
      void start();
    });
  }

  function installTrending(root) {
    if (root.dataset.ipv2InlineTranslator === "1") return;
    const parts = trendingParts(root);
    if (!parts?.cardEl) return;

    const headerRow = tweetHeaderActionRow(root);
    attachTranslator(
      root,
      parts,
      headerRow,
      parts.cardEl,
      "trending",
      {
        blockPlacement: "beforebegin",
        floatingButton: !headerRow,
      },
    );
  }

  function installTweet(root) {
    if (root.dataset.ipv2InlineTranslator === "1") return;
    const parts = tweetParts(root);
    const headerRow = tweetHeaderActionRow(root);
    if (!parts || !headerRow) return;

    const insertionTarget = parts.mainEl.parentElement || parts.mainEl;
    attachTranslator(root, parts, headerRow, insertionTarget, "tweet");
  }

  function calloutRootCandidates(scope = document) {
    const nodes = scope.querySelectorAll("div,section,aside");
    const matches = [];
    for (const el of nodes) {
      if (el.dataset.ipv2InlineTranslator === "1") continue;
      const text = cleanText(el.innerText || el.textContent || "", 6000);
      if (!text.includes("Callout")) continue;
      if (!text.includes("Called @") || !text.includes("Since call")) continue;
      if (!text.includes("Win rate") || !text.includes("Calls")) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 180 || r.width > 520 || r.height < 120 || r.height > 700) continue;
      matches.push({ el, area: r.width * r.height });
    }
    matches.sort((a, b) => a.area - b.area);
    const elements = matches.map((row) => row.el);

    // Axiom often nests several wrappers around the same Callout card, and
    // several of those wrappers contain all the same labels/stats. Keep only
    // the most specific matching root in each containment chain.
    return elements.filter((el) =>
      !elements.some((other) => other !== el && el.contains(other))
    );
  }

  function calloutMessageElement(root) {
    const labels = ["Callout", "Called @", "MC", "Since call", "Calls", "Win rate", "Realized", "followers", "Follow", "Block"];
    const stats = [...root.querySelectorAll("*")].find((el) => cleanText(el.textContent) === "Called @");
    const statsTop = stats?.getBoundingClientRect().top ?? Infinity;

    const candidates = visibleLeafTextElements(root)
      .map((el) => ({
        el,
        text: cleanText(el.innerText || el.textContent || "", 1200),
        rect: el.getBoundingClientRect(),
      }))
      .filter((row) => {
        if (row.rect.top >= statsTop) return false;
        if (row.text.length < 3 || row.text.length > 800) return false;
        if (labels.some((label) => row.text === label || row.text.includes(label))) return false;
        if (/^[@$]?[\d.,]+[KMBx%]?$/i.test(row.text)) return false;
        if (/^\d+[smhd]$/i.test(row.text)) return false;
        return true;
      })
      .sort((a, b) => {
        const scoreA = a.text.length + (/[.!?\s]/.test(a.text) ? 50 : 0);
        const scoreB = b.text.length + (/[.!?\s]/.test(b.text) ? 50 : 0);
        return scoreB - scoreA;
      });

    return candidates[0] ?? null;
  }

  function calloutHeaderRow(root) {
    const label = [...root.querySelectorAll("*")]
      .filter((el) => cleanText(el.textContent) === "Callout")
      .find((el) => ![...el.children].some(
        (child) => cleanText(child.textContent) === "Callout"
      ));
    if (!label) return null;
    let row = label.parentElement;
    for (let i = 0; i < 3 && row?.parentElement; i += 1) {
      const r = row.getBoundingClientRect();
      if (r.width > 160 && r.height <= 60) return row;
      row = row.parentElement;
    }
    return label.parentElement;
  }

  function installCallout(root) {
    if (root.dataset.ipv2InlineTranslator === "1") return;
    const message = calloutMessageElement(root);
    const headerRow = calloutHeaderRow(root);
    if (!message || !headerRow) return;
    attachTranslator(
      root,
      { mainEl: message.el, mainText: message.text, quotedEl: null, quotedText: "" },
      headerRow,
      message.el,
      "callout",
    );
  }

  function scan(scope = document) {
    for (const root of trendingRootCandidates(scope)) installTrending(root);
    for (const root of findTweetRoots(scope)) installTweet(root);
    for (const root of calloutRootCandidates(scope)) installCallout(root);
  }

  const observer = new MutationObserver((records) => {
    let shouldScan = false;
    for (const record of records) {
      if (record.addedNodes.length) {
        shouldScan = true;
        break;
      }
    }
    if (shouldScan) queueMicrotask(() => scan(document));
  });

  observer.observe(document.documentElement, { childList: true, subtree: true });
  scan(document);

  globalThis.__IPV2_INLINE_TRANSLATOR_TEST__ = {
    cleanText,
    tweetParts,
    calloutMessageElement,
    scan,
    translateText,
  };
})();