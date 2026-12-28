(() => {
  if (globalThis.__IPV2_WEB_SEARCH_READER__) return;
  globalThis.__IPV2_WEB_SEARCH_READER__ = true;

  const REQUEST = "PULSE_NARRATIVE_WEB_SEARCH_SNAPSHOT";

  function clean(value, max = 1800) {
    const text = String(value ?? "")
      .replace(/\u00a0/g, " ")
      .replace(/[ \t]+/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    return text.length > max ? text.slice(0, max) + "…" : text;
  }

  function validResultUrl(raw) {
    try {
      const url = new URL(String(raw ?? ""));
      if (!["http:", "https:"].includes(url.protocol)) return "";
      if (/^(?:www\.)?google\./i.test(url.hostname)) return "";
      if (/^(?:accounts|support|policies)\.google\./i.test(url.hostname)) return "";
      url.hash = "";
      return url.href;
    } catch {
      return "";
    }
  }

  function contextText(anchor, title) {
    let node = anchor;
    let best = "";
    for (let depth = 0; depth < 6 && node; depth += 1, node = node.parentElement) {
      const text = clean(node.innerText || node.textContent || "", 1800);
      if (!text || !text.includes(title)) continue;
      if (text.length >= title.length + 24 && (!best || text.length < best.length)) best = text;
    }
    if (!best) return "";
    const withoutTitle = best.replace(title, "").trim();
    return clean(withoutTitle, 900);
  }

  function snapshot() {
    const results = [];
    const seen = new Set();

    for (const heading of document.querySelectorAll("h3")) {
      const anchor = heading.closest("a[href]");
      const url = validResultUrl(anchor?.href);
      const title = clean(heading.innerText || heading.textContent || "", 320);
      if (!url || !title || seen.has(url)) continue;
      seen.add(url);
      results.push({
        title,
        url,
        snippet: contextText(anchor, title),
      });
      if (results.length >= 10) break;
    }

    if (!results.length) {
      for (const anchor of document.querySelectorAll("a[href]")) {
        const url = validResultUrl(anchor.href);
        const title = clean(anchor.innerText || anchor.textContent || "", 320);
        if (!url || !title || title.length < 8 || seen.has(url)) continue;
        seen.add(url);
        results.push({ title, url, snippet: contextText(anchor, title) });
        if (results.length >= 10) break;
      }
    }

    return {
      ok: results.length > 0,
      url: location.href,
      title: document.title,
      collectedAt: new Date().toISOString(),
      results,
      error: results.length ? "" : "WEB_SEARCH_RESULTS_EMPTY",
    };
  }

  async function waitForResults() {
    const deadline = Date.now() + 6_000;
    while (Date.now() < deadline) {
      if (document.querySelector("h3") || document.body?.innerText?.length > 1200) break;
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
    return snapshot();
  }

  try {
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (message?.type !== REQUEST) return;
      waitForResults().then(sendResponse).catch((error) => {
        sendResponse({ ok: false, error: String(error?.message ?? error), results: [] });
      });
      return true;
    });
  } catch {}
})();
