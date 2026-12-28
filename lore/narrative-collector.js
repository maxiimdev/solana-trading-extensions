(() => {
  if (globalThis.__IPV2_NARRATIVE_COLLECTOR_CLIENT__) return;

  const REQUEST = "IPV2_NARRATIVE_COLLECT_V1";
  const RESPONSE = "IPV2_NARRATIVE_CONTEXT_V1";
  const CACHE_TTL_MS = 15_000;
  const BRIDGE_TIMEOUT_MS = 9_000;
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
  const briefInFlight = new Map();
  const briefLast = new Map();
  const externalSourceInFlight = new Map();
  // A fresh opaque ID avoids blind response guessing by unrelated scripts.
  // Page-world data is STILL untrusted: the ID is not an authentication token.
  function bridgeRequestId() {
    const bytes = new Uint8Array(16);
    if (typeof window.crypto?.getRandomValues !== "function") return "";
    window.crypto.getRandomValues(bytes);
    return "nar:" + Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
  }

  function pageKey() {
    const current = globalThis.__NARRATIVE_PLATFORM_CONTEXT__?.current();
    if (current?.key) return current.key;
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
    const requestId = bridgeRequestId();
    if (!requestId) return Promise.resolve({ok:false,error:"BRIDGE_RANDOM_UNAVAILABLE"});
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

  async function collectRawNarrativeContext(options = {}) {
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
        if (pageKey() !== key) return { ok: false, error: "NARRATIVE_ROUTE_CHANGED", cached: false };
        // MAIN-world page messages can be forged. Validate identity, payload
        // structure and current URL before any analysis reaches the background.
        const payload=response.context;
        if (!payload || typeof payload!=="object" || Array.isArray(payload) ||
            !payload.token || typeof payload.token!=="object" || Array.isArray(payload.token))
          return {ok:false,error:"NARRATIVE_BRIDGE_INVALID_CONTEXT",cached:false};
        let serialized;
        try { serialized=JSON.stringify(payload); } catch {}
        if (!serialized || serialized.length>180_000)
          return {ok:false,error:"NARRATIVE_BRIDGE_OVERSIZE",cached:false};
        const route=globalThis.__NARRATIVE_PLATFORM_CONTEXT__?.current?.();
        if (route && route.key!==key)
          return {ok:false,error:"NARRATIVE_ROUTE_CHANGED",cached:false};
        if (payload.pageUrl) {
          let samePage=false;
          try {
            const u=new URL(String(payload.pageUrl));
            const current=new URL(location.href);
            samePage=u.origin===current.origin &&
              (route ? globalThis.__NARRATIVE_PLATFORM_CONTEXT__?.current?.(u.href)?.key===key
                : u.pathname===current.pathname);
          } catch {}
          if (!samePage) return {ok:false,error:"NARRATIVE_BRIDGE_PAGE_MISMATCH",cached:false};
        }
        const data={...payload};
        // Source of truth for chain/platform and addresses is the validated
        // terminal route, not the mutable post/name/metadata.
        if(route?.key===key){
          data.chain=route.chain;
          data.platform=route.platform;
          data.token={...data.token};
          const field = route.tokenAddress ? "tokenAddress" : "pairAddress";
          const expected = route.tokenAddress || route.marketAddress;
          if (route.marketAddress && data.token.pairAddress) {
            const actualPair=String(data.token.pairAddress);
            const compare=v=>/^0x/i.test(route.marketAddress)?v.toLowerCase():v;
            if(compare(actualPair)!==compare(String(route.marketAddress)))
              return {ok:false,error:"NARRATIVE_ROUTE_MISMATCH",cached:false};
          }
          if (expected) {
            const actual = data.token[field];
            const normalize = value => /^0x/i.test(expected) ? String(value).toLowerCase() : String(value);
            if (actual && normalize(actual) !== normalize(expected))
              return { ok: false, error: "NARRATIVE_ROUTE_MISMATCH", cached: false };
            data.token[field] = expected;
          }
        }
        if (!route && data.token.pairAddress && location.hostname==="axiom.trade" &&
            String(data.token.pairAddress)!==key)
          return {ok:false,error:"NARRATIVE_ROUTE_MISMATCH",cached:false};
        cache.set(key, {
          context: data,
          expiresAtMs: Date.now() + CACHE_TTL_MS,
        });
        pruneCache();
        return { ok: true, cached: false, context: data };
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

  function externalSourceUrl(context) {
    if (!context || (context.platform === "axiom" && (!context.chain || context.chain === "solana")) ||
        context.attachedTweet?.text) return "";
    const url = String(context.token?.attachedTweetUrl || context.token?.xProfileUrl || "").trim();
    try {
      const u = new URL(url);
      if (u.protocol !== "https:" || !/^(?:www\.)?(?:x|twitter)\.com$/i.test(u.hostname)) return "";
      const path = u.pathname;
      if (/^\/[\w.-]+\/status\/\d+/.test(path) || /^\/[a-zA-Z0-9_]+\/?$/.test(path)) return u.href;
    } catch {}
    return "";
  }

  async function enrichExternalSource(key, context, options = {}) {
    const url = externalSourceUrl(context);
    if (!url) return context;
    const previous = externalSourceInFlight.get(key);
    if (previous) return previous;
    // Only run this on an explicit analysis request / hover, never on passive page prefetch.
    const job = (async () => {
      context.sourceResearchAttempted = true;
      let response;
      try {
        response = await chrome.runtime.sendMessage({
          type: "PULSE_NARRATIVE_X_RESEARCH",
          url,
          force: options.force === true,
        });
      } catch (error) {
        context.errors ||= [];
        context.errors.push("X_SOURCE_FETCH_FAILED");
        return context;
      }
      const snapshot = response?.ok ? response.snapshot : null;
      if (!snapshot) {
        context.errors ||= [];
        context.errors.push("X_SOURCE_UNAVAILABLE");
        return context;
      }
      const statusMatch = /^\/([a-zA-Z0-9_]+)\/status\/(\d+)/.exec(new URL(url).pathname);
      if (statusMatch) {
        const id = statusMatch[2];
        const articles = Array.isArray(snapshot.articles) ? snapshot.articles : [];
        const exact = articles.find((row) => {
          try { return new URL(row.url).pathname.match(/\/status\/(\d+)/)?.[1] === id; }
          catch { return false; }
        });
        const text = String(exact?.tweetText || "").trim().slice(0, 2600);
        if (text) {
          context.attachedTweet = {
            id, url, text,
            createdAt: exact?.createdAt || "",
            author: { handle: statusMatch[1] },
            urls: Array.isArray(exact?.links) ? exact.links : [],
            media: Array.isArray(exact?.images) ? exact.images : [],
            source: "x_visible_post",
          };
        } else {
          context.errors ||= [];
          context.errors.push("EXACT_X_POST_TEXT_UNAVAILABLE");
        }
      } else {
        const profile = snapshot.profile;
        if (profile) {
          const bio = String(profile.bio || "").trim().slice(0, 850);
          if (bio && !context.token.description) context.token.description = `X @${profile.handle || ""}: ${bio}`;
          const articles = Array.isArray(snapshot.articles) ? snapshot.articles.slice(0, 3) : [];
          context.xTweets ||= { count: 0, matched: false, discussion: [] };
          context.xTweets.discussion = articles.map((row) => ({
            text: String(row.tweetText || "").slice(0, 1200),
            url: row.url,
            author: { handle: profile.handle || "" },
            createdAt: row.createdAt || "",
          })).filter((row) => row.text);
          context.xTweets.count = context.xTweets.discussion.length;
        }
      }
      cache.set(key, { context, expiresAtMs: Date.now() + CACHE_TTL_MS });
      return context;
    })().finally(() => {
      if (externalSourceInFlight.get(key) === job) externalSourceInFlight.delete(key);
    });
    externalSourceInFlight.set(key, job);
    return job;
  }

  async function collectNarrativeContext(options = {}) {
    const result = await collectRawNarrativeContext(options);
    if (!options.includeSource || !result?.ok || !result.context) return result;
    const key = pageKey();
    if (!key) return result;
    result.context = await enrichExternalSource(key, result.context, options);
    return result;
  }

  const SUPPORTED_LANGUAGES=new Set("en ru es fr de pt it zh ja ko vi tr id hi ar uk pl".split(" "));
  const outputLanguage=(value,fallback="en")=>{
    const code=String(value||"").toLowerCase().replace("_","-").split("-")[0];
    return SUPPORTED_LANGUAGES.has(code)?code:fallback;
  };

  async function runTranslation(options = {}) {
    const key = pageKey();
    if (!key) return { ok: false, error: "NOT_AXIOM_COIN_PAGE", cached: false };
    const language = outputLanguage(options.language,"ru");
    const identity = JSON.stringify([key, language]);

    if (!options.force) {
      const running = translationInFlight.get(identity);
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

      if(options.source){
        const s=options.source;
        if(s.complete===false)return {ok:false,error:"SOURCE_POST_INCOMPLETE"};
        collected.context={...collected.context,attachedTweet:{url:s.url,id:s.id,
          text:s.fullText||s.text,author:{handle:s.author||""},createdAt:s.createdAt}};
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
          context: publicContext(collected.context),
          language,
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
      if (translationInFlight.get(identity) === promise) translationInFlight.delete(identity);
    });

    if (!options.force) translationInFlight.set(identity, promise);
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
          context: publicContext(collected.context),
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

  function publicContext(context) {
    const token=context?.token||{};
    const clean={platform:context.platform,chain:context.chain,token:{},
      attachedTweet:context.attachedTweet||null,xTweets:context.xTweets||null};
    for(const field of ["name","ticker","tokenAddress","pairAddress","description","website","twitter",
      "xProfileUrl","xCommunityUrl","attachedTweetUrl","xSource","image"])
      if(token[field]!=null)clean.token[field]=token[field];
    return clean;
  }

  // Default trader path: one bounded source/profile read, one model answer.
  // The older multi-step Research Engine remains callable for explicit chat
  // work but is NOT automatically triggered by opening a coin.
  const compactInFlight=new Map(),compactLast=new Map();
  function compactVerificationQuery(context) {
    const post=String(context?.attachedTweet?.text||"");
    const token=context?.token||{};
    if(/\b(?:nytimes|new york times|nyt)\b/i.test(post)){
      let articleSlug="";
      try{articleSlug=new URL(token.website||"").pathname.split("/").filter(Boolean).at(-1)||"";}catch{}
      const topic=/memecoins|micropayments|magazine|article/i.test(articleSlug)
        ?articleSlug.replace(/[-_]/g," ").slice(0,100)
        :`"${String(token.name||token.ticker||"").slice(0,70)}" memecoins`;
      return `site:nytimes.com ${topic}`;
    }
    if(/\b(?:reuters|associated press|bbc|breaking news|announced today)\b/i.test(post))
      return [String(token.name||token.ticker||"").slice(0,75),
        post.replace(/https?:\/\/\S+/g,"").slice(0,105)].join(" ");
    return "";
  }
  async function runCompact(options={}) {
    const key=pageKey();if(!key)return {ok:false,error:"NOT_COIN_PAGE"};
    const language=outputLanguage(options.language);
    if(!options.force&&compactLast.has(key)&&
        compactLast.get(key)?.language===language &&
        Date.now()-Date.parse(compactLast.get(key)?.collectedAt||0)<90000)
      return {...compactLast.get(key),cached:true};
    const identity=JSON.stringify([key,language]);
    if(compactInFlight.has(identity))return compactInFlight.get(identity);
    const started=performance.now();
    const isActive=()=>pageKey()===key && options.isActive?.()!==false;
    const promise=(async()=>{
      const raw=await collectRawNarrativeContext({force:options.force===true});
      if(!raw?.ok||!raw.context)return raw;
      if(!isActive())return {ok:false,error:"RESEARCH_CANCELLED"};
      const context=publicContext(raw.context);
      options.onProgress?.({context});
      const t=context.token||{},attached=Boolean(context.attachedTweet?.text);
      // Do not open another X tab when the source post is already in Axiom.
      // Profile-only coins (WIF) do require reading pinned posts and bio.
      const candidate=[t.xProfileUrl,t.twitter,t.attachedTweetUrl,t.xSource?.url]
        .find(u=>{try{const p=new URL(u);return p.protocol==="https:"&&
          /^(?:www\.)?(?:x|twitter)\.com$/.test(p.hostname)&&
          !p.username&&!p.password&&!p.port&&
          (/^\/[\w]{1,15}\/?$/.test(p.pathname) ||
            (!attached&&/^\/[\w]{1,15}\/status\/\d+/.test(p.pathname)));
        }catch{return false;}});
      const tasks=[];
      if(candidate)tasks.push(chrome.runtime.sendMessage({
        type:"PULSE_NARRATIVE_X_RESEARCH",url:candidate,
        force:options.force===true}).catch(e=>({ok:false,error:String(e?.message||e)})));
      const query=compactVerificationQuery(context);
      if(query)tasks.push(chrome.runtime.sendMessage({
        type:"PULSE_NARRATIVE_ONLINE_SEARCH",webQuery:query,xQuery:"",
        force:options.force===true}).catch(e=>({ok:false,error:String(e?.message||e)})));
      const collected=await Promise.all(tasks);
      if(!isActive())return {ok:false,error:"RESEARCH_CANCELLED"};
      const snapshots=candidate&&collected[0]?.ok&&collected[0]?.snapshot?
        [collected[0].snapshot]:[];
      const searches=query? [{scope:"trend",google:collected.at(-1)?.google||null}]:[];
      const response=await chrome.runtime.sendMessage({
        type:"PULSE_NARRATIVE_AGENT_BRIEF",phase:"compact",context,
        mode:"fast",language,force:options.force===true,
        xSnapshots:snapshots,searches,remainingMs:20000,
      });
      if(!isActive())return {ok:false,error:"RESEARCH_CANCELLED"};
      const final={...(response&&typeof response==="object"?response:
        {ok:false,error:"COMPACT_EMPTY_RESPONSE"}),
        clientResources:{xReads:candidate?1:0,webChecks:query?1:0},
        totalMs:Math.round(performance.now()-started)};
      if(final.ok&&final.result){
        compactLast.set(key,final);
        while(compactLast.size>32)compactLast.delete(compactLast.keys().next().value);
      }
      return final;
    })().catch(e=>({ok:false,error:String(e?.message||e),
      totalMs:Math.round(performance.now()-started)}))
      .finally(()=>{if(compactInFlight.get(identity)===promise)compactInFlight.delete(identity);});
    compactInFlight.set(identity,promise);
    return promise;
  }

  // The model chooses whether to inspect X, a site/article, or a specific
  // factual claim. The extension simply executes tightly limited read-only
  // tools. No token category router or automatic ticker searches.
  const autonomousInFlight=new Map(),autonomousLast=new Map();
  async function runAutonomous(options={}){
    const key=pageKey();if(!key)return {ok:false,error:"NOT_COIN_PAGE"};
    const language=outputLanguage(options.language,"ru");
    const cached=autonomousLast.get(JSON.stringify([key,language]));
    if(!options.force && cached && Date.now()-Date.parse(cached.collectedAt)<120000)
      return {...cached,cached:true};
    const identity=JSON.stringify([key,language]);
    if(autonomousInFlight.has(identity))return autonomousInFlight.get(identity);
    const started=performance.now();
    const stillActive=()=>pageKey()===key&&options.isActive?.()!==false;
    const task=(async()=>{
      let raw=await collectRawNarrativeContext({force:options.force===true});
      if(!raw?.ok||!raw.context)return raw;
      if(!stillActive())return {ok:false,error:"RESEARCH_CANCELLED"};
      // Axiom sometimes hydrates the tweet card after its token header. Avoid
      // starting the model with a misleading metadata-only snapshot.
      if(!raw.context.attachedTweet?.text &&
          /\/status\/\d+/.test(String(raw.context.token?.attachedTweetUrl||raw.context.token?.twitter||""))){
        for(let i=0;i<3&&!raw.context.attachedTweet?.text;i++){
          await new Promise(resolve=>setTimeout(resolve,230));
          if(!stillActive())return {ok:false,error:"RESEARCH_CANCELLED"};
          const next=await collectRawNarrativeContext({force:true});
          if(next?.ok&&next.context)raw=next;
        }
      }
      const context=publicContext(raw.context);
      options.onProgress?.({context});
      const observations=[],executed=new Set();
      // Page metadata is authoritative for the text of the *attached* post
      // and its quoted parent. Re-reading the exact same IDs through a paid
      // X provider adds cost without adding information.
      const metadataXPost=url=>{
        const same=(a,b)=>{
          try{
            const x=new URL(a),y=new URL(b);
            const idX=x.pathname.match(/\/status\/(\d+)/)?.[1];
            const idY=y.pathname.match(/\/status\/(\d+)/)?.[1];
            return !!idX&&idX===idY;
          }catch{return false;}
        };
        const main=context.attachedTweet||null;
        const quote=main?.quotedTweet||null;
        const post=[main,quote].find(p=>p?.text && same(p.url,url));
        if(!post)return null;
        const linkedArticle=[...(post.urls||[]),String(post.text||"")]
          .some(x=>/https:\/\/(?:www\.)?(?:x|twitter)\.com\/i\/article\/\d+/.test(x));
        const linkOnly=!String(post.text).replace(/https?:\/\/\S+/g,"").trim();
        if((linkedArticle||linkOnly)&&post.article?.status!=="read")return null;
        return {tool:"read_x",url,ok:true,source:"page_metadata",
          profile:null,posts:[{url:post.url,author:post.author||{},
            createdAt:post.createdAt||"",pinned:false,
            text:String(post.text).slice(0,6000),
            article:post.article||null,
            media:Array.isArray(post.media)?post.media.slice(0,3):[],
            quotedPost:post===main?quote:null}]};
      };
      const tool=async request=>{
        if(!stillActive())return {tool:request.tool,ok:false,error:"RESEARCH_CANCELLED"};
        const identity=request.tool+":"+(request.url||request.query||"");
        if(executed.has(identity)){
          // Reuse an already hydrated official source instead of turning a
          // repeated model request into a false-negative ALREADY_READ error.
          const previous=observations.find(o=>o.tool===request.tool &&
            (o.url||o.query||"")===(request.url||request.query||"")&&o.ok===true);
          return previous||{tool:request.tool,ok:false,error:"ALREADY_READ"};
        }
        executed.add(identity);
        try{
          if(request.tool==="read_x"){
            const existing=metadataXPost(request.url);
            if(existing)return existing;
            const r=await chrome.runtime.sendMessage({
              type:"PULSE_NARRATIVE_X_RESEARCH",url:request.url,
              force:options.force===true,fastPrefetch:request.fastPrefetch===true});
            const x=r?.snapshot;
            if(!r?.ok || !x)return {tool:"read_x",url:request.url,ok:false,error:String(r?.error||"X_UNAVAILABLE")};
            const posts=(x.articles||[]).slice(0,6)
              .filter(p=>/^https:\/\/(?:www\.)?(?:x|twitter)\.com\/[A-Za-z0-9_]+\/status\/\d+/.test(String(p.url||"")))
              .map(p=>({
                url:p.url,author:p.author||{},createdAt:p.createdAt,
                pinned:p.pinned===true,text:String(p.tweetText||"").trim(),
                article:p.article||null,links:p.links||[],
                quotedPost:p.quotedTweet||null,media:p.media||[],
              })).filter(p=>p.text);
            // An X profile or its pinned feed is useful research but it is not
            // the source post attached to this coin. Do not auto-translate it.
            return {tool:"read_x",url:request.url,ok:true,profile:x.profile||null,
              posts,title:x.title||"",text:""};
          }
          if(request.tool==="search_x"){
            const r=await chrome.runtime.sendMessage({
              type:"PULSE_NARRATIVE_X_SEARCH",query:request.query,
            });
            return {tool:"search_x",query:request.query,ok:r?.ok===true,
              posts:(r?.tweets||[]).slice(0,8).map(p=>({
                url:p.url,author:p.author||{},createdAt:p.createdAt||"",
                pinned:!!p.pinned,text:String(p.text||"").slice(0,1900),
                quotedPost:p.quotedPost||null,
              })),error:r?.error||""};
          }
          if(request.tool==="read_image"){
            const r=await chrome.runtime.sendMessage({
              type:"PULSE_NARRATIVE_AGENT_READ_IMAGE",url:request.url,
            });
            return {tool:"read_image",url:request.url,ok:r?.ok===true,
              text:String(r?.text||"").slice(0,3200),
              error:r?.error||""};
          }
          if(request.tool==="read_url"){
            const r=await chrome.runtime.sendMessage({
              type:"PULSE_NARRATIVE_AGENT_READ_URL",url:request.url,
              sourcePostUrl:context.attachedTweet?.url||"",
              fastPrefetch:request.fastPrefetch===true});
            return {tool:"read_url",url:request.url,...r};
          }
          if(request.tool==="web_search"){
            // Gemini's own search_web runs on the backend. Never open Google
            // in the user's Chrome, including when the search fails.
            const r=await chrome.runtime.sendMessage({
              type:"PULSE_NARRATIVE_SERVER_WEB_SEARCH",
              query:request.query,force:options.force===true,
            });
            const results=(r?.results||[]).slice(0,6);
            return {tool:"web_search",query:request.query,
              ok:r?.ok===true && r?.found===true,
              source:r?.provider||"agy:search_web",
              text:[r?.summary||"",...results.map(x=>
                [x.title||"",x.snippet||"",x.url||""].filter(Boolean).join(" — "))]
                .filter(Boolean).join("\n").slice(0,6800),
              links:results.map(x=>({url:x.url,title:x.title}))
                .filter(x=>x.url),
              error:r?.error||(r?.ok&&!r?.found?"NO_VERIFIABLE_WEB_SOURCES":""),
            };
          }
          return {tool:request.tool,ok:false,error:"UNKNOWN_TOOL"};
        }catch(e){
          return {tool:request.tool,url:request.url,query:request.query,
            ok:false,error:String(e?.message||e).slice(0,200)};
        }
      };
      // Parallel source hydration BEFORE asking the model to select tools.
      // Do not read an unrelated Axiom/GMGN terminal link as a project site;
      // the token bridge already scopes official links to the current coin.
      // Short upstream budgets keep cold analysis near one model call.
      const profileUrl=String(
        context.token?.xProfileUrl ||
        (context.token?.xSource?.type==="profile"?context.token.xSource.url:"")
      ).trim();
      const projectUrl=String(context.token?.website||"").trim();
      const hasPrimaryPost=Boolean(String(context.attachedTweet?.text||"").trim());
      const shouldPrefetch=Boolean(context.token?.name||context.token?.ticker);
      const hasSufficientDescription=String(context.token?.description||"").trim().length>=85;
      // Avoid an X read when Axiom has already supplied meaningful metadata
      // or a first-party website. The model can request X later if necessary.
      const profileNeedsRead=!hasPrimaryPost&&!hasSufficientDescription&&!projectUrl;
      const preflight=[];
      if(shouldPrefetch && profileNeedsRead &&
         /^https:\/\/(?:www\.)?(?:x|twitter)\.com\/[a-z0-9_]{1,15}\/?$/i.test(profileUrl))
        preflight.push({tool:"read_x",url:profileUrl,fastPrefetch:true});
      if(shouldPrefetch && /^https:\/\//i.test(projectUrl) &&
         !/^(?:https:\/\/)(?:www\.)?(?:axiom\.trade|gmgn\.ai|x\.com|twitter\.com|pump\.fun)\//i.test(projectUrl))
        preflight.push({tool:"read_url",url:projectUrl,fastPrefetch:true});
      if(preflight.length){
        const sources=await Promise.all(preflight.map(tool));
        if(!stillActive())return {ok:false,error:"RESEARCH_CANCELLED"};
        sources.forEach((snapshot,i)=>{
          const valid=snapshot?.ok===true && (
            snapshot.tool==="read_x"
              ?String(snapshot.profile?.bio||"").length>=20 ||
                snapshot.posts?.some(p=>String(p.text||"").length>=25)
              :String(snapshot.text||"").length>=60 &&
                snapshot.coverage?.complete!==false);
          if(valid)observations.push(snapshot);
          else executed.delete(preflight[i].tool+":"+preflight[i].url);
        });
      }
      let decision,lastError=null,modelCalls=0,modelMs=0,failedModelCalls=0,retried=false;
      // 1 model answer for obvious memes, at most 2 bounded research rounds.
      for(let round=0;round<=2;round++){
        if(!stillActive())return {ok:false,error:"RESEARCH_CANCELLED"};
        const message={
          type:"PULSE_NARRATIVE_AGENT_BRIEF",phase:"autonomous",
          context,language,round,remaining:2-round,observations,
          force:options.force===true,remainingMs:85000,
        };
        let r=await chrome.runtime.sendMessage(message)
          .catch(e=>({ok:false,error:String(e?.message||e)}));
        if(!r?.ok){
          failedModelCalls++;
          if(r?.terminal)return {ok:false,error:r.error,errorCode:r.errorCode,
            modelCalls,failedModelCalls,modelMs,totalMs:Math.round(performance.now()-started)};
          if(!stillActive())return {ok:false,error:"RESEARCH_CANCELLED"};
          // A transient failure did not consume a research round. Retry the
          // SAME decision once, retaining tools; forcing remaining=0 here
          // could turn a missing screenshot into an unevidenced story.
          if(!retried){
            retried=true;
            r=await chrome.runtime.sendMessage(message)
              .catch(e=>({ok:false,error:String(e?.message||e)}));
            if(!r?.ok)failedModelCalls++;
          }
          if(!r?.ok)return {ok:false,error:String(r?.error||"AGENT_UNAVAILABLE").slice(0,200),
            modelCalls,failedModelCalls,modelMs,totalMs:Math.round(performance.now()-started)};
        }
        modelCalls++;modelMs+=Number(r.modelMs)||0;
        decision=r.decision;
        if(decision?.action==="answer" && String(decision.story||"").trim())break;
        if(decision?.action!=="research" || round===2 || !decision.requests?.length)break;
        const batch=await Promise.all(decision.requests.slice(0,2).map(tool));
        if(!stillActive())return {ok:false,error:"RESEARCH_CANCELLED"};
        observations.push(...batch);
      }
      if(!stillActive())return {ok:false,error:"RESEARCH_CANCELLED"};
      let story=String(decision?.story||"").trim();
      if(!story){
        // A failed/incomplete model round is NOT a narrative. Earlier this
        // fallback returned the untranslated X post as a successful analysis:
        // "Монета основана на посте: <English text>".
        // One recovery attempt asks the SAME Gemini to synthesize from all
        // existing context; it does not run extra search or consume X credits.
        const recovered=await chrome.runtime.sendMessage({
          type:"PULSE_NARRATIVE_AGENT_BRIEF",phase:"autonomous",
          context,language,round:2,remaining:0,observations,
          force:options.force===true,remainingMs:85000,
        }).catch(e=>({ok:false,error:String(e?.message||e)}));
        if(!stillActive())return {ok:false,error:"RESEARCH_CANCELLED"};
        if(recovered?.ok){
          modelCalls++;modelMs+=Number(recovered.modelMs)||0;
          if(recovered.decision?.action==="answer"){
            story=String(recovered.decision.story||"").trim();
          }
        }
        if(!story){
          // Show a normal retryable error instead of a misleading
          // "analysis" that simply copies the English source post.
          return {ok:false,error:String(recovered?.error||lastError||
            "NARRATIVE_INCOMPLETE").slice(0,200),
            modelCalls,failedModelCalls,modelMs,totalMs:Math.round(performance.now()-started)};
        }
        lastError=null;
      }
      const final={ok:true,phase:"autonomous",mode:"fast",language,
        collectedAt:new Date().toISOString(),result:{story:{text:story}},
        tokenContext:{name:context.token?.name,ticker:context.token?.ticker,
          address:context.token?.tokenAddress,chain:context.chain},
        observations:observations.map(o=>({tool:o.tool,url:o.url,query:o.query,
          ok:o.ok,title:o.title,error:o.error})),
        modelCalls,failedModelCalls,modelMs,error:lastError,
        totalMs:Math.round(performance.now()-started)};
      if(!lastError&&observations.every(o=>o.ok!==false&&o.coverage?.complete!==false)){
        autonomousLast.set(identity,final);
        while(autonomousLast.size>32)autonomousLast.delete(autonomousLast.keys().next().value);
      }
      return final;
    })().catch(e=>({ok:false,error:String(e?.message||e).slice(0,200)}))
      .finally(()=>{if(autonomousInFlight.get(identity)===task)autonomousInFlight.delete(identity);});
    autonomousInFlight.set(identity,task);
    return task;
  }

  async function runBrief(options={}) {
    const key=pageKey();
    if(!key)return {ok:false,error:"NOT_COIN_PAGE"};
    const mode=options.mode==="deep"?"deep":"fast",language=outputLanguage(options.language);
    const identity=JSON.stringify([key,mode,language]);
    if(briefInFlight.has(identity))return briefInFlight.get(identity);
    const start=performance.now(),deadline=Date.now()+(mode==="deep"?60000:32000);
    const timings={};
    const active=()=>pageKey()===key && options.isActive?.()!==false && Date.now()<deadline;
    const progress=data=>{if(active())options.onProgress?.(data);};
    const check=()=>{if(Date.now()>=deadline)throw new Error("RESEARCH_TIME_BUDGET_EXHAUSTED");
      if(!active())throw new Error("RESEARCH_CANCELLED");};
    const send=async payload=>{check();return chrome.runtime.sendMessage(payload);};
    const promise=(async()=>{
      const collected=await collectRawNarrativeContext({force:options.force===true});
      timings.contextMs=Math.round(performance.now()-start);
      check();
      if(!collected?.ok)return collected;
      const context=publicContext(collected.context);
      progress({phase:"context",context});
      const call=payload=>send({type:"PULSE_NARRATIVE_AGENT_BRIEF",context,mode,language,
        remainingMs:Math.max(1,deadline-Date.now()),
        force:options.force===true,...payload});
      let response=await call({phase:"cache"});
      check();if(response?.cached)return {...response,totalMs:Math.round(performance.now()-start)};
      const token=context.token;
      // Contract mentions can be searched before topic planning. Start in
      // parallel with profile/site discovery, then reuse only an exact match.
      // This is an explicit open-modal research action, not background polling.
      const address=String(token?.tokenAddress||"").trim();
      const canSearchContract=Boolean(
        /^(?:[1-9A-HJ-NP-Za-km-z]{32,44}|0x[a-fA-F0-9]{40})$/.test(address) &&
        (context.attachedTweet?.text || token.xProfileUrl || token.twitter || token.website)
      );
      const contractQuery=canSearchContract?`"${address}"`:"";
      const earlyTokenSearch=contractQuery
        ?send({type:"PULSE_NARRATIVE_ONLINE_SEARCH",webQuery:"",xQuery:contractQuery,
          force:options.force===true}).catch(e=>({ok:false,error:String(e?.message||e)}))
        :null;
      const sourcesStarted=performance.now();
      const xUrls=[...new Set([token.xProfileUrl,token.twitter,token.xCommunityUrl,
        token.attachedTweetUrl,token.xSource?.url,context.attachedTweet?.url].filter(u=>{
          try{const p=new URL(u);return p.protocol==="https:"&&!p.username&&!p.password&&!p.port&&
            /^(?:www\.)?(?:x|twitter)\.com$/.test(p.hostname)&&
            (/^\/(?:i\/)?communities\/\d+/.test(p.pathname)||/^\/[\w]+\/status\/\d+/.test(p.pathname)||
             /^\/(?!home$|search$|explore$)[\w]{1,15}\/?$/.test(p.pathname));}catch{return false;}
        }))].slice(0,mode==="deep"?3:2);
      const [discovery,...snapshots]=await Promise.all([
        call({phase:"discover"}).then(r=>{progress(r);return r;}),
        ...xUrls.map(url=>send({type:"PULSE_NARRATIVE_X_RESEARCH",url,force:options.force===true})),
      ]);
      timings.sourcesMs=Math.round(performance.now()-sourcesStarted);
      check();if(!discovery?.ok)return discovery;
      if(discovery.cached)return discovery;
      const xSnapshots=snapshots.filter(r=>r?.ok&&r.snapshot).map(r=>r.snapshot);
      const limitations=snapshots.filter(r=>!r?.ok).map(r=>String(r?.error||"X unavailable"));
      const planStarted=performance.now();
      response=await call({phase:"plan",evidence:discovery.evidence,xSnapshots,limitations});
      timings.planMs=Math.round(performance.now()-planStarted);
      check();if(!response?.ok||response.cached)return response;
      progress(response);
      const deepReads=[];
      if(mode==="deep"){
        const pinned=response.evidence?.find(r=>r.kind==="x_post"&&r.pinned);
        if(pinned){
          for(const url of [pinned.url,pinned.url+"/quotes"]){
            check();deepReads.push(send({type:"PULSE_NARRATIVE_X_RESEARCH",url,force:options.force===true})
              .catch(e=>({ok:false,error:String(e?.message||e)})));
          }
        }
      }
      const searchStarted=performance.now();
      const searches=await Promise.all((response.plan?.queries||[]).slice(0,mode==="deep"?4:3).map(async query=>{
        check();
        const result=earlyTokenSearch && query.scope==="token" &&
          query.xQuery===contractQuery && !query.webQuery
          ? await earlyTokenSearch
          : await send({type:"PULSE_NARRATIVE_ONLINE_SEARCH",webQuery:query.webQuery,
            xQuery:query.xQuery,force:options.force===true});
        if(query.webQuery&&!result?.google?.ok)limitations.push("Public web search unavailable or blocked.");
        if(query.xQuery&&!result?.x?.ok)limitations.push("Public X search unavailable or login required.");
        return {...result,scope:query.scope};
      }));
      const discussionSnapshots=await Promise.all(deepReads);
      xSnapshots.push(...discussionSnapshots.filter(r=>r?.ok&&r.snapshot).map(r=>r.snapshot));
      timings.searchMs=Math.round(performance.now()-searchStarted);
      check();
      const planning=response.planning,plan=response.plan;
      response=await call({phase:"final",evidence:response.evidence,xSnapshots,searches,limitations,plan});
      const final={...response,clientResources:{xSourceReads:xUrls.length,
        xDiscussionReads:discussionSnapshots.length,
        reusedXTabs:snapshots.filter(r=>r?.reusedPublicTab).length,timings,
        webSearches:searches.filter(s=>s.webQuery).length,xSearches:searches.filter(s=>s.xQuery).length,
        discovery:discovery.resources,planning},totalMs:Math.round(performance.now()-start)};
      briefLast.set(key,final);while(briefLast.size>32)briefLast.delete(briefLast.keys().next().value);
      return final;
    })().then(value=>{if(value?.ok&&value.result){briefLast.set(key,value);
      while(briefLast.size>32)briefLast.delete(briefLast.keys().next().value);}return value;})
      .catch(e=>({ok:false,error:String(e?.message||e),totalMs:Math.round(performance.now()-start)}))
      .finally(()=>{if(briefInFlight.get(identity)===promise)briefInFlight.delete(identity);});
    briefInFlight.set(identity,promise);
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
          questionId:String(options.questionId||"").slice(0,96),
          language: options.language,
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
          // Only search X if Gemini specifically requested an X query.
          // Generic fallbacks and automatic browser tabs waste time and
          // expose the user's session; native X API is separately opt-in.
          const xQuery = String(agent.result.x_query ?? "").trim();
          const searchStarted = performance.now();
          const [web,x] = await Promise.all([
            webQuery?chrome.runtime.sendMessage({
              type:"PULSE_NARRATIVE_SERVER_WEB_SEARCH",query:webQuery,
            }).catch(e=>({ok:false,error:String(e?.message||e)})):Promise.resolve(null),
            xQuery?chrome.runtime.sendMessage({
              type:"PULSE_NARRATIVE_X_SEARCH",query:xQuery,
            }).catch(e=>({ok:false,error:String(e?.message||e)})):Promise.resolve(null),
          ]);
          onlineSearch={
            ok:Boolean((web?.ok&&web?.found)||x?.ok),
            webQuery,xQuery,
            google:{ok:Boolean(web?.ok&&web?.found),source:"agy:search_web",
              snapshot:{results:(web?.results||[]).slice(0,6),
                summary:String(web?.summary||"").slice(0,2000)}},
            x:{ok:x?.ok===true,source:x?.provider||"none",
              snapshot:{articles:(x?.tweets||[]).slice(0,8).map(p=>({
                url:p.url,text:p.text,author:p.author,quotedTweet:p.quotedPost||null}))}},
            error:web?.error||x?.error||"",
          };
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
      if(message?.type==="PULSE_NARRATIVE_BRIEF_PEEK"){
        sendResponse({ok:true,brief:briefLast.get(pageKey())||null});return;
      }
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
    brief: runBrief,
    compact: runCompact,
    autonomous: runAutonomous,
    cancelBrief: () => {if(briefInFlight.size||compactInFlight.size||autonomousInFlight.size){
      briefInFlight.clear();compactInFlight.clear();autonomousInFlight.clear();
      chrome.runtime.sendMessage({type:"PULSE_NARRATIVE_CANCEL_BRIEF"}).catch(()=>{});}},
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
