import { validateAxiomWallets } from "./roster-import.js";
const $ = (id) => document.getElementById(id);
const ids = [
  "enabled","filterEntriesOnly","individualityEnabled","singleEntryEnabled","selectedWalletAddress","convergenceEnabled","openConvergenceTab","convergenceOpenMode",
  "minDistinctIdentities","singleSound","convergenceSound",
  "devEnabled","minPeakMarketCapUsd",
];
let saveTimer=null, saveQueue=Promise.resolve(), convergenceDraftDirty=false;
let signalRevision=0, lastPushedSignals=null;
let walletRosterSignature=null;

function status(value, fallback="UNKNOWN") {
  const v=String(value ?? fallback).toUpperCase();
  if (["CONNECTED","LIVE","AXIOM"].includes(v)) return "LIVE";
  if (v==="EXACT") return "EXACT";
  if (v==="PARTIAL") return "PARTIAL";
  if (["CONNECTING","RECONNECTING","SYNC","STARTING"].includes(v)) return "SYNC";
  if (["ERROR","ENDED","CLOSED"].includes(v)) return "ERROR";
  if (["UNKNOWN","STOPPED"].includes(v)) return v;
  return fallback;
}
function applyStatus(id, value, reason="") {
  const el=$(id), v=status(value);
  el.textContent=v;
  el.className=v.toLowerCase();
  el.title=reason || v;
  return v;
}
function mintShort(mint) {
  const s=String(mint ?? "");
  return s.length>12 ? s.slice(0,5)+"…"+s.slice(-4) : (s || "—");
}
function timeLabel(at) {
  const d=new Date(Number(at ?? Date.now()));
  return d.toLocaleTimeString([], {hour:"2-digit",minute:"2-digit",second:"2-digit"});
}
function signalCard(signal) {
  const row=document.createElement("div");
  const type=String(signal.type ?? "SIGNAL");
  row.className="signal "+(type==="CONVERGENCE"?"convergence":type.includes("DEV")?"dev":"");
  const mark=document.createElement("span"); mark.className="signal-mark";
  const main=document.createElement("div"); main.className="signal-main";
  const top=document.createElement("div"); top.className="signal-top";
  const kind=document.createElement("span"); kind.className="signal-type";
  kind.textContent=type==="SINGLE_WALLET_BUY"?"WALLET BUY":type==="SINGLE_ENTRY"?"FIRST BUY":type;
  const when=document.createElement("span"); when.className="signal-time"; when.textContent=timeLabel(signal.at);
  top.append(kind,when);
  const labels=document.createElement("div"); labels.className="signal-labels";
  labels.textContent=(signal.labels ?? []).join(", ") || signal.label || "Tracked identity";
  main.append(top,labels);
  const meta=document.createElement("div"); meta.className="signal-meta";
  const mint=document.createElement("b"); mint.textContent=mintShort(signal.mint);
  const detail=document.createElement("span");
  detail.textContent=type==="SINGLE_WALLET_BUY"?"":signal.deltaMs!=null?(Number(signal.deltaMs)/1000).toFixed(1)+"s":"";
  meta.append(mint,detail);
  row.append(mark,main,meta);
  return row;
}
function renderSignals(list, feed = "LIVE") {
  const root = $("signals"), recent = (list ?? []).slice(0, 30);
  if (!recent.length) {
    const empty = document.createElement("div"); empty.className = "empty";
    const a = document.createElement("strong"); a.textContent = "Watching Pulse";
    const b = document.createElement("span");
    b.textContent = feed === "LIVE" ? "Signals will appear here automatically" : "Waiting for live feed";
    empty.append(a, b); root.replaceChildren(empty);
  } else root.replaceChildren(...recent.map(signalCard));
}
function renderWalletOptions(rows, selectedWallet) {
  const select=$("selectedWalletAddress");
  const options=Array.isArray(rows)?rows.filter((row)=>
    /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(String(row?.trackedWalletAddress ?? ""))):[];
  const signature=JSON.stringify(options.map((row)=>[row.trackedWalletAddress,row.name]));
  if(signature!==walletRosterSignature){
    const current=select.value;
    select.replaceChildren();
    const all=document.createElement("option");
    all.value=""; all.textContent="Все кошельки · конвергенция"; select.append(all);
    for(const row of options){
      const option=document.createElement("option");
      option.value=String(row.trackedWalletAddress);
      const label=String(row.name??"").trim()||"Кошелёк";
      option.textContent=`${label} · ${option.value.slice(0,5)}…${option.value.slice(-4)}`;
      select.append(option);
    }
    walletRosterSignature=signature;
    if(document.activeElement!==select)select.value=selectedWallet||current||"";
  }
  select.disabled=options.length===0;
  $("singleWalletHint").textContent=options.length
    ? "Выбери один адрес: конвергенция отключится, и Axiom будет открываться при его покупке."
    : "Сначала нажми «Обновить кошельки», чтобы загрузить адреса для выбора.";
}
function render(snapshot={}) {
  const settings=snapshot.settings ?? {}, health=snapshot.health ?? {};
  renderWalletOptions(snapshot.walletOptions,settings.selectedWalletAddress);
  const enabled=Boolean(settings.enabled);
  const power=$("trackerPower");
  power.textContent=enabled?"Остановить трекер":"Запустить трекер";
  power.classList.toggle("stopped",!enabled);
  power.setAttribute("aria-pressed",String(enabled));
  const roster=snapshot.roster ?? {};
  $("rosterCount").textContent=`${roster.identities ?? "…"} identities · ${roster.wallets ?? "…"} wallets`;
  const rosterState=roster.status==="ERROR"
    ? `Ошибка обновления: ${health.rosterError ?? "не удалось подключить список"}`
    : `Локальный Axiom Trades · ${roster.wallets ?? "…"} кошельков в списке`;
  $("rosterState").textContent=rosterState;
  for (const id of ids) {
    const el=$(id); if (!el) continue;
    if (el.type==="checkbox") el.checked=Boolean(settings[id]);
    else if (document.activeElement!==el && !(convergenceDraftDirty && id==="minDistinctIdentities"))
      el.value=settings[id] ?? "";
  }
  const oneWallet=Boolean(settings.selectedWalletAddress);
  $("singleEntryToggleRow").hidden=oneWallet;
  $("convergenceToggleRow").hidden=oneWallet;
  $("convergenceThresholds").hidden=oneWallet;
  $("applyConvergence").disabled=oneWallet;
  $("convergenceEnabled").disabled=oneWallet;
  $("convergenceEnabled").checked=!oneWallet&&Boolean(settings.convergenceEnabled);
  $("openConvergenceTab").disabled=oneWallet;
  $("openConvergenceTab").checked=oneWallet||Boolean(settings.openConvergenceTab);
  $("openSignalTitle").textContent=oneWallet?"Открывать монету при покупке":"Открывать монету при конвергенции";
  $("openSignalDescription").textContent=oneWallet
    ? "В режиме одного кошелька открывается автоматически"
    : "Один переход Axiom при срабатывании сигнала";
  if (document.activeElement!==$("windowSec") && !convergenceDraftDirty)
    $("windowSec").value=Number(settings.windowMs ?? 5000)/1000;
  $("convergenceOpenMode").disabled=!oneWallet&&!settings.openConvergenceTab;
  if (!convergenceDraftDirty) {
    $("convergenceState").textContent=oneWallet
      ? "Один кошелёк · без конвергенции"
      : `Применено: ${Math.max(2,Number(settings.minDistinctIdentities)||2)} / ${Number(settings.windowMs ?? 5000)/1000} сек`;
    $("convergenceState").classList.remove("pending");
  }

  const feed=applyStatus("feedStatus",health.connection,health.error ?? health.source ?? "");
  applyStatus("entryStatus",!enabled ? "STOPPED" : roster.status==="ERROR" ? "ERROR" : feed === "LIVE" ? "AXIOM" : "SYNC",
    feed === "LIVE" ? (oneWallet ? "BUY выбранного адреса · без конвергенции" : "Покупки из видимой ленты Axiom в обоих режимах") :
      (health.error ?? "Ожидание подключения к Axiom Pulse"));
  const pill=$("connectionPill"); pill.textContent=feed; pill.className="connection "+feed.toLowerCase();
  pill.title=health.error ?? health.source ?? "Axiom Trades · local";
  $("sourceName").textContent=String(health.source ?? "Axiom Trades · local");
  const devStatus = !settings.devEnabled ? "STOPPED" :
    health.devCoverage === "AXIOM_DEV_TOKENS_V5" && health.devConnection === "LIVE" ? "AXIOM" :
    health.devCoverage === "GLOBAL_EXACT" ? "EXACT" :
    health.devConnection === "LIVE" ? "PARTIAL" : (health.devConnection ?? "SYNC");
  applyStatus("devStatus", devStatus, health.devReason ?? "");
  $("devReason").textContent = !settings.devEnabled ? "Подсветка дева выключена" :
    health.devCoverage === "AXIOM_DEV_TOKENS_V5"
      ? "Axiom DEV: прошлые запуски, ATH и migration напрямую из Axiom — без DEV-сервера"
      : health.devCoverage === "GLOBAL_EXACT" ? "Полная история подтверждена" :
      ["BASELINE_GAP_SCOPED_PER_CREATOR", "PRIOR_HISTORY_CROSSES_UNVERIFIED_GAP"].includes(health.devReason)
        ? "История частичная: если данных мало, сигнал остаётся неизвестным" :
        `Источник истории: ${health.devReason ?? "ожидание"}`;
  $("devQuote").textContent = health.devCoverage === "AXIOM_DEV_TOKENS_V5"
    ? `Порог DEV: ATH ≥ $${Math.round(Number(settings.minPeakMarketCapUsd ?? 15000)).toLocaleString("en-US")} · USD напрямую из Axiom`
    : health.axiomSolUsd
      ? `Курс Axiom: $${Number(health.axiomSolUsd).toFixed(2)} за SOL`
      : "Курс Axiom ещё не получен";

  renderSignals(snapshot.signals, feed);
}
async function refresh(){
  const revision=signalRevision;
  const snapshot=await chrome.runtime.sendMessage({type:"PULSE_PANEL_GET"});
  if(revision!==signalRevision && lastPushedSignals) snapshot.signals=lastPushedSignals;
  render(snapshot);
}
function positiveInt(value,fallback,max=Number.MAX_SAFE_INTEGER){
  const n=Math.trunc(Number(value)); return Number.isFinite(n)&&n>=1?Math.min(n,max):fallback;
}
function showSaved(){
  const el=$("saveState"); el.classList.add("show"); clearTimeout(saveTimer);
  saveTimer=setTimeout(()=>el.classList.remove("show"),900);
}
function savePatch(patch){
  saveQueue=saveQueue.catch(()=>{}).then(async()=>{
    const result=await chrome.runtime.sendMessage({type:"PULSE_SETTINGS",patch});
    if(result?.error)throw new Error(result.error);
    showSaved();
    await refresh();
  });
  return saveQueue;
}
for(const id of ids){
  if(id==="minDistinctIdentities")continue;
  $(id).addEventListener("change",()=>{
    const el=$(id);
    const patch=id==="minPeakMarketCapUsd"
      ? {[id]:positiveInt(el.value,15000,10000000)}
      : ["convergenceOpenMode","selectedWalletAddress"].includes(id) ? {[id]:el.value} : {[id]:el.checked};
    if(id==="openConvergenceTab" && el.checked){patch.convergenceEnabled=true;$("convergenceEnabled").checked=true;}
    if(id==="convergenceEnabled" && !el.checked){patch.openConvergenceTab=false;$("openConvergenceTab").checked=false;}
    void savePatch(patch).catch((error)=>{$("convergenceState").textContent=String(error?.message??error);});
  });
}
$("trackerPower").addEventListener("click",async()=>{
  const button=$("trackerPower");
  button.disabled=true;
  try{await savePatch({enabled:!$("enabled").checked});}
  catch(error){$("convergenceState").textContent=String(error?.message??error);}
  finally{button.disabled=false;}
});
for(const id of ["minDistinctIdentities","windowSec"])
  $(id).addEventListener("input",()=>{
    convergenceDraftDirty=true;
    $("convergenceState").textContent="Изменения не применены";
    $("convergenceState").classList.add("pending");
  });
