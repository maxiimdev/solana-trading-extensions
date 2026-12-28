// LORE popup: zero user-supplied Google/X/API keys. The extension obtains its
// own short-lived LORE session from the backend automatically.
const KEY="lore:settings";
const TEXT={
  en:{on:"On",off:"Off",lead:"Open a coin on your terminal. LORE appears on its page and explains the story behind it.",
    language:"Language",translate:"Translate source posts",foot:"Explains, never advises.",
    dataUse:"When you request analysis, public token details, linked posts and optional questions are sent to LORE’s server and AI provider.",privacy:"Privacy policy",
    checking:"Connecting to LORE…",up:"LORE connected",down:"LORE temporarily unavailable",
    workerDown:"AI temporarily unavailable"},
  ru:{on:"Вкл",off:"Выкл",lead:"Открой монету на терминале. LORE появится на её странице и расскажет историю монеты.",
    language:"Язык",translate:"Переводить исходные посты",foot:"Объясняет, не советует.",
    dataUse:"При запросе анализа публичные данные монеты, ссылки на посты и ваши вопросы отправляются на сервер LORE и AI-провайдеру.",privacy:"Конфиденциальность",
    checking:"Подключаюсь к LORE…",up:"LORE подключён",down:"LORE временно недоступен",
    workerDown:"ИИ временно недоступен"}
};
const SUPPORTED=new Set("en ru es fr de pt it zh ja ko vi tr id hi ar uk pl".split(" "));
const $=selector=>document.querySelector(selector);
function browserLanguage(){
  const raw=chrome.i18n?.getUILanguage?.()||navigator.languages?.[0]||navigator.language||"en";
  const code=String(raw).toLowerCase().replace("_","-").split("-")[0];
  return SUPPORTED.has(code)?code:"en";
}
let state={language:"auto",translate:true,enabled:true};
let status="checking";
function paint(){
  const lang=state.language==="auto"?browserLanguage():state.language;
  const t=TEXT[lang]||TEXT.en;
  document.documentElement.lang=lang;
  document.querySelectorAll("[data-t]").forEach(el=>{
    const key=el.dataset.t;
    el.textContent=key==="on"?(state.enabled?t.on:t.off):(t[key]||"");
  });
  $("#languageMode").value=state.language;
  $("#enabled").checked=state.enabled;
  $("#translate").checked=state.translate;
  $(".pp").classList.toggle("pp-off",!state.enabled);
  $("#agent").dataset.state=status;
  $("#agentText").textContent=t[status]||t.down;
}
function save(){
  const pending=chrome.storage.local.set({[KEY]:state});
  paint();
  return pending;
}
chrome.storage.local.get(KEY,stored=>{
  const old=stored?.[KEY]||{};
  const requested=String(old.language||"auto").toLowerCase();
  state={language:requested==="auto"||SUPPORTED.has(requested)?requested:"auto",
    translate:typeof old.translate==="boolean"?old.translate:true,
    enabled:old.enabled!==false};
  paint();
});
$("#enabled").addEventListener("change",e=>{state.enabled=e.target.checked;void save();});
$("#translate").addEventListener("change",e=>{state.translate=e.target.checked;void save();});
$("#languageMode").addEventListener("change",e=>{
  state.language=SUPPORTED.has(e.target.value)?e.target.value:"auto";void save();
});
$("#version").textContent="v"+chrome.runtime.getManifest().version;
async function checkServer(){
  status="checking";paint();
  try{
    const health=await chrome.runtime.sendMessage?.({type:"LORE_POPUP_HEALTH"});
    status=!health?.ok?"down":health.modelReady===false?"workerDown":"up";
  }catch{status="down";}
  paint();
}
paint();
void checkServer();
