(() => {
  if (globalThis.__IPV2_NARRATIVE_BRIDGE_V1__) return;
  globalThis.__IPV2_NARRATIVE_BRIDGE_V1__ = true;

  const REQUEST = "IPV2_NARRATIVE_COLLECT_V1";
  const RESPONSE = "IPV2_NARRATIVE_CONTEXT_V1";
  const HOVER_TIMEOUT_MS = Number(
    globalThis.__IPV2_NARRATIVE_HOVER_TIMEOUT_MS_FOR_TEST__ ?? 750
  );
  const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
  const TWEET_URL_RE = /^https?:\/\/(?:www\.)?(?:x|twitter)\.com\/([^/?#]+)\/status\/(\d+)/i;
  const X_HOST_RE = /^(?:www\.)?(?:x|twitter)\.com$/i;

  function classifyXUrl(raw) {
    try {
      const url = new URL(String(raw ?? ""));
      if (!X_HOST_RE.test(url.hostname)) return null;
      const path = url.pathname.replace(/\/+$/, "") || "/";
      const tweet = TWEET_URL_RE.exec(url.href);
      if (tweet) return { type: "post", url: url.href, handle: tweet[1], id: tweet[2] };
      const community = path.match(/^\/(?:i\/)?communities\/([^/?#]+)/i);
      if (community) return { type: "community", url: url.href, id: community[1] };
      const parts = path.split("/").filter(Boolean);
      const reserved = new Set([
        "i", "search", "explore", "home", "notifications", "messages",
        "compose", "settings", "hashtag", "intent", "share",
      ]);
      if (parts.length === 1 && !reserved.has(parts[0].toLowerCase())) {
        return { type: "profile", url: url.href, handle: parts[0] };
      }
      return { type: "other", url: url.href };
    } catch {
      return null;
    }
  }

  function text(value) {
    return typeof value === "string" ? value.trim() : "";
  }

  function uniq(values) {
    return [...new Set(values.filter(Boolean))];
  }

  function deepValues(root, wanted, maxDepth = 5) {
    const found = [];
    const queue = [{ value: root, depth: 0 }];
    const seen = new Set();
    while (queue.length) {
      const { value, depth } = queue.shift();
      if (!value || typeof value !== "object" || seen.has(value) || depth > maxDepth) continue;
      seen.add(value);
      for (const [key, child] of Object.entries(value)) {
        if (wanted.has(key) && child != null) found.push(child);
        if (child && typeof child === "object") queue.push({ value: child, depth: depth + 1 });
      }
    }
    return found;
  }

  function firstString(root, keys) {
    for (const value of deepValues(root, new Set(keys))) {
      if (typeof value === "string" && value.trim()) return value.trim();
    }
    return "";
  }

  function firstAddress(root, keys) {
    for (const value of deepValues(root, new Set(keys))) {
      const candidate = String(value ?? "");
      if (BASE58.test(candidate)) return candidate;
    }
    return "";
  }

  function pagePairAddress() {
    return /^\/meme\/([1-9A-HJ-NP-Za-km-z]{32,44})\/?$/i.exec(location.pathname)?.[1] ?? "";
  }

  function domLinks() {
    const links = [...document.links].map((a) => a.href).filter(Boolean);
    const xLinks = links.map(classifyXUrl).filter(Boolean);
    const tweetUrls = uniq(xLinks.filter((item) => item.type === "post").map((item) => item.url));
    const xProfiles = uniq(xLinks.filter((item) => item.type === "profile").map((item) => item.url));
    const xCommunities = uniq(xLinks.filter((item) => item.type === "community").map((item) => item.url));
    const xOther = uniq(xLinks.filter((item) => item.type === "other").map((item) => item.url));
    const xSearch = uniq(links.filter((href) => /^https?:\/\/(?:www\.)?x\.com\/search\?/i.test(href)));
    const pump = uniq(links.filter((href) => /\/\/pump\.fun\/coin\//i.test(href)));
    const solscan = uniq(links.filter((href) => /\/\/solscan\.io\/(?:token|account)\//i.test(href)));
    const excluded = /(?:axiom\.trade|x\.com|twitter\.com|pump\.fun|solscan\.io|discord\.gg\/axiomtrade|docs\.axiom\.trade)/i;
    const websites = uniq(links.filter((href) => /^https?:\/\//i.test(href) && !excluded.test(href)));
    return { tweetUrls, xProfiles, xCommunities, xOther, xSearch, pump, solscan, websites };
  }

  function tweetIdFromUrl(url) {
    const match = TWEET_URL_RE.exec(String(url ?? ""));
    return match ? { handle: match[1], id: match[2] } : null;
  }

  function tokenAddressFromLinks(links) {
    for (const href of links?.pump ?? []) {
      const match = /\/coin\/([1-9A-HJ-NP-Za-km-z]{32,44})(?:[/?#]|$)/i.exec(href);
      if (match) return match[1];
    }
    for (const href of links?.solscan ?? []) {
      const match = /\/token\/([1-9A-HJ-NP-Za-km-z]{32,44})(?:[/?#]|$)/i.exec(href);
      if (match) return match[1];
    }
    return "";
  }

  function tweetRows(raw) {
    if (Array.isArray(raw)) return raw;
    for (const key of ["tweets", "posts", "items", "data", "results"]) {
      if (Array.isArray(raw?.[key])) return raw[key];
    }
    return [];
  }

  function tweetPayload(row) {
    if (row?.tweet && typeof row.tweet === "object") return row.tweet;
    if (row?.post && typeof row.post === "object") return row.post;
    if (row?.data && typeof row.data === "object" && !Array.isArray(row.data)) return row.data;
    return row;
  }

  function tweetId(row) {
    const value = tweetPayload(row);
    return text(value?.tweetId) || text(value?.tweet_id) || text(value?.id_str) ||
      text(value?.id) || text(value?.statusId) || text(value?.postId);
  }

  function tweetBody(row) {
    const value = tweetPayload(row);
    return text(value?.fullText) || text(value?.full_text) || text(value?.tweetText) ||
      text(value?.text) || text(value?.content) || text(value?.body);
  }

  function tweetAuthor(row) {
    const value = tweetPayload(row);
    const a = value?.author ?? value?.userInfo ?? value?.user ?? value?.profile ?? value?.account ?? {};
    return {
      name: text(a?.name) || text(a?.displayName) ||
        text(value?.authorName) || text(value?.userName),
      handle: text(a?.screenName) || text(a?.screen_name) || text(a?.userName) ||
        text(a?.username) || text(a?.handle) || text(value?.authorHandle) || text(value?.username),
      followers: Number(a?.followersCount ?? a?.followers_count ?? a?.followers ??
        value?.followersCount ?? value?.followers ?? 0) || null,
      avatar: text(a?.profileImageUrl) || text(a?.profile_image_url_https) ||
        text(a?.avatarUrl) || text(a?.avatar) || text(a?.profilePicture) ||
        text(a?.profilePictureUrl) || text(value?.authorImage),
      verified: Boolean(a?.verified ?? a?.isVerified ?? a?.blueVerified ??
        value?.verified ?? false),
    };
  }

  function finiteMetric(value) {
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 ? number : null;
  }

  function collectUrls(value, out = [], depth = 0, seen = new Set()) {
    if (depth > 5 || value == null) return out;
    if (typeof value === "string") {
      if (/^https?:\/\//i.test(value)) out.push(value);
      return out;
    }
    if (typeof value !== "object" || seen.has(value)) return out;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const item of value) collectUrls(item, out, depth + 1, seen);
      return out;
    }
    for (const [key, child] of Object.entries(value)) {
      if (/url|link|expanded/i.test(key)) collectUrls(child, out, depth + 1, seen);
      else if (typeof child === "object") collectUrls(child, out, depth + 1, seen);
    }
    return out;
  }

  function normalizeTweet(row, fallbackUrl, source = "axiom_x_tweets") {
    if (!row || typeof row !== "object") return null;
    const value = tweetPayload(row);
    const author = tweetAuthor(value);
    const id = tweetId(value);
    const urls = uniq(collectUrls(value)).filter((url) => !/pbs\.twimg\.com\/profile_images/i.test(url));
    const canonical = id && author.handle
      ? `https://x.com/${author.handle.replace(/^@/, "")}/status/${id}`
      : fallbackUrl || urls.find((url) => TWEET_URL_RE.test(url)) || "";
    return {
      id: id || tweetIdFromUrl(canonical)?.id || "",
      url: canonical,
      text: tweetBody(value),
      author,
      createdAt: text(value?.createdAt) || text(value?.created_at) ||
        text(value?.timestamp) || text(value?.date),
      metrics: {
        likes: finiteMetric(value?.likeCount ?? value?.likes),
        reposts: finiteMetric(value?.retweetCount ?? value?.reposts ?? value?.retweets),
        replies: finiteMetric(value?.replyCount ?? value?.replies),
        quotes: finiteMetric(value?.quoteCount ?? value?.quotes),
        views: finiteMetric(value?.viewCount ?? value?.views),
        bookmarks: finiteMetric(value?.bookmarkCount ?? value?.bookmarks),
      },
      urls,
      media: urls.filter((url) => /(?:pbs\.twimg\.com|video\.twimg\.com|\.png|\.jpe?g|\.webp|\.mp4)(?:\?|$)/i.test(url)),
      quotedTweet: value?.quotedTweet && typeof value.quotedTweet === "object"
        ? (() => {
            const quoted = tweetPayload(value.quotedTweet);
            const quotedAuthor = tweetAuthor(value.quotedTweet);
            const quotedId = tweetId(value.quotedTweet);
            const quotedUrls = uniq(collectUrls(quoted));
            const quotedUrl = quotedId && quotedAuthor.handle
              ? `https://x.com/${quotedAuthor.handle.replace(/^@/, "")}/status/${quotedId}`
              : quotedUrls.find((url) => TWEET_URL_RE.test(url)) || "";
            return {
              id: quotedId,
              url: quotedUrl,
              text: tweetBody(value.quotedTweet),
              author: quotedAuthor,
              createdAt: text(quoted?.createdAt) || text(quoted?.created_at),
              metrics: {
                likes: finiteMetric(quoted?.likeCount ?? quoted?.likes),
                reposts: finiteMetric(quoted?.retweetCount ?? quoted?.reposts ?? quoted?.retweets),
                replies: finiteMetric(quoted?.replyCount ?? quoted?.replies),
                quotes: finiteMetric(quoted?.quoteCount ?? quoted?.quotes),
                views: finiteMetric(quoted?.viewCount ?? quoted?.views),
                bookmarks: finiteMetric(quoted?.bookmarkCount ?? quoted?.bookmarks),
              },
              urls: quotedUrls,
              media: quotedUrls.filter((url) =>
                /(?:pbs\.twimg\.com|video\.twimg\.com|\.png|\.jpe?g|\.webp|\.mp4)(?:\?|$)/i.test(url)
              ),
            };
          })()
        : null,
      _keys: Object.keys(value).slice(0, 80),
      _wrapperKeys: value === row ? [] : Object.keys(row).slice(0, 40),
      source,
    };
  }

  function normalizePair(raw, pairAddress, links) {
    const tokenAddress = firstAddress(raw, ["tokenAddress", "mint", "baseTokenAddress"]);
    const twitter = firstString(raw, ["twitter", "twitterUrl", "x", "xUrl"]);
    const metadataX = classifyXUrl(twitter);
    const domX = links.tweetUrls[0] ? classifyXUrl(links.tweetUrls[0]) :
      links.xCommunities[0] ? classifyXUrl(links.xCommunities[0]) :
      links.xProfiles[0] ? classifyXUrl(links.xProfiles[0]) : null;
    // A concrete status post is stronger narrative evidence than a generic profile/community URL.
    // This matters when Axiom metadata points at a profile while the mounted coin header exposes
    // the actual attached source post.
    const xSource = [metadataX, domX].find((item) => item?.type === "post") ||
      metadataX || domX;
    const website = firstString(raw, ["website", "websiteUrl", "site"]);
    const telegram = firstString(raw, ["telegram", "telegramUrl"]);
    const discord = firstString(raw, ["discord", "discordUrl"]);
    const name = firstString(raw, ["tokenName", "name"]);
    const ticker = firstString(raw, ["tokenTicker", "ticker", "symbol"]);
    const image = firstString(raw, ["tokenImage", "image", "imageUrl"]);
    const tokenUri = firstString(raw, ["tokenUri", "uri", "metadataUri"]);
    const description = firstString(raw, ["description", "tokenDescription", "bio"]);
    const deployer = firstAddress(raw, [
      "tokenDeployerAddress", "deployerAddress", "pumpDeployerAddress",
      "creatorAddress", "creator", "devAddress",
    ]);
    return {
      pairAddress,
      tokenAddress,
      name,
      ticker,
      image,
      tokenUri,
      description,
      deployerAddress: deployer,
      website: website || links.websites[0] || "",
      twitter: twitter || xSource?.url || "",
      xSource: xSource ? {
        type: xSource.type,
        url: xSource.url,
        handle: xSource.handle || "",
        id: xSource.id || "",
      } : null,
      telegram,
      discord,
      attachedTweetUrl: xSource?.type === "post" ? xSource.url : "",
      xProfileUrl: xSource?.type === "profile" ? xSource.url : "",
      xCommunityUrl: xSource?.type === "community" ? xSource.url : "",
      links,
      rawKeys: raw && typeof raw === "object" ? Object.keys(raw).slice(0, 100) : [],
    };
  }

  function followerCount(value) {
    const match = String(value ?? "").match(/([\d.,]+)\s*([KMB])?\s+followers/i);
    if (!match) return null;
    const number = Number(match[1].replace(/,/g, ""));
    if (!Number.isFinite(number)) return null;
    const scale = match[2]?.toUpperCase() === "K" ? 1e3 :
      match[2]?.toUpperCase() === "M" ? 1e6 :
      match[2]?.toUpperCase() === "B" ? 1e9 : 1;
    return Math.round(number * scale);
  }

  function popupRootFromReadMore(readMore) {
    if (!readMore) return null;
    let fallback = null;
    let node = readMore;
    for (let depth = 0; depth < 10 && node; depth += 1, node = node.parentElement) {
      const body = (node.innerText || node.textContent || "").trim();
      if (body.length < 80 || !body.includes("Read more on X")) continue;
      const xLinks = [...node.querySelectorAll("a[href]")].filter((a) =>
        /^https?:\/\/(?:www\.)?x\.com\//i.test(a.href)
      );
      if (xLinks.length < 1) continue;
      fallback ??= node;
      const rect = node.getBoundingClientRect();
      if (rect.width >= 240 && rect.width <= 520 && rect.height >= 160) return node;
    }
    return fallback;
  }

  function parseTweetPopup(root, fallbackUrl) {
    if (!root) return null;
    const fullText = (root.innerText || root.textContent || "").trim();
    const profileLinks = [...root.querySelectorAll("a[href]")].filter((a) => {
      try {
        const url = new URL(a.href, location.href);
        return /^(?:www\.)?x\.com$/i.test(url.hostname) &&
          !/\/status\//i.test(url.pathname) && !/\/search/i.test(url.pathname);
      } catch { return false; }
    });
    const profileUrl = profileLinks[0]?.href || "";
    const profile = (() => {
      try { return new URL(profileUrl); } catch { return null; }
    })();
    const profileTexts = profileLinks.map((a) => (a.textContent || "").trim()).filter(Boolean);
    const pathHandle = profile?.pathname?.split("/").filter(Boolean)[0] || "";
    const handle = profileTexts.find((value) => value.startsWith("@"))?.replace(/^@/, "") ||
      pathHandle;
    const name = profileTexts.find((value) => value && !value.startsWith("@")) || handle;

    const candidates = [...root.querySelectorAll("span,p,div")].filter((element) => {
      const value = (element.textContent || "").trim();
      if (value.length < 12) return false;
      const size = window.getComputedStyle(element).fontSize;
      return size === "18px" || String(element.className || "").includes("text-[18px]");
    });
    const mainText = candidates
      .map((element) => (element.innerText || element.textContent || "").trim())
      .filter((value) => value && value !== fullText)
      .sort((a, b) => b.length - a.length)[0] || "";

    const timestamp = fullText.match(/\b\d{1,2}:\d{2}\s*(?:AM|PM),\s*[A-Z][a-z]{2}\s+\d{1,2},\s+\d{4}\b/)?.[0] || "";
    const links = uniq([...root.querySelectorAll("a[href]")].map((a) => {
      try { return new URL(a.getAttribute("href"), location.href).href; }
      catch { return a.href || ""; }
    }));
    const images = [...root.querySelectorAll("img[src]")].map((img) => ({
      src: img.currentSrc || img.src || "",
      alt: img.alt || "",
    }));
    const avatar = images.find((image) => /pbs\.twimg\.com\/profile_images/i.test(image.src))?.src || "";
    const media = uniq(images.map((image) => image.src).filter((src) =>
      src && !/pbs\.twimg\.com\/profile_images/i.test(src)
    ));
    const target = tweetIdFromUrl(fallbackUrl);
    return {
      id: target?.id || "",
      url: fallbackUrl || "",
      text: mainText,
      author: {
        name,
        handle,
        followers: followerCount(fullText),
        avatar,
        verified: Boolean(root.querySelector(".icon-verified-badge")),
      },
      createdAt: timestamp,
      urls: links,
      media,
      rawPopupText: fullText,
      source: "axiom_hover",
    };
  }

  async function collectHoverTweet(url) {
    const started = performance.now();
    if (!TWEET_URL_RE.test(String(url ?? ""))) {
      return { tweet: null, ms: 0, error: null };
    }
    const links = [...document.links].filter((a) => a.href === url);
    const trigger = links.find((a) => a.getBoundingClientRect().width > 0) || links[0];
    if (!trigger) return { tweet: null, ms: 0, error: "TWEET_TRIGGER_MISSING" };

    const dispatchHoverEvent = (type) => {
      try {
        const PointerCtor = window.PointerEvent;
        const MouseCtor = window.MouseEvent;
        const EventCtor = type.startsWith("pointer") && typeof PointerCtor === "function"
          ? PointerCtor
          : typeof MouseCtor === "function" ? MouseCtor : window.Event;
        if (typeof EventCtor !== "function") return;
        trigger.dispatchEvent(new EventCtor(type, { bubbles: true, view: window }));
      } catch {}
    };
    for (const type of ["pointerover", "pointerenter", "mouseover", "mouseenter"]) {
      dispatchHoverEvent(type);
    }

    let root = null;
    const deadline = performance.now() + Math.max(0, HOVER_TIMEOUT_MS);
    while (performance.now() < deadline && !root) {
      const readMore = [...document.querySelectorAll("a,button")].find((element) =>
        (element.textContent || "").includes("Read more on X")
      );
      root = popupRootFromReadMore(readMore);
      if (!root) await new Promise((resolve) => setTimeout(resolve, 20));
    }

    const tweet = parseTweetPopup(root, url);
    for (const type of ["mouseout", "mouseleave", "pointerout", "pointerleave"]) {
      dispatchHoverEvent(type);
    }
    return {
      tweet,
      ms: Math.round(performance.now() - started),
      error: tweet ? null : "TWEET_POPUP_MISSING",
    };
  }

  async function withTimeout(promise, ms, label) {
    let timer;
    try {
      return await Promise.race([
        promise,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error(label || "TIMEOUT")), ms);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  function apiBase() {
    const direct = text(globalThis.__BOOTSTRAP__?.apiUrl);
    if (direct) return direct.replace(/\/$/, "");
    const resource = performance.getEntriesByType("resource")
      .map((entry) => String(entry.name ?? ""))
      .find((url) => /\/pair-info\?/i.test(url));
    if (resource) {
      try { return new URL(resource).origin; } catch {}
    }
    return "";
  }

  async function apiGet(path, params, signal) {
    const base = apiBase();
    if (!base) throw new Error("AXIOM_API_BASE_MISSING");
    const url = new URL(path, base);
    for (const [key, value] of Object.entries(params ?? {})) {
      if (value == null || value === "") continue;
      url.searchParams.set(key, String(value));
    }
    if (!url.searchParams.has("v")) url.searchParams.set("v", "2");
    const response = await fetch(url, {
      credentials: "include",
      headers: { Accept: "application/json" },
      signal,
    });
    if (!response.ok) {
      const error = new Error(`AXIOM_HTTP_${response.status}`);
      error.status = response.status;
      throw error;
    }
    return response.json();
  }

  function tweetApiUrl(tweetUrl) {
    const target = tweetIdFromUrl(tweetUrl);
    if (!target) return "";
    const existing = performance.getEntriesByType("resource")
      .map((entry) => String(entry.name ?? ""))
      .find((url) => /\/wo\/tweet-by-tweet-id-v2\?/i.test(url));
    let base = "https://api.axiom.trade";
    if (existing) {
      try { base = new URL(existing).origin; } catch {}
    }
    const url = new URL("/wo/tweet-by-tweet-id-v2", base);
    url.searchParams.set("tweetId", target.id);
    url.searchParams.set("lang", "en");
    url.searchParams.set("v", "2");
    return url.href;
  }

  async function fetchExactTweet(tweetUrl) {
    const url = tweetApiUrl(tweetUrl);
    if (!url) return { tweet: null, ms: 0, error: null };
    const started = performance.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1800);
    try {
      const response = await fetch(url, {
        credentials: "include",
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`AXIOM_TWEET_HTTP_${response.status}`);
      const raw = await response.json();
      const tweet = normalizeTweet(raw, tweetUrl, "axiom_exact_tweet");
      return {
        tweet: tweet?.text ? tweet : null,
        ms: Math.round(performance.now() - started),
        error: tweet?.text ? null : "EXACT_TWEET_EMPTY",
      };
    } catch (error) {
      return {
        tweet: null,
        ms: Math.round(performance.now() - started),
        error: String(error?.message ?? error),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async function fetchXTweets(tokenAddress) {
    if (!BASE58.test(String(tokenAddress ?? ""))) return { raw: null, ms: 0, error: null };
    const started = performance.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2200);
    try {
      const raw = await apiGet("/x-tweets", {
        tokenAddress,
        limit: 50,
        all: 1,
      }, controller.signal);
      return { raw, ms: Math.round(performance.now() - started), error: null };
    } catch (error) {
      return { raw: null, ms: Math.round(performance.now() - started),
        error: String(error?.message ?? error) };
    } finally {
      clearTimeout(timer);
    }
  }

  async function bootstrapPair(pairAddress) {
    const boot = globalThis.__BOOTSTRAP__?.solPairInfo;
    if (boot?.pairAddress === pairAddress && boot?.response) {
      const value = await withTimeout(Promise.resolve(boot.response), 1200, "PAIR_BOOTSTRAP_TIMEOUT");
      if (value) return { value, source: "bootstrap" };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1800);
    try {
      const value = await apiGet("/pair-info", { pairAddress }, controller.signal);
      return { value, source: "api" };
    } finally {
      clearTimeout(timer);
    }
  }

  async function collect() {
    const started = performance.now();
    const pairAddress = pagePairAddress();
    if (!pairAddress) throw new Error("NOT_AXIOM_COIN_PAGE");
    const links = domLinks();
    const timings = {};
    const errors = [];
    const earlyTokenAddress = tokenAddressFromLinks(links);
    const earlyTweetsPromise = earlyTokenAddress
      ? fetchXTweets(earlyTokenAddress)
      : Promise.resolve({ raw: null, ms: 0, error: null });
    const attachedTweetUrl = links.tweetUrls[0] || "";
    const exactTweetPromise = fetchExactTweet(attachedTweetUrl);

    const pairStarted = performance.now();
    let pairRaw = null;
    let pairSource = "none";
    try {
      const pair = await bootstrapPair(pairAddress);
      pairRaw = pair.value;
      pairSource = pair.source;
    } catch (error) {
      errors.push(`pair:${error?.message ?? error}`);
    }
    timings.pairMs = Math.round(performance.now() - pairStarted);

    let token = normalizePair(pairRaw, pairAddress, links);

    if ((!token.tokenAddress || !token.name || !token.image ||
        (!token.website && !token.twitter && !token.telegram && !token.discord)) && token.tokenAddress) {
      const infoStarted = performance.now();
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 1800);
        try {
          const infoRaw = await apiGet("/token-info-v2", { tokenAddress: token.tokenAddress }, controller.signal);
          const enriched = normalizePair(infoRaw, pairAddress, links);
          token = {
            ...token,
            ...Object.fromEntries(Object.entries(enriched).filter(([, value]) =>
              value != null && value !== "" && !(Array.isArray(value) && !value.length)
            )),
          };
        } finally {
          clearTimeout(timer);
        }
      } catch (error) {
        errors.push(`tokenInfo:${error?.message ?? error}`);
      }
      timings.tokenInfoMs = Math.round(performance.now() - infoStarted);
    }

    let tweetsRaw = null;
    let attachedTweet = null;
    let tweetResult;
    if (earlyTokenAddress && earlyTokenAddress === token.tokenAddress) {
      tweetResult = await earlyTweetsPromise;
    } else if (token.tokenAddress) {
      await earlyTweetsPromise;
      tweetResult = await fetchXTweets(token.tokenAddress);
    } else {
      tweetResult = await earlyTweetsPromise;
    }
    tweetsRaw = tweetResult?.raw ?? null;
    timings.xTweetsMs = Number(tweetResult?.ms ?? 0);
    if (tweetResult?.error) errors.push(`xTweets:${tweetResult.error}`);

    const rows = tweetRows(tweetsRaw);
    const target = tweetIdFromUrl(token.attachedTweetUrl);
    let tweetRow = target ? rows.find((row) => tweetId(row) === target.id) : null;
    if (!tweetRow && target) {
      tweetRow = rows.find((row) => {
        const urls = collectUrls(row);
        return urls.some((url) => String(url).includes(target.id));
      });
    }
    const apiAttachedTweet = normalizeTweet(tweetRow, token.attachedTweetUrl);
    const exactResult = await exactTweetPromise;
    timings.exactTweetMs = Number(exactResult?.ms ?? 0);

    let hoverResult = { tweet: null, ms: 0, error: null };
    if (!exactResult?.tweet && !apiAttachedTweet && token.attachedTweetUrl) {
      hoverResult = await collectHoverTweet(token.attachedTweetUrl);
    }

    attachedTweet = exactResult?.tweet || apiAttachedTweet || hoverResult?.tweet || null;
    timings.sourceTweetMs = Number(hoverResult?.ms ?? 0);
    if (!attachedTweet) {
      const reasons = [exactResult?.error, hoverResult?.error].filter(Boolean).join("|");
      if (reasons) errors.push(`sourceTweet:${reasons}`);
    }

    timings.totalMs = Math.round(performance.now() - started);
    return {
      version: 1,
      collectedAt: new Date().toISOString(),
      pageUrl: location.href,
      pairSource,
      token,
      attachedTweet,
      xTweets: {
        count: rows.length,
        matched: Boolean(tweetRow),
        discussion: rows.slice(0, 20).map((row) =>
          normalizeTweet(row, "", "axiom_x_tweets")
        ).filter(Boolean),
        sampleKeys: rows.slice(0, 3).map((row) => ({
          wrapper: Object.keys(row ?? {}).slice(0, 40),
          tweet: Object.keys(tweetPayload(row) ?? {}).slice(0, 80),
        })),
      },
      timings,
      errors,
    };
  }

  addEventListener("message", (event) => {
    if (event.source !== window || event.origin !== location.origin) return;
    const message = event.data;
    if (!message || message.type !== REQUEST) return;
    const requestId = String(message.requestId ?? "");
    if (!/^[a-z0-9:_-]{1,96}$/i.test(requestId)) return;
    collect().then((context) => {
      globalThis.__IPV2_NARRATIVE_LAST__ = context;
      window.postMessage({ type: RESPONSE, requestId, ok: true, context }, location.origin);
    }).catch((error) => {
      const failure = { type: RESPONSE, requestId, ok: false,
        error: String(error?.message ?? error ?? "NARRATIVE_COLLECT_FAILED") };
      globalThis.__IPV2_NARRATIVE_LAST__ = failure;
      window.postMessage(failure, location.origin);
    });
  });
})();
