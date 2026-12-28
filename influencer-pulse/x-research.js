(() => {
  if (globalThis.__IPV2_X_RESEARCH_READER__) return;
  globalThis.__IPV2_X_RESEARCH_READER__ = true;

  const REQUEST = "PULSE_NARRATIVE_X_SNAPSHOT";
  const X_HOST_RE = /^(?:www\.)?(?:x|twitter)\.com$/i;

  function clean(value, max = 4000) {
    const text = String(value ?? "").replace(/\u00a0/g, " ").replace(/[ \t]+/g, " ")
      .replace(/\n{3,}/g, "\n\n").trim();
    return text.length > max ? text.slice(0, max) + "…" : text;
  }

  function classify() {
    const path = location.pathname.replace(/\/+$/, "") || "/";
    const post = path.match(/^\/([^/]+)\/status\/(\d+)/i);
    if (post) return { type: "post", handle: post[1], id: post[2] };
    const community = path.match(/^\/(?:i\/)?communities\/([^/?#]+)/i);
    if (community) return { type: "community", id: community[1] };
    const parts = path.split("/").filter(Boolean);
    if (parts.length === 1 && !["home","explore","search","notifications","messages","i"].includes(parts[0].toLowerCase())) {
      return { type: "profile", handle: parts[0] };
    }
    return { type: "other" };
  }

  function statusUrl(article) {
    const href = [...article.querySelectorAll("a[href]")].map((a) => a.href)
      .find((url) => /\/status\/\d+/i.test(url) && !/\/analytics(?:[?#]|$)/i.test(url));
    return href || "";
  }

  function articleSnapshot(article) {
    const text = clean(article.innerText || article.textContent || "", 2400);
    const time = article.querySelector("time")?.getAttribute("datetime") || "";
    const links = [...new Set([...article.querySelectorAll("a[href]")].map((a) => a.href)
      .filter((url) => /^https?:/i.test(url)))].slice(0, 12);
    const images = [...new Set([...article.querySelectorAll("img[src]")].map((img) => img.currentSrc || img.src)
      .filter(Boolean))].filter((url) => !/profile_images/i.test(url)).slice(0, 4);
    return { url: statusUrl(article), text, createdAt: time, links, images };
  }

  function profileSnapshot() {
    const nameBox = document.querySelector('[data-testid="UserName"]');
    const description = document.querySelector('[data-testid="UserDescription"]');
    const nameText = clean(nameBox?.innerText || nameBox?.textContent || "", 500);
    const lines = nameText.split("\n").map((x) => x.trim()).filter(Boolean);
    const handle = lines.find((x) => x.startsWith("@"))?.replace(/^@/, "") ||
      classify().handle || "";
    const name = lines.find((x) => !x.startsWith("@")) || "";
    const followersLink = [...document.querySelectorAll('a[href]')].find((a) =>
      /\/(?:verified_)?followers(?:[?#]|$)/i.test(a.getAttribute("href") || "")
    );
    const followingLink = [...document.querySelectorAll('a[href]')].find((a) =>
      /\/following(?:[?#]|$)/i.test(a.getAttribute("href") || "")
    );
    const headerNode = nameBox?.parentElement?.parentElement?.parentElement;
    const headerRegion = clean((headerNode?.innerText || headerNode?.textContent || ""), 1800);
    const externalLinks = [...new Set([...document.querySelectorAll('a[href]')]
      .map((a) => a.href)
      .filter((url) => {
        try {
          const u = new URL(url);
          return !X_HOST_RE.test(u.hostname) && /^https?:$/i.test(u.protocol);
        } catch { return false; }
      }))].slice(0, 12);
    return {
      name,
      handle,
      bio: clean(description?.innerText || description?.textContent || "", 1000),
      followersText: clean(followersLink?.innerText || followersLink?.textContent || "", 120),
      followingText: clean(followingLink?.innerText || followingLink?.textContent || "", 120),
      headerText: headerRegion,
      externalLinks,
    };
  }

  function communitySnapshot() {
    const body = clean(document.body?.innerText || "", 6500);
    const firstArticle = document.querySelector("article");
    let intro = body;
    if (firstArticle) {
      const articleText = clean(firstArticle.innerText || "", 500);
      const pos = articleText ? body.indexOf(articleText.slice(0, Math.min(120, articleText.length))) : -1;
      if (pos > 0) intro = body.slice(0, pos);
    }
    return { headerText: clean(intro, 2800) };
  }

  function snapshot() {
    const kind = classify();
    const articles = [...document.querySelectorAll("article")].slice(0, 8)
      .map(articleSnapshot).filter((row) => row.text);
    const result = {
      ok: true,
      url: location.href,
      title: document.title,
      kind,
      collectedAt: new Date().toISOString(),
      articles,
    };
    if (kind.type === "profile") result.profile = profileSnapshot();
    if (kind.type === "community") result.community = communitySnapshot();
    if (kind.type === "post") result.post = articles[0] || null;
    return result;
  }

  async function waitForUsefulContent() {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const kind = classify();
      const hasArticle = Boolean(document.querySelector("article"));
      const hasProfile = Boolean(document.querySelector('[data-testid="UserName"]'));
      const bodyLen = (document.body?.innerText || "").length;
      if (hasArticle || hasProfile || (kind.type === "community" && bodyLen > 800)) break;
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
    return snapshot();
  }

  try {
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (message?.type !== REQUEST) return;
      waitForUsefulContent().then(sendResponse).catch((error) => {
        sendResponse({ ok: false, error: String(error?.message ?? error) });
      });
      return true;
    });
  } catch {}
})();