$("applyConvergence").addEventListener("click",async()=>{
  const button=$("applyConvergence");
  button.disabled=true;
  const people=Math.max(2,positiveInt($("minDistinctIdentities").value,2,20));
  const seconds=Number($("windowSec").value);
  const windowMs=Math.round(Math.min(60,Math.max(.1,Number.isFinite(seconds)?seconds:5))*1000);
  try{
    await savePatch({minDistinctIdentities:people,windowMs});
    convergenceDraftDirty=false;
    $("minDistinctIdentities").value=people;
    $("windowSec").value=windowMs/1000;
    $("convergenceState").textContent=`Применено: ${people} / ${windowMs/1000} сек`;
    $("convergenceState").classList.remove("pending");
  }catch(error){$("convergenceState").textContent=String(error?.message??error);}
  finally{button.disabled=false;}
});
$("previewSingleSound").addEventListener("click",()=>chrome.runtime.sendMessage({type:"PULSE_TEST_SOUND",kind:"SINGLE_ENTRY"}));
$("previewConvergenceSound").addEventListener("click",()=>chrome.runtime.sendMessage({type:"PULSE_TEST_SOUND",kind:"CONVERGENCE"}));
$("clear").addEventListener("click",async()=>{await chrome.runtime.sendMessage({type:"PULSE_CLEAR"});await refresh();});
$("rosterToggle").addEventListener("click",async()=>{
  $("rosterEditor").hidden=false;
  const current=await chrome.runtime.sendMessage({type:"PULSE_GET_ROSTER"});
  $("rosterInput").value=current?.rows?JSON.stringify(current.rows,null,2):"";
  $("rosterError").textContent="";
  $("rosterInput").focus();
});
$("rosterCancel").addEventListener("click",()=>{$("rosterEditor").hidden=true;$("rosterError").textContent="";});
$("rosterFile").addEventListener("change",async()=>{
  const file=$("rosterFile").files?.[0];
  if(!file)return;
  if(file.size>256*1024){$("rosterError").textContent="Файл слишком большой (максимум 256 КБ)";return;}
  try{$("rosterInput").value=await file.text();$("rosterError").textContent="";}
  catch(error){$("rosterError").textContent=String(error?.message??"Не удалось прочитать файл");}
});
$("rosterApply").addEventListener("click",async()=>{
  const button=$("rosterApply");
  button.disabled=true;
  $("rosterError").textContent="";
  try{
    const rows=validateAxiomWallets(JSON.parse($("rosterInput").value));
    const result=await chrome.runtime.sendMessage({type:"PULSE_ROSTER_REPLACE",rows});
    if(!result?.ok)throw new Error(result?.error??"Не удалось обновить список");
    $("rosterEditor").hidden=true;
    await refresh();
  }catch(error){$("rosterError").textContent=error instanceof SyntaxError?"Неверный JSON: вставьте полный массив Axiom":String(error?.message??error);}
  finally{button.disabled=false;}
});
refresh(); setInterval(refresh,1500);
chrome.runtime.onMessage?.addListener((message) => {
  if (message.type === "PULSE_SIGNAL_UPDATE") {
    signalRevision += 1;
    lastPushedSignals = message.signals;
    renderSignals(message.signals);
  }
});
