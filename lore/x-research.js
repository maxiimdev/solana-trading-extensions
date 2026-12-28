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
    const focused=article.querySelector("time")?.closest("a[href]")?.href;
    const href = focused || [...article.querySelectorAll("a[href]")].map((a) => a.href)
      .find((url) => /\/status\/\d+/i.test(url) && !/\/analytics(?:[?#]|$)/i.test(url));
    return href || "";
  }

  function articleSnapshot(article) {
    const text = clean(article.innerText || article.textContent || "", 2400);
    // The focused source-post text does not include the X UI, reactions or replies.
    const textNode=article.querySelector('[data-testid="tweetText"]') ||
      article.querySelector('[dir="auto"].whitespace-pre-wrap');
    const tweetText = clean(textNode?.innerText || textNode?.textContent || "", 32000);
    let time = article.querySelector("time")?.getAttribute("datetime") || "";
    let createdAtBasis=time?"visible_time":"unknown";
    const links = [...new Set([...article.querySelectorAll("a[href]")].map((a) => a.href)
      .filter((url) => /^https?:/i.test(url)))].slice(0, 12);
    const images = [...new Set([...article.querySelectorAll("img[src]")].map((img) => img.currentSrc || img.src)
      .filter(Boolean))].filter((url) => !/profile_images/i.test(url)).slice(0, 4);
    const url=statusUrl(article);
    let handle="";try{handle=new URL(url).pathname.split("/")[1];}catch{}
    if(!time){
      const id=url.match(/\/status\/(\d+)/)?.[1];
      if(id){try{const ms=Number((BigInt(id)>>22n)+1288834974657n);
        if(ms>1288834974657&&ms<=Date.now()+60000){time=new Date(ms).toISOString();createdAtBasis="x_snowflake_id";}}catch{}}
    }
    const number=value=>{
      const m=String(value||"").replace(/,/g,"").match(/(\d+(?:\.\d+)?)\s*([KMB])?/i);
      return m?Math.round(Number(m[1])*({k:1e3,m:1e6,b:1e9}[m[2]?.toLowerCase()]||1)):null;
    };
    const metric=id=>{
      const n=article.querySelector(`[data-testid="${id}"]`) ||
        article.querySelector(`[data-engagement-action="${id}"] [aria-label]`);
      return n?number(n.getAttribute("aria-label")||n.innerText||n.textContent):null;
    };
    const view=article.querySelector('a[href$="/analytics"]');
    const engagement=article.querySelector('[role="group"][aria-label]')?.getAttribute("aria-label")||"";
    const exactViews=engagement.match(/([\d][\d,. ]*)\s*(?:views|просмотр)/i)?.[1];
    const social=article.querySelector('[data-testid="socialContext"]');
    return {url,text,tweetText,createdAt:time,createdAtBasis,links,images,author:{handle},
      metrics:{likes:metric("like"),reposts:metric("retweet"),replies:metric("reply"),
        views:exactViews?number(exactViews):view?number(view.innerText||view.textContent):null,quotes:null},
      pinned:/pinned|закреп/i.test(social?.textContent||"")||Boolean(article.querySelector('[data-icon="icon-pin-fill"]')),
      truncated:Boolean(article.querySelector('[data-testid="tweet-text-show-more-link"]')),
      videos:[...article.querySelectorAll("video")].map(v=>({poster:v.poster||"",
        src:/^https:\/\//.test(v.currentSrc)?v.currentSrc:""})).slice(0,2)};
  }

  function profileSnapshot() {
    const nameBox = document.querySelector('[data-testid="UserName"]') || document.querySelector("main h1");
    let region=nameBox;
    for(let i=0;i<5&&region&&!region.querySelector('a[href$="/about"]');i++)region=region.parentElement;
    if(region?.querySelector("article"))region=null;
    const description = document.querySelector('[data-testid="UserDescription"]') ||
      region?.querySelector('[dir="auto"].whitespace-pre-wrap');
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
    const headerNode = region || nameBox?.parentElement?.parentElement?.parentElement;
    const headerRegion = clean((headerNode?.innerText || headerNode?.textContent || ""), 1800);
    const externalLinks = [...new Set([...(region||document).querySelectorAll(region?'a[href]':'[data-testid="UserUrl"] a[href],a[data-testid="UserUrl"], [data-testid="UserDescription"] a[href]')]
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
      joinedAt:clean((document.querySelector('[data-testid="UserJoinDate"]')||region?.querySelector('a[href$="/about"]'))?.textContent||"",120),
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
      ok: Boolean(articles.length || (kind.type === "profile" && document.querySelector('[data-testid="UserDescription"],main h1')) ||
        (kind.type === "community" && document.querySelector("h1"))),
      url: location.href,
      title: document.title,
      kind,
      collectedAt: new Date().toISOString(),
      articles,
    };
    if (kind.type === "profile") result.profile = profileSnapshot();
    if (kind.type === "community") result.community = communitySnapshot();
    if (kind.type === "post") result.post = articles.find(p=>p.url.includes(`/status/${kind.id}`)) || null;
    if (!result.ok) result.error="X_PUBLIC_CONTENT_UNAVAILABLE_OR_LOGIN_REQUIRED";
    result.coverage={posts:articles.length,followersList:false,replies:"visible only",quotes:"visible only",
      media:"URLs/posters only; video frames not inspected"};
    return result;
  }

  async function waitForUsefulContent() {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const kind = classify();
      const hasArticle = Boolean(document.querySelector("article"));
      const hasProfile = Boolean(document.querySelector('[data-testid="UserName"]'));
      const bodyLen = (document.body?.innerText || "").length;
      if (hasArticle || (hasProfile && kind.type!=="profile") || (kind.type === "community" && bodyLen > 800)) break;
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
