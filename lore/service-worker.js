const NARRATIVE_AGENT_BASE = "http://127.0.0.1:8788";
const NARRATIVE_AGENT_CLOUD = "https://api.example.com";
const briefControllers=new Map();
let sessionRefreshPromise=null;
const AUTH_KEY='lore:api-session';
const AUTH_EXPIRES='lore:api-session-expiry';
const INSTALL_KEY='lore:anonymous-install-id';
async function getCloudSession(force=false){
  const data=await chrome.storage.local.get([AUTH_KEY,AUTH_EXPIRES,INSTALL_KEY,'lore:api-token']);
  const legacy=String(data['lore:api-token']||'').trim();
  if(!force&&/^[a-f0-9]{64}$/i.test(legacy))return legacy;
  const current=String(data[AUTH_KEY]||'');
  if(!force&&(/^v2\./.test(current)||(!data[INSTALL_KEY]&&/^v1\./.test(current)))&&Number(data[AUTH_EXPIRES])>Date.now()+60_000)
    return current;
  if(sessionRefreshPromise)return sessionRefreshPromise;
  sessionRefreshPromise=(async()=>{
    let installationId=String(data[INSTALL_KEY]||'');
    if(!/^[a-f0-9]{32}$/.test(installationId)){
      installationId=String(globalThis.crypto?.randomUUID?.()||'').replace(/-/g,'').toLowerCase();
      if(/^[a-f0-9]{32}$/.test(installationId))
        await chrome.storage.local.set({[INSTALL_KEY]:installationId});
      else installationId='';
    }
    const response=await fetch(NARRATIVE_AGENT_CLOUD+'/session',{
      method:'POST',headers:{Accept:'application/json','Content-Type':'application/json'},
      body:JSON.stringify({installationId}),signal:AbortSignal.timeout(7500)
    });
    const payload=await response.json().catch(()=>({}));
    if(!response.ok||!payload.ok||!/^v[12]\./.test(payload.token||''))
      throw Error(String(payload.error||'LORE_SESSION_UNAVAILABLE'));
    await chrome.storage.local.set({[AUTH_KEY]:payload.token,
      [AUTH_EXPIRES]:Number(payload.expiresAt)||Date.now()+300_000});
    return payload.token;
  })().finally(()=>{sessionRefreshPromise=null;});
  return sessionRefreshPromise;
}
const SUPPORTED_LANGUAGES=new Set("en ru es fr de pt it zh ja ko vi tr id hi ar uk pl".split(" "));
function supportedOutputLanguage(raw){
  const value=String(raw||"").toLowerCase().replace("_","-").split("-")[0];
  return SUPPORTED_LANGUAGES.has(value)?value:"en";
}

// X and web research run ONLY on the backend. This service worker never
// touches a signed-in X session, browser tabs, or Google search pages.
function narrativeSearchQuery(raw) {
  return String(raw ?? "").replace(/\s+/g," ").trim().slice(0,210);
}

async function narrativeOnlineSearch(webQuery, xQuery, {signal,force=false}={}){
  const web=narrativeSearchQuery(webQuery),x=narrativeSearchQuery(xQuery);
  const [webResult,xResult]=await Promise.all([
    web?narrativeAgentRequest("/web-search",{
      method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({query:web,force}),signal,
    },39000):Promise.resolve({ok:false,skipped:true,error:"WEB_QUERY_EMPTY"}),
    x?narrativeAgentRequest("/x-search",{
      method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({query:x}),signal,
    },22000):Promise.resolve({ok:false,skipped:true,error:"X_QUERY_EMPTY"}),
  ]);
  return {
    ok:Boolean((webResult.ok&&webResult.found)||xResult.ok),
    webQuery:web,xQuery:x,
    google:{ok:Boolean(webResult.ok&&webResult.found),
      provider:webResult.provider||"agy:search_web",
      snapshot:{results:(webResult.results||[]).slice(0,8),
        summary:String(webResult.summary||"").slice(0,2200)},
      error:webResult.error||""},
    x:{ok:xResult.ok===true,
      provider:xResult.provider||"twitterapi.io",
      snapshot:{articles:(xResult.tweets||[]).slice(0,8).map(t=>({
        url:t.url,text:t.text,tweetText:t.text,author:t.author,
        quotedTweet:t.quotedPost||null,createdAt:t.createdAt}))},
      error:xResult.error||""},
  };
}

function narrativeSenderAllowed(sender) {
  try {
    // Chrome supplies the extension ID for its own content scripts; reject
    // cross-extension messages and subframe messages in production.
    if (chrome.runtime?.id && sender?.id !== chrome.runtime.id) return false;
    if (sender?.frameId != null && sender.frameId !== 0) return false;
    if (sender?.tab?.id != null && !Number.isInteger(sender.tab.id)) return false;
    const url = new URL(String(sender?.url ?? sender?.tab?.url ?? ""));
    const allowed=["axiom.trade","gmgn.ai","www.gmgn.ai","trade.padre.gg","terminal.pump.fun"];
    if (url.protocol !== "https:" || !allowed.includes(url.hostname)) return false;
    if (sender?.tab?.url && new URL(sender.tab.url).origin!==url.origin) return false;
    return true;
  } catch { return false; }
}

async function withTabCancellation(sender,run){
  const tab=sender?.tab?.id,controller=new AbortController();
  if(!briefControllers.has(tab))briefControllers.set(tab,new Set());
  briefControllers.get(tab).add(controller);
  try{return await run(controller.signal);}
  finally{briefControllers.get(tab)?.delete(controller);if(!briefControllers.get(tab)?.size)briefControllers.delete(tab);}
}

async function narrativeAgentRequest(path, init = {}, timeoutMs = 20_000) {
  const controller = new AbortController();
  const abort=()=>controller.abort();
  init.signal?.addEventListener("abort",abort,{once:true});
  if(init.signal?.aborted)abort();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const data=await chrome.storage.local.get(["lore:server-mode"]);
    const cloud=data["lore:server-mode"]!=="local";
    const accessKey=cloud?await getCloudSession():null;
    const base=cloud?NARRATIVE_AGENT_CLOUD:NARRATIVE_AGENT_BASE;
    const response = await fetch(`${base}${path}`, {
      ...init,
      signal: controller.signal,
      headers: {
        Accept: "application/json",
        ...(init.headers ?? {}),
        ...(cloud ? {Authorization: `Bearer ${accessKey}`} : {}),
      },
    });
    let payload = null;
    try { payload = await response.json(); } catch {}
    if (!response.ok) {
      return {
        ok: false,
        error: String(payload?.error ?? `NARRATIVE_AGENT_HTTP_${response.status}`),
        status: response.status,
        remainingQuestions:payload?.remainingQuestions,
        questionLimit:payload?.questionLimit,
      };
    }
    return payload && typeof payload === "object"
      ? payload
      : { ok: false, error: "NARRATIVE_AGENT_INVALID_RESPONSE" };
  } catch (error) {
    return {
      ok: false,
      error: error?.name === "AbortError"
        ? "NARRATIVE_AGENT_TIMEOUT"
        : `NARRATIVE_AGENT_UNAVAILABLE:${String(error?.message ?? error)}`,
    };
  } finally {
    clearTimeout(timer);
    init.signal?.removeEventListener("abort",abort);
  }
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  (async () => {
    if (message?.type === "LORE_POPUP_HEALTH") {
      if(sender?.id!==chrome.runtime.id||
          !String(sender?.url||"").startsWith("chrome-extension://"))
        return {ok:false,error:"POPUP_SENDER_DENIED"};
      return narrativeAgentRequest("/health",{method:"GET"},10000);
    }
    if (message?.type === "PULSE_NARRATIVE_AGENT_HEALTH") {
      if (!narrativeSenderAllowed(sender)) return { ok: false, error: "NARRATIVE_SENDER_DENIED" };
      return narrativeAgentRequest("/health", { method: "GET" }, 4_000);
    }
    if (message?.type === "PULSE_NARRATIVE_AGENT_BRIEF") {
      if (!narrativeSenderAllowed(sender)) return {ok:false,error:"NARRATIVE_SENDER_DENIED"};
      const serialized=JSON.stringify({context:message.context,phase:message.phase,
        evidence:message.evidence,xSnapshots:message.xSnapshots,searches:message.searches,
        limitations:message.limitations,mode:message.mode,language:message.language,plan:message.plan,
        round:Math.max(0,Math.min(2,Number(message.round)||0)),
        remaining:Math.max(0,Math.min(2,Number.isFinite(Number(message.remaining))?Number(message.remaining):2)),
        observations:Array.isArray(message.observations)?message.observations.slice(-6):[],
        force:message.force===true});
      if(serialized.length>500*1024)return {ok:false,error:"NARRATIVE_CONTEXT_TOO_LARGE"};
      const tab=sender?.tab?.id,controller=new AbortController();
      if(!briefControllers.has(tab))briefControllers.set(tab,new Set());
      briefControllers.get(tab).add(controller);
      try{return await narrativeAgentRequest("/brief",{method:"POST",headers:{"Content-Type":"application/json"},
        body:serialized,signal:controller.signal},Math.min(87000,
          Number.isFinite(message.remainingMs)?Math.max(1,message.remainingMs):87000));}
      finally{briefControllers.get(tab)?.delete(controller);if(!briefControllers.get(tab)?.size)briefControllers.delete(tab);}
    }
    if(message?.type==="PULSE_NARRATIVE_SERVER_WEB_SEARCH"){
      if(!narrativeSenderAllowed(sender))return {ok:false,error:"NARRATIVE_SENDER_DENIED"};
      const query=String(message.query||"").trim();
      if(query.length<4||query.length>210)return {ok:false,error:"WEB_QUERY_INVALID"};
      return withTabCancellation(sender,signal=>narrativeAgentRequest("/web-search",{
        method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({query,force:message.force===true}),signal,
      },39000));
    }
    if(message?.type==="PULSE_NARRATIVE_AGENT_READ_IMAGE"){
      if(!narrativeSenderAllowed(sender))return {ok:false,error:"NARRATIVE_SENDER_DENIED"};
      const url=String(message.url||"").trim();
      if(url.length>700||!url.startsWith("https://"))
        return {ok:false,error:"VISION_URL_INVALID"};
      return withTabCancellation(sender,signal=>narrativeAgentRequest("/read-image",{
        method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({url}),signal,
      },42000));
    }
    if(message?.type==="PULSE_NARRATIVE_AGENT_READ_URL"){
      if(!narrativeSenderAllowed(sender))return {ok:false,error:"NARRATIVE_SENDER_DENIED"};
      const url=String(message.url||"").trim();
      if(url.length>900)return {ok:false,error:"URL_TOO_LONG"};
      return withTabCancellation(sender,signal=>narrativeAgentRequest("/read-source",{
        method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({url,sourcePostUrl:String(message.sourcePostUrl||"").slice(0,600)}),signal,
      },message.fastPrefetch===true?3200:18000));
    }
    if(message?.type==="PULSE_NARRATIVE_CANCEL_BRIEF"){
      if(!narrativeSenderAllowed(sender))return {ok:false,error:"NARRATIVE_SENDER_DENIED"};
      for(const controller of briefControllers.get(sender?.tab?.id)||[])controller.abort();
      return {ok:true};
    }
    if (message?.type === "PULSE_NARRATIVE_X_SEARCH") {
      if (!narrativeSenderAllowed(sender)) return {ok:false,error:"NARRATIVE_SENDER_DENIED"};
      const query=String(message.query||"").trim();
      if(query.length<4||query.length>180)return {ok:false,error:"X_QUERY_INVALID"};
      return withTabCancellation(sender,signal=>narrativeAgentRequest("/x-search",{
        method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({query}),signal,
      },18000));
    }
    if (message?.type === "PULSE_NARRATIVE_X_RESEARCH") {
      if (!narrativeSenderAllowed(sender))return {ok:false,error:"NARRATIVE_SENDER_DENIED"};
      // No fallback to user's Chrome, even on 429/timeout/empty API data.
      return withTabCancellation(sender,async signal=>{
        const r=await narrativeAgentRequest("/x-read",{
          method:"POST",headers:{"Content-Type":"application/json"},
          body:JSON.stringify({url:String(message.url||"").slice(0,600)}),
          signal,
        },message.fastPrefetch===true?3200:22000);
        return {...r,source:r?.provider||"x-unavailable"};
      });
    }
    if (message?.type === "PULSE_NARRATIVE_ONLINE_SEARCH") {
      if (!narrativeSenderAllowed(sender)) return { ok: false, error: "NARRATIVE_SENDER_DENIED" };
      return withTabCancellation(sender,signal=>narrativeOnlineSearch(message.webQuery, message.xQuery, {
        signal,
        force: message.force === true,
      }));
    }
    if (message?.type === "PULSE_NARRATIVE_AGENT_QUICK") {
      if (!narrativeSenderAllowed(sender)) return { ok: false, error: "NARRATIVE_SENDER_DENIED" };
      if (!message.context || typeof message.context !== "object") {
        return { ok: false, error: "NARRATIVE_CONTEXT_REQUIRED" };
      }
      let serialized;
      try {
        serialized = JSON.stringify({
          context: message.context,
          force: message.force === true,
        });
      } catch {
        return { ok: false, error: "NARRATIVE_CONTEXT_SERIALIZE_FAILED" };
      }
      if (serialized.length > 512 * 1024) {
        return { ok: false, error: "NARRATIVE_CONTEXT_TOO_LARGE" };
      }
      return narrativeAgentRequest("/quick", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: serialized,
      }, 15_000);
    }
    if (message?.type === "PULSE_NARRATIVE_AGENT_PROJECT") {
      if (!narrativeSenderAllowed(sender)) return { ok: false, error: "NARRATIVE_SENDER_DENIED" };
      if (!message.context || typeof message.context !== "object") {
        return { ok: false, error: "NARRATIVE_CONTEXT_REQUIRED" };
      }
      let serialized;
      try {
        serialized = JSON.stringify({
          context: message.context,
          force: message.force === true,
        });
      } catch {
        return { ok: false, error: "NARRATIVE_CONTEXT_SERIALIZE_FAILED" };
      }
      if (serialized.length > 512 * 1024) {
        return { ok: false, error: "NARRATIVE_CONTEXT_TOO_LARGE" };
      }
      return narrativeAgentRequest("/project", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: serialized,
      }, 20_000);
    }
    if (message?.type === "PULSE_NARRATIVE_AGENT_RESEARCH") {
      if (!narrativeSenderAllowed(sender)) return { ok: false, error: "NARRATIVE_SENDER_DENIED" };
      if (!message.context || typeof message.context !== "object") {
        return { ok: false, error: "NARRATIVE_CONTEXT_REQUIRED" };
      }
      let serialized;
      try {
        serialized = JSON.stringify({
          context: message.context,
          xResearch: message.xResearch && typeof message.xResearch === "object"
            ? message.xResearch : null,
          force: message.force === true,
        });
      } catch {
        return { ok: false, error: "NARRATIVE_CONTEXT_SERIALIZE_FAILED" };
      }
      if (serialized.length > 768 * 1024) {
        return { ok: false, error: "NARRATIVE_CONTEXT_TOO_LARGE" };
      }
      return narrativeAgentRequest("/research", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: serialized,
      }, 30_000);
    }
    if (message?.type === "PULSE_NARRATIVE_AGENT_CHAT") {
      if (!narrativeSenderAllowed(sender)) return { ok: false, error: "NARRATIVE_SENDER_DENIED" };
      if (!message.context || typeof message.context !== "object") {
        return { ok: false, error: "NARRATIVE_CONTEXT_REQUIRED" };
      }
      const chatMessage = String(message.message ?? "").trim();
      if (!chatMessage) return { ok: false, error: "CHAT_MESSAGE_REQUIRED" };
      let serialized;
      try {
        serialized = JSON.stringify({
          context: message.context,
          translation: String(message.translation ?? ""),
          research: message.research && typeof message.research === "object"
            ? message.research : null,
          history: Array.isArray(message.history) ? message.history.slice(-12) : [],
          message: chatMessage,
          questionId: String(message.questionId||'').slice(0,96),
          language: message.language,
          onlineResearch: message.onlineResearch && typeof message.onlineResearch === "object"
            ? message.onlineResearch : null,
        });
      } catch {
        return { ok: false, error: "NARRATIVE_CHAT_SERIALIZE_FAILED" };
      }
      if (serialized.length > 768 * 1024) {
        return { ok: false, error: "NARRATIVE_CONTEXT_TOO_LARGE" };
      }
      return narrativeAgentRequest("/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: serialized,
      }, 85_000);
    }
    if (message?.type === "PULSE_INLINE_TRANSLATE_TEXT") {
      if (!narrativeSenderAllowed(sender)) return { ok: false, error: "NARRATIVE_SENDER_DENIED" };
      const mainText = String(message.mainText ?? "").trim();
      const quotedText = String(message.quotedText ?? "").trim();
      if (!mainText && !quotedText) return { ok: false, error: "TEXT_REQUIRED" };
      if (mainText.length > 5_000 || quotedText.length > 3_500) {
        return { ok: false, error: "TEXT_TOO_LARGE" };
      }
      let serialized;
      try {
        serialized = JSON.stringify({
          mainText,
          quotedText,
          force: message.force === true,
        });
      } catch {
        return { ok: false, error: "TEXT_SERIALIZE_FAILED" };
      }
      return narrativeAgentRequest("/translate-text", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: serialized,
      }, 35_000);
    }
    if (message?.type === "PULSE_NARRATIVE_AGENT_TRANSLATE") {
      if (!narrativeSenderAllowed(sender)) return { ok: false, error: "NARRATIVE_SENDER_DENIED" };
      if (!message.context || typeof message.context !== "object") {
        return { ok: false, error: "NARRATIVE_CONTEXT_REQUIRED" };
      }
      let serialized;
      try { serialized = JSON.stringify({
        context: message.context,
        language: supportedOutputLanguage(message.language),
        force: message.force === true,
      }); }
      catch { return { ok: false, error: "NARRATIVE_CONTEXT_SERIALIZE_FAILED" }; }
      if (serialized.length > 512 * 1024) {
        return { ok: false, error: "NARRATIVE_CONTEXT_TOO_LARGE" };
      }
      return narrativeAgentRequest("/translate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: serialized,
      }, 90_000);
    }
    if (message?.type === "PULSE_NARRATIVE_AGENT_FAST") {
      if (!narrativeSenderAllowed(sender)) return { ok: false, error: "NARRATIVE_SENDER_DENIED" };
      if (!message.context || typeof message.context !== "object") {
        return { ok: false, error: "NARRATIVE_CONTEXT_REQUIRED" };
      }
      let serialized;
      try { serialized = JSON.stringify({ context: message.context, force: message.force === true }); }
      catch { return { ok: false, error: "NARRATIVE_CONTEXT_SERIALIZE_FAILED" }; }
      if (serialized.length > 512 * 1024) {
        return { ok: false, error: "NARRATIVE_CONTEXT_TOO_LARGE" };
      }
      return narrativeAgentRequest("/fast", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: serialized,
      }, 20_000);
    }
    throw new Error("UNKNOWN_MESSAGE");
  })().then(reply).catch((error) => reply({ ok: false, error: String(error?.message ?? error) }));
  return true;
});
