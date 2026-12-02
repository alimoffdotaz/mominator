import { ANCHOR_LBL, FORMS, FREQS, PRIO_LABEL, PRIO_TAG, PR_NAMES, PURPOSES_UNIQUE, TYPES } from './src/constants.js';
import { addM, ds, hijri, nowM, t2m } from './src/date-time.js';
import { debounce } from './src/debounce.js';
import { createAuthUI } from './src/auth-ui.js';
import { createNotificationService } from './src/notifications.js';
import { calcPrayers, distanceToKaabaKm, qiblaB } from './src/prayer-calculations.js';
import { DATA_VERSION, STORAGE_KEYS, storageGet, storageRemove, storageSet } from './src/storage.js';
import { createTaskModalModule } from './src/task-modal.js';
import { createTasbihModule } from './src/tasbih.js';
import { transliterateArabic, transliterationFor } from './src/transliteration.js';

// ═══════════════════════════════════════════════════
// DATA
// ═══════════════════════════════════════════════════
// ═══════════════════════════════════════════════════
// SUPABASE CONFIG
// ═══════════════════════════════════════════════════
const SB_URL = 'https://vagivwibdvpqnvxrhhmw.supabase.co';
const SB_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InZhZ2l2d2liZHZwcW52eHJoaG13Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzcyOTEzNzQsImV4cCI6MjA5Mjg2NzM3NH0.HFUN0JvSP4zHvNZi8B7dG1__7Fd1Usg9l_D38zZrA1w';

// ═══════════════════════════════════════════════════
// SUPABASE AUTH
// ═══════════════════════════════════════════════════
let currentUser = null; // { id, email, access_token }

async function sbAuth(endpoint, body){
  let r;
  try{
    r = await fetch(`${SB_URL}/auth/v1/${endpoint}`, {
      method: 'POST',
      headers: { 'apikey': SB_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
  }catch(e){
    const err = new Error('auth_network');
    err.cause = e;
    throw err;
  }
  let data;
  try{
    data = await r.json();
  }catch{
    data = {};
  }
  return data;
}

async function authSignUp(email, password){
  return sbAuth('signup', { email, password });
}

async function authSignIn(email, password){
  return sbAuth('token?grant_type=password', { email, password });
}

async function authSignOut(){
  if(!currentUser) return;
  await fetch(`${SB_URL}/auth/v1/logout`, {
    method: 'POST',
    headers: { 'apikey': SB_KEY, 'Authorization': 'Bearer ' + currentUser.access_token }
  });
  currentUser = null;
  storageRemove(STORAGE_KEYS.session);
  showAuthScreen();
}

async function authGetUser(token){
  const r = await fetch(`${SB_URL}/auth/v1/user`, {
    headers: { 'apikey': SB_KEY, 'Authorization': 'Bearer ' + token }
  });
  return r.json();
}

async function authRefresh(refresh_token){
  return sbAuth('token?grant_type=refresh_token', { refresh_token });
}

function saveSession(data){
  const session = {
    access_token:  data.access_token,
    refresh_token: data.refresh_token,
    user_id:       data.user?.id || data.id,
    email:         data.user?.email || data.email,
    expires_at:    Date.now() + (data.expires_in || 3600) * 1000
  };
  storageSet(STORAGE_KEYS.session, session);
  currentUser = session;
  // Update sbGet/sbSet to use real token
  updateSbHeaders();
}

function updateSbHeaders(){
  // Headers updated dynamically via currentUser in sbGet/sbSet
}

// Override sbGet/sbSet to use currentUser token
async function sbGet(table){
  if(!currentUser) return null;
  try {
    const r = await fetch(`${SB_URL}/rest/v1/${table}?user_id=eq.${encodeURIComponent(currentUser.user_id)}&select=data`, {
      headers: { 'apikey': SB_KEY, 'Authorization': 'Bearer ' + currentUser.access_token }
    });
    const rows = await r.json();
    return rows?.[0]?.data ?? null;
  } catch(e){ return null; }
}

async function sbSet(table, data){
  if(!currentUser) return;
  try {
    await fetch(`${SB_URL}/rest/v1/${table}`, {
      method: 'POST',
      headers: {
        'apikey': SB_KEY, 'Authorization': 'Bearer ' + currentUser.access_token,
        'Content-Type': 'application/json', 'Prefer': 'resolution=merge-duplicates'
      },
      body: JSON.stringify({ user_id: currentUser.user_id, data, updated_at: new Date().toISOString() })
    });
  } catch(e){}
}

// Debounce cloud sync — don't spam on every tap
let syncTimers = {};
function syncToCloud(table, data){
  clearTimeout(syncTimers[table]);
  syncTimers[table] = setTimeout(() => sbSet(table, data), 1500);
}

function ensureStateIntegrity(){
  if(!settings || typeof settings!=='object') settings = { notifAhead:10 };
  settings.notifAhead = Number.isFinite(+settings.notifAhead) ? +settings.notifAhead : 10;
  if(typeof settings.nightMode!=='boolean') settings.nightMode = true;
  if(!settings.quietHours || typeof settings.quietHours!=='object') settings.quietHours = { start:'23:00', end:'05:00' };
  if(!settings.reminderCooldownMin) settings.reminderCooldownMin = 30;
  if(!Array.isArray(tasks)) tasks = [];
  if(!completions || typeof completions!=='object') completions = {};
  tasks = tasks.filter(Boolean).map(t=>({ remind:0, purposes:[], ...t }));
}

function migrateData(){
  const version = Number(localStorage.getItem(STORAGE_KEYS.dataVersion) || 0);
  if(version < 1){
    if(settings && typeof settings==='object' && settings.notifAhead==null) settings.notifAhead = 10;
  }
  if(version < 2){
    settings = settings || {};
    settings.quietHours = settings.quietHours || { start:'23:00', end:'05:00' };
    settings.nightMode = typeof settings.nightMode==='boolean' ? settings.nightMode : true;
    settings.reminderCooldownMin = settings.reminderCooldownMin || 30;
  }
  localStorage.setItem(STORAGE_KEYS.dataVersion, String(DATA_VERSION));
}

let tasks       = storageGet(STORAGE_KEYS.tasks, []);
let completions = storageGet(STORAGE_KEYS.completions, {});
let settings    = storageGet(STORAGE_KEYS.settings, {notifAhead:10});
let prayers     = null;
let editingId=null, selPrioVal='sunnah', curPage='today', filterPanelOpen=false;
let selPurposes=new Set(), activeFilters={freq:'',type:'',purpose:'',prio:''};
let notifTimers=[];

migrateData();
ensureStateIntegrity();

if(!tasks.length){
  const td=ds();
  tasks=[
    // ── Ежедневные ваджиб-намазы (шиитский фикх) ──
    {id:1,  name:'Намаз Фаджр',            arabic:'صلاة الفجر',              type:'salah',    form:'physical',   purposes:['general'],              priority:'fard',     freq:'daily',  anchor:'after_fajr',    ts:'',te:'06:40',ds:'',de:'',dayspec:'',short:'2 ракаата ваджиб. Время: от рассвета до восхода солнца',desc:'По шиитскому фикху Зухр и Аср, а также Магриб и Иша объединяются. Фаджр совершается отдельно.',remind:10,streak:null,showToday:false},
    {id:2,  name:'Нафиля Фаджра',           arabic:'نافلة الفجر',             type:'salah',    form:'physical',   purposes:['general','iman'],        priority:'mustahabb',freq:'daily',  anchor:'before_fajr',   ts:'',te:'',ds:'',de:'',dayspec:'',short:'2 ракаата — читается непосредственно до начала намаза Фаджр',desc:'Мустахаб по шиитскому фикху. Читается после истигфара на рассвете.',remind:5,streak:null,showToday:false},
    {id:3,  name:'Намаз Зухр и Аср',        arabic:'صلاة الظهر والعصر',       type:'salah',    form:'physical',   purposes:['general'],              priority:'fard',     freq:'daily',  anchor:'after_dhuhr',   ts:'',te:'15:30',ds:'',de:'',dayspec:'',short:'4+4 ракаата ваджиб. Зухр и Аср объединяются (джама) — отличие от суннитского фикха',desc:'По шиитскому фикху объединение Зухра и Аср без уважительной причины — допустимо и практикуется.',remind:10,streak:null,showToday:false},
    {id:4,  name:'Намаз Магриб и Иша',      arabic:'صلاة المغرب والعشاء',     type:'salah',    form:'physical',   purposes:['general'],              priority:'fard',     freq:'daily',  anchor:'after_maghrib', ts:'',te:'23:59',ds:'',de:'',dayspec:'',short:'3+4 ракаата ваджиб. Магриб и Иша объединяются (джама)',desc:'По шиитскому фикху объединение Магриба и Иша допустимо. Нафиля Магриба (4 р.) читается после Иша.',remind:10,streak:null,showToday:false},
    // ── Нафиля (мустахаб-намазы) ──
    {id:5,  name:'Нафиля Зухра и Аср',      arabic:'نافلة الظهر والعصر',      type:'salah',    form:'physical',   purposes:['general','iman'],        priority:'mustahabb',freq:'daily',  anchor:'before_dhuhr',  ts:'',te:'',ds:'',de:'',dayspec:'',short:'8 ракаатов до Зухра + 8 ракаатов до Аср',desc:'Итого 16 ракаатов нафили днём. Мустахаб по шиитскому фикху.',remind:5,streak:null,showToday:false},
    {id:6,  name:'Нафиля Магриба',           arabic:'نافلة المغرب',            type:'salah',    form:'physical',   purposes:['general','iman'],        priority:'mustahabb',freq:'daily',  anchor:'after_isha',    ts:'',te:'',ds:'',de:'',dayspec:'',short:'4 ракаата — читается после намаза Иша',desc:'По шиитскому фикху нафиля Магриба — 4 ракаата, читается после Иша, а не сразу после Магриба.',remind:0,streak:null,showToday:false},
    {id:7,  name:'Намаз аль-Лейл',          arabic:'صلاة الليل',              type:'salah',    form:'physical',   purposes:['irfan','forgiveness','iman'],priority:'mustahabb',freq:'daily',anchor:'tahajjud',    ts:'',te:'',ds:'',de:'',dayspec:'',short:'11 ракаатов: 8 (нафиля ночи) + 2 (Шафаа) + 1 (Витр)',desc:'Витр в шиитском фикхе — это последний 1 ракаат намаза аль-Лейл, а не отдельный 3-ракаатный намаз. Читается в последнюю треть ночи перед Фаджром.',remind:30,streak:null,showToday:false},
    // ── Зикр и ду'а ──
    {id:8,  name:'Тасбих Захры (с.а.)',      arabic:'تسبيح فاطمة الزهراء',    type:'tasbih',   form:'recitation', purposes:['forgiveness','barakah','iman'],priority:'sunnah',freq:'daily',anchor:'after_isha',   ts:'',te:'',ds:'',de:'',dayspec:'',short:'34× Аллаху Акбар → 33× Альхамдулиллах → 33× Субханаллах',desc:'Именно такой порядок передаётся от Имама Садыка (а): начинается с Аллаху Акбар. Читается после каждого намаза и перед сном.',remind:0,streak:null,showToday:false},
    {id:9,  name:'Утренний зикр',            arabic:'أذكار الصباح',            type:'dhikr',    form:'recitation', purposes:['protection','iman'],     priority:'sunnah',   freq:'daily',  anchor:'after_fajr',    ts:'',te:'',ds:'',de:'',dayspec:'',short:'Зикры и ду\'а после Фаджра по преданиям Ахль аль-Байт (а)',desc:'',remind:5,streak:null,showToday:false},
    {id:10, name:'Вечерний зикр',            arabic:'أذكار المساء',            type:'dhikr',    form:'recitation', purposes:['protection','anxiety'],  priority:'sunnah',   freq:'daily',  anchor:'before_maghrib',ts:'',te:'',ds:'',de:'',dayspec:'',short:'Зикры до захода солнца по преданиям Ахль аль-Байт (а)',desc:'',remind:10,streak:null,showToday:false},
    {id:11, name:'Чтение Корана',            arabic:'تلاوة القرآن الكريم',    type:'tilawah',  form:'recitation', purposes:['iman','knowledge','shifa'],priority:'sunnah',freq:'daily', anchor:'after_fajr',    ts:'',te:'',ds:'',de:'',dayspec:'',short:'Минимум 1 страница ежедневно',desc:'',remind:0,streak:null,showToday:false},
    // ── Еженедельные ──
    {id:12, name:'Намаз Джумуа',             arabic:'صلاة الجمعة',             type:'salah',    form:'physical',   purposes:['general','community'],   priority:'fard',     freq:'weekly', anchor:'after_dhuhr',   ts:'',te:'',ds:'',de:'',dayspec:'5',short:'Ваджиб в период Гайбата: либо Джумуа (2 р.), либо Зухр (4 р.) — на выбор',desc:'По шиитскому фикху в период Большого Гайбата Имама Махди (а.ф.) Джумуа-намаз является ваджиб тахйири — верующий выбирает между Джумуа и Зухром. Большинство марджа считают Джумуа предпочтительным.',remind:30,streak:null,showToday:false},
    {id:13, name:'Дуа Кумейль',              arabic:'دعاء كميل',               type:'dua',      form:'recitation', purposes:['forgiveness','tawbah','irfan'],priority:'sunnah',freq:'weekly',anchor:'before_maghrib',ts:'',te:'',ds:'',de:'',dayspec:'5',short:'Ночь пятницы — передано от Повелителя Верующих Али ибн Аби Талиба (а)',desc:'Дуа Кумейль передаётся от Имама Али (а) через Кумейля ибн Зияда. Читается в ночь пятницы.',remind:30,streak:null,showToday:false},
    {id:14, name:'Дуа Нудба',                arabic:'دعاء الندبة',             type:'dua',      form:'recitation', purposes:['irfan','iman','hajat'],  priority:'sunnah',   freq:'weekly', anchor:'after_fajr',    ts:'',te:'',ds:'',de:'',dayspec:'5',short:'Утро пятницы — плач по Имаму Махди (а.ф.) и ожидание его зухура',desc:'Читается в утро пятницы. Передаётся от Имама Садыка (а).',remind:10,streak:null,showToday:false},
    // ── Цепочки ──
    {id:15, name:'Дуа Ахд',                  arabic:'دعاء العهد',              type:'dua',      form:'recitation', purposes:['iman','hajat'],          priority:'sunnah',   freq:'streak', anchor:'after_fajr',    ts:'',te:'',ds:td,de:'',dayspec:'',short:'40 утренних намазов подряд после Фаджра',desc:'Тот, кто читает это ду\'а 40 утренних намазов, будет включён в число помощников Имама Махди (а.ф.) — Имам Садык (а)',remind:5,streak:{total:40,start:td,doneDates:[]},showToday:false},
    // ── Зиярат ──
    {id:16, name:'Зиярат Ашура',             arabic:'زيارة عاشوراء',          type:'ziarat',   form:'recitation', purposes:['forgiveness','parents','deceased','irfan'],priority:'sunnah',freq:'daily',anchor:'after_fajr',ts:'',te:'',ds:'',de:'',dayspec:'',short:'С 100 саляватами и 100 ла\'натами. Передан от Имама Бакира (а)',desc:'',remind:0,streak:null,showToday:false},
    {id:17, name:'Зиярат аль-Варис',         arabic:'زيارة الوارث',           type:'ziarat',   form:'recitation', purposes:['irfan','iman'],          priority:'sunnah',   freq:'weekly', anchor:'after_fajr',    ts:'',te:'',ds:'',de:'',dayspec:'1',short:'Зиярат Имама Хусейна (а) в понедельник',desc:'',remind:0,streak:null,showToday:false},
    // ── Прочие обязанности ──
    {id:18, name:'Хумс',                     arabic:'الخمس',                  type:'sadaqah',  form:'physical',   purposes:['barakah','rizq'],        priority:'fard',     freq:'annual', anchor:'',              ts:'',te:'',ds:'',de:'',dayspec:'',short:'1/5 прибыли сверх годовых расходов — ваджиб по шиитскому фикху',desc:'Хумс обязателен по шиитскому фикху. Уплачивается марджа или его представителю.',remind:0,streak:null,showToday:false},
    // ── Ду'а ──
    {id:19, name:'Дуа Тавассуль',            arabic:'دعاء التوسل',             type:'tawassul', form:'recitation', purposes:['hajat','forgiveness'],   priority:'sunnah',   freq:'weekly', anchor:'',              ts:'',te:'',ds:'',de:'',dayspec:'',short:'Обращение через 14 Непорочных (а)',desc:'',remind:0,streak:null,showToday:false},
    {id:20, name:'Дуа за родителей',          arabic:'دعاء للوالدين',           type:'dua',      form:'recitation', purposes:['parents','forgiveness'], priority:'sunnah',   freq:'daily',  anchor:'after_fajr',    ts:'',te:'',ds:'',de:'',dayspec:'',short:'Ежедневное ду\'а за отца и мать',desc:'',remind:0,streak:null,showToday:false},
    {id:21, name:'Дуа за детей',              arabic:'دعاء للأولاد',            type:'dua',      form:'recitation', purposes:['children','protection'], priority:'sunnah',   freq:'daily',  anchor:'after_fajr',    ts:'',te:'',ds:'',de:'',dayspec:'',short:'Защита и благополучие детей',desc:'',remind:0,streak:null,showToday:false},
    {id:22, name:'Истигфар 100 раз',          arabic:'أَسْتَغْفِرُ اللَّهَ',  type:'istigfar', form:'recitation', purposes:['forgiveness','tawbah','rizq'],priority:'sunnah',freq:'daily',anchor:'after_isha',ts:'',te:'',ds:'',de:'',dayspec:'',short:'Астагфируллах × 100 перед сном',desc:'',remind:0,streak:null,showToday:false},
    {id:23, name:'Салят аль-Хаджат',          arabic:'صلاة الحاجة',            type:'salah',    form:'physical',   purposes:['hajat','rizq'],          priority:'sunnah',   freq:'once',   anchor:'',              ts:'',te:'',ds:'',de:'',dayspec:'',short:'Намаз для исполнения нужды — 2 ракаата с особым ду\'а',desc:'',remind:0,streak:null,showToday:false},
    {id:24, name:'Садака в пятницу',          arabic:'الصدقة يوم الجمعة',      type:'sadaqah',  form:'physical',   purposes:['rizq','barakah','deceased'],priority:'sunnah',freq:'weekly',anchor:'',         ts:'',te:'',ds:'',de:'',dayspec:'5',short:'Рекомендуемая садака в день Джумы',desc:'',remind:0,streak:null,showToday:false},
    // ── Траур и памятные дни ──
    {id:25, name:'Траур Ашура (10 Мухаррама)',arabic:'إحياء عاشوراء',          type:'amal',     form:'combined',   purposes:['irfan','community','deceased'],priority:'sunnah',freq:'annual',anchor:'',            ts:'',te:'',ds:'',de:'',dayspec:'',short:'День траура по Имаму Хусейну (а) — зиярат, плач, собрания',desc:'10 Мухаррама — день мученической гибели Имама Хусейна (а) в Кербеле. Для шиитов это день скорби и траура, а не поста. Пост в этот день является порицаемым (макрух) или запрещённым (харам) по мнению ряда марджа.',remind:0,streak:null,showToday:false},
  ];
  saveAll();
}

// ═══════════════════════════════════════════════════
// UTILS
// ═══════════════════════════════════════════════════

function getP(){return prayers||settings.prayers||null}

function anchorT(a){
  const p=getP();if(!p)return null;
  return{before_fajr:addM(p.fajr,-15),after_fajr:addM(p.fajr,10),after_sunrise:addM(p.sunrise,10),before_dhuhr:addM(p.dhuhr,-15),after_dhuhr:addM(p.dhuhr,10),before_asr:addM(p.asr,-15),after_asr:addM(p.asr,10),before_maghrib:addM(p.maghrib,-15),after_maghrib:addM(p.maghrib,10),before_isha:addM(p.isha,-15),after_isha:addM(p.isha,10),midnight_shia:p.midnight||'00:00',tahajjud:p.tahajjud||addM(p.fajr,-45)}[a]||null;
}
function tTime(t){return t.anchor?anchorT(t.anchor):t.ts||null}
function isDone(t){return(completions[t.id]||[]).includes(ds())}

function isToday(t){
  const dow=new Date().getDay();
  if(t.freq==='daily')return true;
  if(t.freq==='streak'){const s=t.streak;if(!s)return false;const diff=Math.floor((Date.now()-new Date(s.start).getTime())/86400000);return diff>=0&&diff<s.total}
  if(t.freq==='weekly'){if(!t.dayspec)return false;return t.dayspec.split(',').map(x=>+x.trim()).includes(dow)}
  if(t.freq==='monthly'){if(!t.dayspec)return false;return t.dayspec.split(',').map(x=>+x.trim()).includes(new Date().getDate())}
  if(t.freq==='once')return!t.ds||t.ds===ds();
  return false;
}

function taskStatus(t){
  if(isDone(t))return'done';
  const tm=tTime(t),en=t.te,now=nowM();
  if(!tm)return'upcoming';
  const sm=t2m(tm),em=t2m(en);
  if(em&&now>em)return'overdue';
  if(now>=sm&&(!em||now<=em))return'active';
  if(sm-now<=30&&sm>now)return'imminent';
  return'upcoming';
}

function saveAll(){
  storageSet(STORAGE_KEYS.tasks, tasks);
  storageSet(STORAGE_KEYS.completions, completions);
  storageSet(STORAGE_KEYS.settings, settings);
  syncToCloud('mz_tasks',       tasks);
  syncToCloud('mz_completions', completions);
  syncToCloud('mz_settings',    settings);
}

function toggle(id){
  const t=tasks.find(x=>x.id===id);if(!t)return;
  const d=ds();
  if(!completions[id])completions[id]=[];
  const i=completions[id].indexOf(d);
  if(i>=0){completions[id].splice(i,1);if(t.streak)t.streak.doneDates=t.streak.doneDates.filter(x=>x!==d)}
  else{completions[id].push(d);if(t.streak&&!t.streak.doneDates.includes(d))t.streak.doneDates.push(d)}
  saveAll();renderAll();
}

// ═══════════════════════════════════════════════════
// PRAYER TIMES UI
// ═══════════════════════════════════════════════════
function refreshPrayers(){
  document.getElementById('prayers-grid-wrap').innerHTML='<div style="text-align:center;padding:20px;color:var(--text3);font-size:13px">📍 Определяем…</div>';
  if(!navigator.geolocation){loadDefaultPrayers();return}
  navigator.geolocation.getCurrentPosition(pos=>{
    const{latitude:lat,longitude:lng}=pos.coords;
    settings.location={lat,lng};
    const p=calcPrayers(lat,lng,new Date());
    prayers=p;settings.prayers=p;saveAll();
    reverseGeo(lat,lng).then(n=>{const el=document.getElementById('loc-name');if(el)el.textContent=n});
    renderPrayerUI(p);renderAll();scheduleNotifs();
  },()=>loadDefaultPrayers());
}

async function reverseGeo(lat,lng){
  try{const r=await fetch(`https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lng}&format=json`);const d=await r.json();return d.address?.city||d.address?.town||`${lat.toFixed(1)}, ${lng.toFixed(1)}`}
  catch{return`${lat.toFixed(1)}, ${lng.toFixed(1)}`}
}

function loadDefaultPrayers(){
  const p=settings.prayers||(()=>{const p=calcPrayers(40.4093,49.8671,new Date());settings.prayers=p;prayers=p;saveAll();document.getElementById('loc-name').textContent='Баку (по умолчанию)';return p})();
  prayers=p;renderPrayerUI(p);
}

let prayerExpanded = false;

function tglPrayers(){
  prayerExpanded = !prayerExpanded;
  const exp = document.getElementById('pc-expanded');
  const chv = document.getElementById('pc-chevron');
  if(exp) exp.style.display = prayerExpanded ? 'block' : 'none';
  if(chv) chv.style.transform = prayerExpanded ? 'rotate(90deg)' : '';
}

function renderPrayerUI(p){
  const nm = nowM();
  let ci = -1;
  PR_NAMES.forEach((pr,i)=>{
    const m=t2m(p[pr.k]), nxt=i<PR_NAMES.length-1?t2m(p[PR_NAMES[i+1].k]):1440;
    if(nm>=m && nm<nxt) ci=i;
  });

  // ── Compact row ──
  const compactText = document.getElementById('pc-compact-text');
  const compactSub  = document.getElementById('pc-compact-sub');
  const nextPill    = document.getElementById('pc-next-pill');
  const nextName    = document.getElementById('pc-next-name');
  const nextTime    = document.getElementById('pc-next-time');

  if(compactText && nextPill){
    // Find next prayer
    const nextIdx = ci >= 0 ? ci + 1 : PR_NAMES.findIndex(pr => t2m(p[pr.k]) > nm);
    const curPr   = ci >= 0 ? PR_NAMES[ci] : null;
    const nxtPr   = nextIdx >= 0 && nextIdx < PR_NAMES.length ? PR_NAMES[nextIdx] : null;

    if(curPr && nxtPr){
      const minLeft = t2m(p[nxtPr.k]) - nm;
      const h = Math.floor(minLeft/60), m2 = minLeft%60;
      const timeLeft = h > 0 ? `${h} ч ${m2} мин` : `${minLeft} мин`;
      compactText.textContent = `Сейчас — ${curPr.n}`;
      compactSub.textContent  = `До ${nxtPr.n} осталось ${timeLeft}`;
      nextName.textContent = nxtPr.n;
      nextTime.textContent = p[nxtPr.k];
      nextPill.style.display = 'block';
    } else if(nxtPr){
      // Before fajr
      const minLeft = t2m(p[nxtPr.k]) - nm;
      const h = Math.floor(minLeft/60), m2 = minLeft%60;
      compactText.textContent = `До Фаджра`;
      compactSub.textContent  = h > 0 ? `${h} ч ${m2} мин` : `${minLeft} мин`;
      nextName.textContent = 'Фаджр';
      nextTime.textContent = p.fajr;
      nextPill.style.display = 'block';
    } else {
      // After isha
      compactText.textContent = `Намаз Иша`;
      compactSub.textContent  = 'Ночное время';
      nextPill.style.display  = 'none';
    }
  }

  // ── Expanded grid ──
  document.getElementById('prayers-grid-wrap').innerHTML =
    `<div class="prayers-grid">${PR_NAMES.map((pr,i)=>{
      const cls = i===ci?'current': nm>t2m(p[pr.k])?'passed': i===ci+1?'next-p':'';
      return `<div class="prayer-cell ${cls}"><div class="pce-name">${pr.n}</div><div class="pce-time">${p[pr.k]||'--:--'}</div></div>`;
    }).join('')}</div>`;
}

// ── QIBLA ──
const GEO_OPTS = { enableHighAccuracy: false, maximumAge: 300000, timeout: 25000 };

let qiblaBearing = null;
let compassHeading = null;
let compassListening = false;

function updateQiblaNeedle(){
  if(qiblaBearing===null)return;
  const relative=(qiblaBearing-(compassHeading??0)+360)%360;
  const needle=document.getElementById('qibla-needle');
  if(needle)needle.style.transform=`rotate(${relative}deg)`;
  if(compassHeading!==null){
    document.getElementById('qibla-desc').textContent='Динамический компас включён. Поворачивайте телефон, пока зелёная стрелка не укажет вверх.';
  }
}

function handleDeviceOrientation(event,forceAbsolute=false){
  let heading=Number.isFinite(event.webkitCompassHeading)?event.webkitCompassHeading:null;
  if(heading===null&&(forceAbsolute||event.absolute)&&Number.isFinite(event.alpha))heading=(360-event.alpha)%360;
  if(heading===null)return;
  compassHeading=(heading+360)%360;
  updateQiblaNeedle();
}

async function startQiblaCompass(){
  if(!('DeviceOrientationEvent' in window))throw new Error('compass_unavailable');
  if(typeof DeviceOrientationEvent.requestPermission==='function'){
    const permission=await DeviceOrientationEvent.requestPermission();
    if(permission!=='granted')throw new Error('compass_permission_denied');
  }
  if(!compassListening){
    window.addEventListener('deviceorientation',handleDeviceOrientation,true);
    window.addEventListener('deviceorientationabsolute',(event)=>handleDeviceOrientation(event,true),true);
    compassListening=true;
  }
}

function calcQibla(){
  const btn = document.getElementById('qibla-calc-btn');
  if (btn) btn.textContent = '📍 Определяем…';
  startQiblaCompass().catch((error)=>{
    console.warn('[qibla] compass unavailable',error);
    const desc=document.getElementById('qibla-desc');
    if(desc)desc.textContent='Датчик компаса недоступен или разрешение не выдано. Можно ориентироваться по направлению от севера.';
  });
  if(!navigator.geolocation){
    document.getElementById('qibla-desc').textContent='Геолокация недоступна в браузере';
    if (btn) btn.textContent='📍 Определить Киблу';
    return;
  }
  navigator.geolocation.getCurrentPosition(
    (pos)=>{
      try {
        const { latitude: lat, longitude: lng } = pos.coords;
        qiblaBearing = qiblaB(lat, lng);
        const dirs = ['С','СВ','В','ЮВ','Ю','ЮЗ','З','СЗ'];
        const dirLabel = dirs[Math.round(qiblaBearing / 45) % 8];
        const dist = distanceToKaabaKm(lat, lng);
        updateQiblaNeedle();
        document.getElementById('qibla-deg').textContent=qiblaBearing.toFixed(1)+'°';
        document.getElementById('qibla-dir').textContent=`Направление: ${dirLabel} от севера`;
        if(compassHeading===null)document.getElementById('qibla-desc').textContent='Направление рассчитано от севера. Разрешите доступ к датчику телефона для динамической стрелки.';
        document.getElementById('qibla-dist').textContent=dist.toLocaleString();
        if (btn) btn.textContent='🔄 Обновить';
      } catch (e) {
        document.getElementById('qibla-desc').textContent='Ошибка расчёта. Попробуйте ещё раз.';
        if (btn) btn.textContent='📍 Попробовать снова';
      }
    },
    ()=>{
      document.getElementById('qibla-desc').textContent='Не удалось получить геолокацию. Разрешите доступ в настройках браузера.';
      if (btn) btn.textContent='📍 Попробовать снова';
    },
    GEO_OPTS
  );
}

// ═══════════════════════════════════════════════════
// RENDER TODAY
// ═══════════════════════════════════════════════════
let todayShowAll = false;

function isVisibleToday(t){
  // Tasks without any time anchor show only if flag is set
  const hasTime = t.anchor || t.ts;
  if(!hasTime) return !!t.showToday;
  return true;
}

function renderToday(){
  const now=new Date();
  document.getElementById('today-date').textContent=now.toLocaleDateString('ru-RU',{weekday:'long',day:'numeric',month:'long'});
  document.getElementById('today-sub').textContent=hijri(now)+' · Джафари';
  const p=getP();if(p)renderPrayerUI(p);else loadDefaultPrayers();

  const td=tasks.filter(t=>isToday(t)&&isVisibleToday(t));
  const trackable=td.filter(t=>!isObligatory(t));
  const doneCount=trackable.filter(isDone).length,total=trackable.length;
  const pct=total?Math.round(doneCount/total*100):0;
  const c=163.4;
  document.getElementById('pring-fill').style.strokeDashoffset=c-c*pct/100;
  document.getElementById('pring-pct').textContent=pct+'%';

  if(!td.length){
    document.getElementById('today-content').innerHTML='<div class="empty"><span class="ei">🕌</span><p>Нет ритуалов на сегодня.<br>Нажмите <b>+</b> чтобы добавить</p></div>';
    return;
  }

  const byTime=arr=>[...arr].sort((a,b)=>(t2m(tTime(a))??9999)-(t2m(tTime(b))??9999));
  const getSK=t=>{
    if(isObligatory(t)){const s=taskStatus(t);return s==='active'?'active':s==='imminent'?'imminent':'upcoming';}
    return isDone(t)?'done':taskStatus(t);
  };

  // Split: not-done (active feed) vs done
  const notDone=byTime(td.filter(t=>isObligatory(t)||!isDone(t)));
  const doneList=byTime(td.filter(t=>!isObligatory(t)&&isDone(t)));

  const PREVIEW=4;
  const preview=notDone.slice(0,PREVIEW);
  const rest=notDone.slice(PREVIEW);
  const hiddenCount=rest.length+doneList.length;

  let html='';

  // Always show 4 preview cards — no section headers, clean chronological list
  preview.forEach(t=>{ html+=cardHTML(t,getSK(t)); });

  if(!todayShowAll && hiddenCount>0){
    html+=`<button data-action="today-show-all" style="width:100%;margin-top:4px;padding:12px;background:var(--n50);border:1.5px solid var(--border);border-radius:var(--r);font-family:'Outfit',sans-serif;font-size:13px;font-weight:600;color:var(--text3);cursor:pointer;display:flex;align-items:center;justify-content:center;gap:8px;transition:all .2s">
      Показать все <span style="background:var(--n200);border-radius:20px;padding:1px 9px;font-size:12px">${hiddenCount}</span>
    </button>`;
  }

  if(todayShowAll){
    // Group remaining by status with section headers
    const G={overdue:[],active:[],imminent:[],upcoming:[]};
    rest.forEach(t=>{
      const s=isObligatory(t)?(()=>{const st=taskStatus(t);return st==='active'?'active':st==='imminent'?'imminent':'upcoming';})():taskStatus(t);
      (G[s]||G.upcoming).push(t);
    });
    const secs=[{k:'overdue',lbl:'Просрочено',cls:'sl-overdue'},{k:'active',lbl:'Сейчас',cls:'sl-active'},{k:'imminent',lbl:'Скоро',cls:'sl-imminent'},{k:'upcoming',lbl:'Предстоит',cls:'sl-upcoming'}];
    secs.forEach(({k,lbl,cls})=>{
      if(!G[k].length)return;
      html+=`<div class="sec-lbl ${cls}" style="margin-top:16px"><div class="sec-dot"></div>${lbl} <span style="font-weight:400">${G[k].length}</span></div>`;
      G[k].forEach(t=>{html+=cardHTML(t,k);});
    });
    if(doneList.length){
      html+=`<div class="sec-lbl sl-done" style="margin-top:16px"><div class="sec-dot"></div>Выполнено <span style="font-weight:400">${doneList.length}</span></div>`;
      doneList.forEach(t=>{html+=cardHTML(t,'done');});
    }
    html+=`<button data-action="today-show-less" style="width:100%;margin-top:12px;padding:10px;background:transparent;border:1.5px solid var(--border);border-radius:var(--r);font-family:'Outfit',sans-serif;font-size:13px;font-weight:500;color:var(--text3);cursor:pointer;transition:all .2s">Свернуть ↑</button>`;
  }

  document.getElementById('today-content').innerHTML=html;
}

function isObligatory(t){
  // Обязательные намазы — never mark as done, just show time
  return t.priority==='fard'&&t.type==='salah';
}

function cardHTML(t,sk){
  const obligatory=isObligatory(t);
  const done=!obligatory&&isDone(t),tm=tTime(t),now=nowM();
  let cd='';
  if(tm){const sm=t2m(tm),em=t2m(t.te),diff=sm-now;
    if(!obligatory&&sk==='overdue')cd=`<div class="tc-cd c-over">просрочен</div>`;
    else if(sk==='active'){const l=em?em-now:0;cd=`<div class="tc-cd c-active">▶ ${l} мин</div>`}
    else if(diff>0&&diff<=60)cd=`<div class="tc-cd c-soon">через ${diff} мин</div>`;
    else if(diff>60)cd=`<div class="tc-cd">через ${Math.floor(diff/60)}ч ${diff%60}м</div>`}

  const tp=TYPES[t.type];const fm=FORMS[t.form];
  const purposeTags=(t.purposes||[]).slice(0,2).map(pk=>{const p=PURPOSES_UNIQUE.find(x=>x.k===pk);return p?`<span class="tag tg-purpose">${p.icon} ${p.label}</span>`:''}).join('');
  const timeBadge=t.anchor?`<span class="tag tg-anchor">${ANCHOR_LBL[t.anchor]||t.anchor}</span>`:tm?`<span class="tag tg-time">⏰ ${tm}${t.te?' – '+t.te:''}</span>`:'';

  // Obligatory salah: no check, no done state, special left indicator
  if(obligatory){
    const cardCls=['tcard pr-fard',sk==='active'?'s-active':'',sk==='imminent'?'s-imminent':''].filter(Boolean).join(' ');
    // Left side: crescent/mosque icon instead of checkbox
    return`<div class="${cardCls}" style="cursor:default">
      <div style="width:24px;height:24px;border-radius:50%;background:rgba(192,57,43,.12);border:2px solid rgba(192,57,43,.3);flex-shrink:0;margin-top:1px;display:flex;align-items:center;justify-content:center;font-size:13px">🕌</div>
      <div class="tc-body">
        <div class="tc-name">${t.name}${t.arabic?`<span class="tc-ar">${t.arabic}</span>`:''}</div>
        ${(t.arabic||t.transliteration)?`<div class="tc-translit">${transliterationFor(t.arabic,t.transliteration)}</div>`:''}
        <div class="tc-tags">
          <span class="tag tg-fard" style="background:rgba(192,57,43,.15)">Ваджиб</span>
          ${timeBadge}
          ${tp?`<span class="tag tg-type">${tp.icon} ${tp.label}</span>`:''}
        </div>
        ${t.short?`<div style="font-size:12px;color:var(--text3);margin-top:4px">${t.short}</div>`:''}
      </div>
      <div class="tc-right">${cd}
        <div class="tc-actions">
          <button class="tc-btn" data-action="edit-task" data-id="${t.id}">✏️</button>
        </div>
      </div>
    </div>`;
  }

  const cardCls=['tcard',done?'done':`pr-${t.priority}`,!done&&sk==='active'?'s-active':'',!done&&sk==='imminent'?'s-imminent':''].filter(Boolean).join(' ');
  return`<div class="${cardCls}" data-action="toggle-task" data-id="${t.id}">
    <div class="tc-check">${done?'✓':''}</div>
    <div class="tc-body">
      <div class="tc-name">${t.name}${t.arabic?`<span class="tc-ar">${t.arabic}</span>`:''}</div>
      ${(t.arabic||t.transliteration)?`<div class="tc-translit">${transliterationFor(t.arabic,t.transliteration)}</div>`:''}
      <div class="tc-tags">
        <span class="tag ${PRIO_TAG[t.priority]||''}">${PRIO_LABEL[t.priority]||''}</span>
        ${tp?`<span class="tag tg-type">${tp.icon} ${tp.label}</span>`:''}
        ${fm?`<span class="tag tg-form">${fm.icon} ${fm.label}</span>`:''}
        ${timeBadge}
        ${purposeTags}
        ${t.streak?`<span class="tag tg-streak">🔥 ${t.streak.doneDates.length}/${t.streak.total}</span>`:''}
      </div>
      ${t.short?`<div style="font-size:12px;color:var(--text3);margin-top:4px">${t.short}</div>`:''}
      ${t.streak?miniBar(t):''}
    </div>
    <div class="tc-right">${cd}</div>
  </div>`;
}

function miniBar(t){
  const s=t.streak,done=s.doneDates.length,total=s.total,pct=Math.round(done/total*100),td=ds();
  const dots=Array.from({length:Math.min(total,30)},(_,i)=>{const d=new Date(s.start);d.setDate(d.getDate()+i);const dss=ds(d);return`<div class="sd ${s.doneDates.includes(dss)?'done':''} ${dss===td?'today':''}" title="${dss}"></div>`}).join('');
  return`<div class="sbar"><div class="sb-head"><span class="sb-lbl">Цепочка · ${pct}%</span><span class="sb-cnt">${done}/${total} · ост. ${total-done} дн.</span></div><div class="sb-track"><div class="sb-fill" style="width:${pct}%"></div></div><div class="sb-dots">${dots}</div></div>`;
}

// ── STREAKS ──
function renderStreaks(){
  const st=tasks.filter(t=>t.freq==='streak'&&t.streak);
  const el=document.getElementById('streaks-content');
  const heading=`<div class="streaks-heading"><div><h1>Цепочки</h1><p>Отмечайте выполнение каждый день и следите за прогрессом.</p></div><button class="streak-add-btn" data-action="add-streak">＋ Новая цепочка</button></div>`;
  if(!st.length){el.innerHTML=heading+'<div class="empty"><span class="ei">🔥</span><p>Пока нет цепочек.<br>Создайте свою ежедневную цель и отмечайте прогресс.</p></div>';return}
  const td=ds();
  el.innerHTML=heading+st.map(t=>{
    const s=t.streak,done=s.doneDates.length,total=s.total,pct=total?Math.round(done/total*100):0;
    const sorted=[...s.doneDates].sort();let consec=0;
    for(let i=sorted.length-1;i>=0;i--){const e=new Date(s.start);e.setDate(e.getDate()+i);if(sorted[i]===ds(e))consec++;else break}
    const doneTd=isDone(t);
    const dots=Array.from({length:Math.min(total,42)},(_,i)=>{const d=new Date(s.start);d.setDate(d.getDate()+i);const dss=ds(d);return`<div class="sd ${s.doneDates.includes(dss)?'done':''} ${dss===td?'today':''}" title="${dss}"></div>`}).join('');
    const tp=TYPES[t.type];
    return`<div class="streak-hero" data-action="toggle-task" data-id="${t.id}">
      <div class="sh-top">
        <div class="sh-main">
          <div class="sh-name">${t.name}${tp?` <span class="tag tg-type" style="font-size:11px">${tp.icon} ${tp.label}</span>`:''}</div>
          ${t.arabic?`<div class="sh-ar">${t.arabic}</div>`:''}
          ${(t.arabic||t.transliteration)?`<div class="tc-translit">${transliterationFor(t.arabic,t.transliteration)}</div>`:''}
          ${t.short?`<div style="font-size:12px;color:var(--text3);margin-top:4px">${t.short}</div>`:''}
        </div>
        <div class="sh-actions"><button class="sh-edit-btn" data-action="edit-task" data-id="${t.id}" aria-label="Редактировать цепочку ${t.name}" title="Редактировать">✏️</button><div class="sh-check ${doneTd?'done':''}">${doneTd?'✓':''}</div></div>
      </div>
      <div class="sh-stats">
        <div class="sh-stat hl"><div class="sh-num">${done}</div><div class="sh-slbl">Выполнено</div></div>
        <div class="sh-stat"><div class="sh-num" style="color:var(--text3)">${total-done}</div><div class="sh-slbl">Осталось</div></div>
        <div class="sh-stat hl2"><div class="sh-num">${consec}</div><div class="sh-slbl">Подряд</div></div>
        <div class="sh-stat"><div class="sh-num">${total}</div><div class="sh-slbl">Всего</div></div>
      </div>
      <div class="sh-track"><div class="sh-fill" style="width:${pct}%"></div></div>
      <div class="sh-dots">${dots}</div>
      ${t.desc?`<div class="sh-desc">${t.desc}</div>`:''}
    </div>`;
  }).join('');
}

function openStreakModal(){
  openModal();
  document.getElementById('f-freq').value='streak';
  document.getElementById('f-sn').value='40';
  document.getElementById('f-ss').value=ds();
  onFreqChange();
  document.getElementById('f-name').focus();
}

// ═══════════════════════════════════════════════════
// CATALOG WITH SMART FILTERS
// ═══════════════════════════════════════════════════
let filterOpen=false;
const fState={freq:'',type:'',purpose:'',prio:''};
const debouncedRenderCatalog = debounce(()=>renderCatalog(), 200);
let lastActionAt = 0;
let lastActionKey = '';
/** Ignores double-taps on the same task (Today / Streaks). */
const toggleTaskCooldownMs = new Map();

function renderCatalogFilters(){
  // Freq chips
  document.getElementById('freq-chips').innerHTML=[{v:'',l:'Все'},...Object.entries(FREQS).map(([v,l])=>({v,l}))].map(f=>`<button class="chip freq-chip ${fState.freq===f.v?'active':''}" data-action="set-filter" data-key="freq" data-value="${f.v}">${f.l}</button>`).join('');
  // Type chips
  document.getElementById('type-chips').innerHTML=[{v:'',icon:'',label:'Все'},...Object.entries(TYPES).map(([v,t])=>({v,...t}))].map(t=>`<button class="chip type-chip ${fState.type===t.v?'active':''}" data-action="set-filter" data-key="type" data-value="${t.v}">${t.icon?t.icon+' ':''}${t.label}</button>`).join('');
  // Purpose chips
  document.getElementById('purpose-chips').innerHTML=[{k:'',icon:'',label:'Все'},...PURPOSES_UNIQUE].map(p=>`<button class="chip purpose-chip ${fState.purpose===p.k?'active':''}" data-action="set-filter" data-key="purpose" data-value="${p.k}">${p.icon?p.icon+' ':''}${p.label}</button>`).join('');
  // Prio chips
  document.getElementById('prio-chips').innerHTML=[{v:'',l:'Все'},...Object.entries(PRIO_LABEL).map(([v,l])=>({v,l}))].map(p=>`<button class="chip prio-chip ${fState.prio===p.v?'active':''}" data-action="set-filter" data-key="prio" data-value="${p.v}">${p.l}</button>`).join('');

  // Active count
  const cnt=Object.values(fState).filter(v=>v).length;
  const countEl=document.getElementById('filter-count');
  countEl.textContent=cnt;countEl.style.display=cnt?'inline':'none';
  document.getElementById('filter-toggle-btn').classList.toggle('has-filters',cnt>0);
}

function setFilter(key,val){debouncedRenderCatalog.cancel();fState[key]=val;renderCatalog()}
function clearAllFilters(){debouncedRenderCatalog.cancel();Object.keys(fState).forEach(k=>fState[k]='');document.getElementById('search-inp').value='';renderCatalog()}
function toggleFilterPanel(){filterOpen=!filterOpen;document.getElementById('filter-panel').classList.toggle('hidden',!filterOpen)}

function onSearch(){
  const v=document.getElementById('search-inp').value;
  document.getElementById('search-clear').classList.toggle('visible',v.length>0);
  debouncedRenderCatalog();
}
function clearSearch(){debouncedRenderCatalog.cancel();document.getElementById('search-inp').value='';document.getElementById('search-clear').classList.remove('visible');renderCatalog()}

function renderCatalog(){
  renderCatalogFilters();
  const q=(document.getElementById('search-inp').value||'').toLowerCase();
  let filtered=tasks.filter(t=>{
    if(fState.freq&&t.freq!==fState.freq)return false;
    if(fState.type&&t.type!==fState.type)return false;
    if(fState.purpose&&!(t.purposes||[]).includes(fState.purpose))return false;
    if(fState.prio&&t.priority!==fState.prio)return false;
    if(q){const match=t.name.toLowerCase().includes(q)||(t.arabic||'').includes(q)||(t.transliteration||transliterateArabic(t.arabic||'')).toLowerCase().includes(q)||(t.short||'').toLowerCase().includes(q)||(t.purposes||[]).some(pk=>PURPOSES_UNIQUE.find(p=>p.k===pk)?.label.toLowerCase().includes(q))||(TYPES[t.type]?.label||'').toLowerCase().includes(q);if(!match)return false}
    return true;
  }).sort((a,b)=>({fard:0,sunnah:1,mustahabb:2}[a.priority]||3)-({fard:0,sunnah:1,mustahabb:2}[b.priority]||3));

  document.getElementById('results-info').innerHTML=`<span class="results-count">${filtered.length} ритуалов</span>`;
  const el=document.getElementById('catalog-content');
  if(!filtered.length){el.innerHTML='<div class="empty"><span class="ei">🔍</span><p>Ничего не найдено.<br><button class="clear-all" data-action="clear-filters">Сбросить фильтры</button></p></div>';return}

  el.innerHTML=filtered.map(t=>{
    const tp=TYPES[t.type],fm=FORMS[t.form];
    const purposeTags=(t.purposes||[]).map(pk=>{const p=PURPOSES_UNIQUE.find(x=>x.k===pk);return p?`<span class="tag tg-purpose">${p.icon} ${p.label}</span>`:''}).join('');
    return`<div class="tcard pr-${t.priority}" style="cursor:default">
      <div class="tc-body">
        <div class="tc-name">${t.name}${t.arabic?`<span class="tc-ar">${t.arabic}</span>`:''}</div>
        ${(t.arabic||t.transliteration)?`<div class="tc-translit">${transliterationFor(t.arabic,t.transliteration)}</div>`:''}
        <div class="tc-tags">
          <span class="tag ${PRIO_TAG[t.priority]||''}">${PRIO_LABEL[t.priority]||''}</span>
          ${tp?`<span class="tag tg-type">${tp.icon} ${tp.label}</span>`:''}
          ${fm?`<span class="tag tg-form">${fm.icon} ${fm.label}</span>`:''}
          <span class="tag tg-freq">${FREQS[t.freq]||t.freq}</span>
          ${t.anchor?`<span class="tag tg-anchor">${ANCHOR_LBL[t.anchor]||t.anchor}</span>`:''}
          ${t.streak?`<span class="tag tg-streak">🔥 ${t.streak.total} дн.</span>`:''}
        </div>
        ${purposeTags?`<div class="tc-tags" style="margin-top:4px">${purposeTags}</div>`:''}
        ${t.short?`<div style="font-size:12px;color:var(--text3);margin-top:4px;line-height:1.5">${t.short}</div>`:''}
      </div>
      <div class="tc-actions" style="opacity:1">
        <button class="tc-btn" data-action="edit-task" data-id="${t.id}">✏️</button>
        <button class="tc-btn del" data-action="delete-task" data-id="${t.id}">🗑</button>
      </div>
    </div>`;
  }).join('');
}

let insightsModPromise = null;
function loadInsightsModule(){
  if(!insightsModPromise) insightsModPromise = import('./src/insights.js');
  return insightsModPromise;
}
function renderInsightsAndCalendar(){
  loadInsightsModule().then((m)=>{
    m.renderInsights({ tasks, completions, ds });
    m.renderCalendar({ tasks, completions, ds });
  });
}

// ─── Settings ─────────────────────────────────────
function renderSettings(){
  const p=getP()||{};
  const prs=[{k:'fajr',n:'Фаджр'},{k:'sunrise',n:'Шурук'},{k:'dhuhr',n:'Зухр'},{k:'asr',n:'Аср'},{k:'maghrib',n:'Магриб'},{k:'isha',n:'Иша'}];
  document.getElementById('prayer-grid').innerHTML=prs.map(pr=>`<div class="pg-cell"><div class="pg-lbl">${pr.n}</div><input class="pg-inp" type="time" data-action="set-prayer" data-key="${pr.k}" value="${p[pr.k]||''}"></div>`).join('');
  if(settings.notifAhead)document.getElementById('notif-ahead').value=settings.notifAhead;
  document.getElementById('notif-cooldown').value=String(settings.reminderCooldownMin || 30);
  document.getElementById('toggle-night').classList.toggle('on', !!settings.nightMode);
  renderInsightsAndCalendar();
}
function setPrayer(k,v){if(!settings.prayers)settings.prayers={};settings.prayers[k]=v;if(prayers)prayers[k]=v;saveAll();scheduleNotifs();const p=getP();if(p)renderPrayerUI(p)}
function saveSettings(){settings.notifAhead=+document.getElementById('notif-ahead').value;settings.nightMode=document.getElementById('toggle-night').classList.contains('on');settings.reminderCooldownMin=+document.getElementById('notif-cooldown').value||30;saveAll();scheduleNotifs()}

// ─── Modal ─────────────────────────────────────────
function buildPurposeGrid(){
  document.getElementById('purpose-grid').innerHTML=PURPOSES_UNIQUE.map(p=>`<div class="purpose-opt" data-k="${p.k}" data-action="toggle-purpose"><span class="po-icon">${p.icon}</span>${p.label}</div>`).join('');
}

function togglePurpose(el){el.classList.toggle('sel')}

function getSelPurposes(){return[...document.querySelectorAll('.purpose-opt.sel')].map(el=>el.dataset.k)}

function openModal(){
  editingId=null;selPrioVal='sunnah';
  document.getElementById('modal-title').textContent='Новый ритуал';
  buildPurposeGrid();resetForm();
  document.getElementById('modal').classList.add('open');
}
function closeModal(){document.getElementById('modal').classList.remove('open')}
function closeOut(e){if(e.target===document.getElementById('modal'))closeModal()}

function resetForm(){
  document.getElementById('f-translit').dataset.manual='';
  ['f-name','f-arabic','f-translit','f-short','f-dayspec','f-ts','f-te','f-ds','f-de','f-desc'].forEach(id=>{const e=document.getElementById(id);if(e)e.value=''});
  autoGrowTextareas();
  document.getElementById('f-type').value='dua';
  document.getElementById('f-form').value='recitation';
  document.getElementById('f-freq').value='daily';
  document.getElementById('f-anchor').value='';
  document.getElementById('f-remind').value='10';
  document.getElementById('f-sn').value='40';
  document.getElementById('f-ss').value=ds();
  document.getElementById('f-show-today').checked=false;
  selPrioVal='sunnah';
  document.querySelectorAll('.po').forEach(el=>el.classList.toggle('sel',el.dataset.v==='sunnah'));
  document.querySelectorAll('.purpose-opt').forEach(el=>el.classList.remove('sel'));
  onFreqChange();onAnchorChange();
}

function onFreqChange(){const v=document.getElementById('f-freq').value;document.getElementById('streak-wrap').style.display=v==='streak'?'block':'none';document.getElementById('dayspec-wrap').style.display=['weekly','monthly'].includes(v)?'':'none'}
function onAnchorChange(){
  const hasAnchor=document.getElementById('f-anchor').value;
  const hasManualTime=document.getElementById('f-ts').value;
  document.getElementById('manual-time-wrap').style.display=hasAnchor?'none':'';
  // Show "show today" only when no time anchor and no manual time
  document.getElementById('show-today-wrap').style.display=(hasAnchor||hasManualTime)?'none':'';
}
function selPrio(el){document.querySelectorAll('.po').forEach(e=>e.classList.remove('sel'));el.classList.add('sel');selPrioVal=el.dataset.v}

function editTask(id){
  const t=tasks.find(x=>x.id===id);if(!t)return;
  editingId=id;
  document.getElementById('modal-title').textContent='Редактировать';
  buildPurposeGrid();resetForm();
  const set=(i,v)=>{const e=document.getElementById(i);if(e)e.value=v||''};
  set('f-name',t.name);set('f-arabic',t.arabic);set('f-translit',transliterationFor(t.arabic,t.transliterationSource==='manual'?t.transliteration:''));document.getElementById('f-translit').dataset.manual=t.transliterationSource==='manual'?'true':'';set('f-short',t.short);
  set('f-type',t.type);set('f-form',t.form);
  set('f-freq',t.freq);set('f-anchor',t.anchor);set('f-dayspec',t.dayspec);
  set('f-ts',t.ts);set('f-te',t.te);set('f-ds',t.ds);set('f-de',t.de);
  set('f-desc',t.desc);set('f-remind',t.remind||0);
  document.getElementById('f-show-today').checked=!!t.showToday;
  if(t.streak){set('f-sn',t.streak.total);set('f-ss',t.streak.start)}
  selPrioVal=t.priority;
  document.querySelectorAll('.po').forEach(el=>el.classList.toggle('sel',el.dataset.v===selPrioVal));
  (t.purposes||[]).forEach(pk=>{const el=document.querySelector(`.purpose-opt[data-k="${pk}"]`);if(el)el.classList.add('sel')});
  onFreqChange();onAnchorChange();
  autoGrowTextareas();
  document.getElementById('modal').classList.add('open');
}

function saveTask(){
  const name=document.getElementById('f-name').value.trim();
  if(!name){document.getElementById('f-name').focus();return}
  const freq=document.getElementById('f-freq').value;
  const prev=editingId?tasks.find(t=>t.id===editingId)?.streak:null;
  const streak=freq==='streak'?{total:+document.getElementById('f-sn').value||40,start:document.getElementById('f-ss').value||ds(),doneDates:prev?.doneDates||[]}:null;
  const arabic=document.getElementById('f-arabic').value.trim();
  const task={id:editingId||Date.now(),name,arabic,transliteration:document.getElementById('f-translit').value.trim()||transliterateArabic(arabic),transliterationSource:document.getElementById('f-translit').dataset.manual?'manual':'automatic',short:document.getElementById('f-short').value.trim(),type:document.getElementById('f-type').value,form:document.getElementById('f-form').value,purposes:getSelPurposes(),priority:selPrioVal,freq,anchor:document.getElementById('f-anchor').value,dayspec:document.getElementById('f-dayspec').value.trim(),ts:document.getElementById('f-ts').value,te:document.getElementById('f-te').value,ds:document.getElementById('f-ds').value,de:document.getElementById('f-de').value,desc:document.getElementById('f-desc').value.trim(),remind:+document.getElementById('f-remind').value||0,streak,showToday:document.getElementById('f-show-today').checked};
  if(editingId){const i=tasks.findIndex(t=>t.id===editingId);if(i>=0)tasks[i]=task}else tasks.push(task);
  saveAll();renderAll();closeModal();
}

function deleteTask(id){if(!confirm('Удалить?'))return;tasks=tasks.filter(x=>x.id!==id);saveAll();renderAll()}

// ─── Notifications ─────────────────────────────────
let sentNotifTags = storageGet('mz5_notif_tags', {});
const notifications = createNotificationService({
  getSettings: () => settings,
  getTasks: () => tasks,
  getPrayers: () => getP(),
  getSentTags: () => sentNotifTags,
  setSentTags: (v) => {
    sentNotifTags = v;
  },
  storageSet,
  nowM,
  t2m,
  isToday,
  isDone,
  tTime
});
const requestNotifs = () => notifications.requestNotifs();
const scheduleNotifs = () => notifications.scheduleNotifs();

// ═══════════════════════════════════════════════════
// ── TASBIH ──
// ═══════════════════════════════════════════════════
const TSB_PRESETS = [
  {id:'subhanallah',ar:'سُبْحَانَ اللَّهِ',name:'Субханаллах',meaning:'Пречист Аллах',transliteration:'Subḥānallāh',target:33,preset:true},
  {id:'alhamdulillah',ar:'الْحَمْدُ لِلَّهِ',name:'Альхамдулиллах',meaning:'Хвала Аллаху',transliteration:'Al-ḥamdu lillāh',target:33,preset:true},
  {id:'allahuakbar',ar:'اللَّهُ أَكْبَرُ',name:'Аллаху Акбар',meaning:'Аллах Велик',transliteration:'Allāhu akbar',target:34,preset:true},
  {id:'tasbih_zahra',ar:'اللَّهُ أَكْبَرُ ← الْحَمْدُ لِلَّهِ ← سُبْحَانَ اللَّهِ',name:'Тасбих Захры (с.а.)',meaning:'34× Аллаху Акбар → 33× Альхамдулиллах → 33× Субханаллах — шиитский порядок от Имама Садыка (а)',transliteration:'Allāhu akbar → Al-ḥamdu lillāh → Subḥānallāh',target:100,preset:true,sequence:[
    {label:'Аллаху Акбар',ar:'اللَّهُ أَكْبَرُ',transliteration:'Allāhu akbar',target:34},
    {label:'Альхамдулиллах',ar:'الْحَمْدُ لِلَّهِ',transliteration:'Al-ḥamdu lillāh',target:33},
    {label:'Субханаллах',ar:'سُبْحَانَ اللَّهِ',transliteration:'Subḥānallāh',target:33}
  ]},
  {id:'salawat',ar:'اللَّهُمَّ صَلِّ عَلَى مُحَمَّدٍ وَآلِ مُحَمَّدٍ',name:'Салават',meaning:'Господи, благослови Мухаммада ﷺ и род его',transliteration:'Allāhumma ṣalli ʿalā Muḥammadin wa-āli Muḥammad',target:100,preset:true},
  {id:'astaghfirullah',ar:'أَسْتَغْفِرُ اللَّهَ وَأَتُوبُ إِلَيْهِ',name:'Астагфируллах',meaning:'Прошу прощения у Аллаха и каюсь Ему',transliteration:'Astaghfirullāha wa-atūbu ilayh',target:100,preset:true},
  {id:'hawqala',ar:'لَا حَوْلَ وَلَا قُوَّةَ إِلَّا بِاللَّهِ',name:'Хавкала',meaning:'Нет силы и мощи, кроме как у Аллаха',transliteration:'Lā ḥawla wa-lā quwwata illā billāh',target:100,preset:true},
  {id:'la_ilaha',ar:'لَا إِلَٰهَ إِلَّا اللَّهُ',name:'ЛяилляхаИллаллах',meaning:'Нет бога, кроме Аллаха',transliteration:'Lā ilāha illallāh',target:100,preset:true},
  {id:'salawat_ibrahim',ar:'اللَّهُمَّ صَلِّ عَلَى مُحَمَّدٍ وَآلِ مُحَمَّدٍ كَمَا صَلَّيْتَ عَلَى إِبْرَاهِيمَ وَآلِ إِبْرَاهِيمَ',name:'Салават Ибрагима',meaning:'Полный салават на Мухаммада и род его как на Ибрагима и род его',transliteration:'Allāhumma ṣalli ʿalā Muḥammadin wa-āli Muḥammad kamā ṣallayta ʿalā Ibrāhīma wa-āli Ibrāhīm',target:100,preset:true},
  {id:'ya_ali',ar:'يَا عَلِيُّ يَا عَظِيمُ',name:'Я Али Я Азым',meaning:'О Али, о Великий — обращение к Имаму Али (а)',transliteration:'Yā ʿAliyyu yā ʿaẓīm',target:40,preset:true},
  {id:'ya_fatima',ar:'يَا فَاطِمَةُ الزَّهْرَاء',name:'Я Фатима Захра (с.а.)',meaning:'О Фатима Захра — обращение к госпоже Захре',transliteration:'Yā Fāṭimatu z-Zahrāʾ',target:14,preset:true},
  {id:'bismillah',ar:'بِسْمِ اللَّهِ الرَّحْمَٰنِ الرَّحِيمِ',name:'Бисмиллях',meaning:'Во имя Аллаха Милостивого Милосердного',transliteration:'Bismi llāhi r-raḥmāni r-raḥīm',target:21,preset:true},
  {id:'ya_husayn',ar:'يَا حُسَيْنُ يَا مَظْلُومُ',name:'Я Хусейн Я Мазлум',meaning:'О Хусейн, о угнетённый — зикр скорби и тавассуля',transliteration:'Yā Ḥusaynu yā maẓlūm',target:100,preset:true},
  {id:'labayk_ya_husayn',ar:'لَبَّيْكَ يَا حُسَيْنُ',name:'Ляббейк Я Хусейн',meaning:'Я здесь, о Хусейн — ответ на призыв Имама Хусейна (а)',transliteration:'Labbayka yā Ḥusayn',target:313,preset:true}
];

const initialTsbState={activeId:'subhanallah',count:0,cycles:0,stepIndex:0,history:[],customZikrs:[],hiddenPresetIds:[],presetOverrides:{},todayTotal:0,todayDate:''};
function normalizeTsbState(saved={}){
  const state={...initialTsbState,...saved,history:Array.isArray(saved.history)?saved.history:[],customZikrs:Array.isArray(saved.customZikrs)?saved.customZikrs:[],hiddenPresetIds:Array.isArray(saved.hiddenPresetIds)?saved.hiddenPresetIds:[],presetOverrides:saved.presetOverrides&&typeof saved.presetOverrides==='object'?saved.presetOverrides:{}};
  // Preserve an in-progress legacy 100-count Fatima tasbih when upgrading to its three stages.
  if(saved.stepIndex==null&&saved.activeId==='tasbih_zahra'&&!state.presetOverrides.tasbih_zahra?.sequence){
    const count=Math.max(0,parseInt(saved.count,10)||0);
    state.stepIndex=count<34?0:count<67?1:2;
    state.count=count<34?count:count<67?count-34:count-67;
  }
  state.stepIndex=Math.max(0,parseInt(state.stepIndex,10)||0);
  return state;
}
let tsbState=normalizeTsbState(storageGet(STORAGE_KEYS.tasbih,{}));
let tsbVibrating=false;
let tsbEditingId=null;
function tsbAllZikrs(){
  const hidden=new Set(tsbState.hiddenPresetIds||[]);
  const presets=TSB_PRESETS.filter(z=>!hidden.has(z.id)).map(z=>({...z,...(tsbState.presetOverrides||{})[z.id],id:z.id,preset:true}));
  return [...presets,...(tsbState.customZikrs||[])];
}
function tsbActive(){return tsbAllZikrs().find(z=>z.id===tsbState.activeId)||tsbAllZikrs()[0]||TSB_PRESETS[0]}
function tsbSteps(z){
  const steps=Array.isArray(z.sequence)&&z.sequence.length?z.sequence:[{label:z.name,ar:z.ar,transliteration:z.transliteration,target:z.target}];
  return steps.map(step=>({...step,target:Math.max(1,parseInt(step.target,10)||1)}));
}
function tsbTotalTarget(z){return tsbSteps(z).reduce((sum,step)=>sum+step.target,0)}
function tsbCurrentStep(z){const steps=tsbSteps(z);const index=Math.min(Math.max(0,Number(tsbState.stepIndex)||0),steps.length-1);return{step:steps[index],index,steps}}
function tsbSave(){storageSet(STORAGE_KEYS.tasbih,tsbState);syncToCloud('mz_tasbih',tsbState)}
function tsbHistoryEntry(z){
  const step=tsbCurrentStep(z).step;return{id:z.id,name:z.name,ar:z.ar||step.ar,transliteration:z.transliteration||step.transliteration,sequence:tsbSteps(z),totalTarget:tsbTotalTarget(z),stepIndex:tsbState.stepIndex||0,count:tsbState.count,cycles:tsbState.cycles,ts:new Date().toISOString()};
}
function tsbTap(){
  const z=tsbActive();const {step,index,steps}=tsbCurrentStep(z);
  tsbState.count++;
  if(tsbState.todayDate!==ds()){tsbState.todayDate=ds();tsbState.todayTotal=0}
  tsbState.todayTotal++;
  if(tsbState.count>=step.target){
    tsbState.count=0;
    if(index<steps.length-1)tsbState.stepIndex=index+1;
    else{tsbState.stepIndex=0;tsbState.cycles++;tsbCompleteCycle(z)}
  }
  tsbSave();tsbRenderCounter();tsbBump();tsbVibrateOnce();
}
function tsbBump(){const el=document.getElementById('tsb-count');if(!el)return;el.classList.remove('bump');void el.offsetWidth;el.classList.add('bump');setTimeout(()=>el.classList.remove('bump'),120)}
function tsbVibrateOnce(){if(navigator.vibrate)navigator.vibrate(18)}
function tsbCompleteCycle(z){
  const btn=document.getElementById('tsb-tap-btn');if(btn){btn.classList.add('complete');setTimeout(()=>btn.classList.remove('complete'),600)}
  if(navigator.vibrate)navigator.vibrate([40,30,40]);
  tsbState.history.unshift(tsbHistoryEntry(z));if(tsbState.history.length>50)tsbState.history=tsbState.history.slice(0,50);
}
function tsbReset(){
  if(!tsbState.count&&!tsbState.cycles&&!tsbState.stepIndex)return;
  tsbState.history.unshift(tsbHistoryEntry(tsbActive()));if(tsbState.history.length>50)tsbState.history=tsbState.history.slice(0,50);
  tsbState.count=0;tsbState.cycles=0;tsbState.stepIndex=0;tsbSave();tsbRenderCounter();tsbRenderHistory();
}
function tsbUndo(){
  const {index,steps}=tsbCurrentStep(tsbActive());
  if(tsbState.count>0)tsbState.count--;
  else if(index>0){tsbState.stepIndex=index-1;tsbState.count=steps[index-1].target-1}
  else if(tsbState.cycles>0){tsbState.cycles--;tsbState.stepIndex=steps.length-1;tsbState.count=steps.at(-1).target-1}
  tsbSave();tsbRenderCounter();
}
function tsbSelect(id){
  const z=tsbActive();if(tsbState.count||tsbState.cycles||tsbState.stepIndex){tsbState.history.unshift(tsbHistoryEntry(z));if(tsbState.history.length>50)tsbState.history=tsbState.history.slice(0,50)}
  tsbState.activeId=id;tsbState.count=0;tsbState.cycles=0;tsbState.stepIndex=0;tsbSave();tsbRenderAll();
}
function tsbRenderCounter(){
  const z=tsbActive();const {step,index,steps}=tsbCurrentStep(z);
  const elCount=document.getElementById('tsb-count');if(!elCount)return;
  document.getElementById('tsb-count-inline').textContent=tsbState.count;
  document.getElementById('tsb-target-inline').textContent=step.target;
  document.getElementById('tsb-cycles').textContent=tsbState.cycles;
  document.getElementById('tsb-current-ar').textContent=step.ar||z.ar||'';
  document.getElementById('tsb-current-translit').textContent=transliterationFor(step.ar||z.ar,step.transliteration||z.transliteration);
  document.getElementById('tsb-current-name').textContent=(step.label||z.name)+(z.meaning?` — ${z.meaning}`:'');
  const stepInfo=document.getElementById('tsb-step-progress');
  if(stepInfo){stepInfo.textContent=Array.isArray(z.sequence)&&z.sequence.length?`Шаг ${index+1} из ${steps.length} · всего ${tsbTotalTarget(z)} повторений`:'';stepInfo.hidden=!(Array.isArray(z.sequence)&&z.sequence.length)}
  const ring=document.getElementById('tsb-ring-fill');if(ring){const pct=step.target>0?tsbState.count/step.target:0;ring.style.strokeDashoffset=534-534*Math.min(pct,1);ring.style.stroke=pct>=1?'var(--g600)':'var(--accent)'}
  const todayEl=document.getElementById('tsb-today-total'),todayWrap=document.getElementById('tsb-today-total-wrap');
  if(todayEl)todayEl.textContent=tsbState.todayTotal||0;if(todayWrap)todayWrap.style.display=tsbState.todayTotal>0?'block':'none';
}
function tsbEsc(value=''){return String(value).replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]))}
function tsbRenderZikrList(){
  const el=document.getElementById('tsb-zikr-list');if(!el)return;
  const all=tsbAllZikrs();
  if(!all.length){el.innerHTML='<div class="tsb-empty-hist">Список пуст. Восстановите готовые зикры или добавьте свой.</div>';return}
  el.innerHTML=all.map(z=>{
    const seq=Array.isArray(z.sequence)&&z.sequence.length;
    return`<div class="tsb-zikr-item ${z.id===tsbState.activeId?'active-zikr':''}" data-action="tsb-select" data-id="${tsbEsc(z.id)}">
      <div class="tzi-head"><div class="tzi-name">${tsbEsc(z.name)}</div><div class="tzi-actions">
        <div class="tzi-target">${seq?`${z.sequence.length} шага · ${tsbTotalTarget(z)}`:`×${z.target}`}</div>
        <button class="tsb-ctrl-btn" data-action="tsb-edit" data-id="${tsbEsc(z.id)}" aria-label="Редактировать ${tsbEsc(z.name)}" title="Редактировать">✏️</button>
        <button class="tsb-ctrl-btn danger" data-action="tsb-delete-custom" data-id="${tsbEsc(z.id)}" aria-label="${z.preset?'Скрыть':'Удалить'} ${tsbEsc(z.name)}" title="${z.preset?'Убрать из списка':'Удалить'}">🗑</button>
      </div></div>
      ${z.ar?`<div class="tzi-ar">${tsbEsc(z.ar)}</div>`:''}
      ${(z.ar||z.transliteration)?`<div class="tzi-translit">${tsbEsc(transliterationFor(z.ar,z.transliteration))}</div>`:''}
      ${seq?`<div class="tzi-sequence-summary">${z.sequence.map(step=>`${tsbEsc(step.label||step.transliteration||step.ar||'Шаг')} · ${step.target}`).join('　›　')}</div>`:''}
      ${z.meaning?`<div class="tzi-meaning">${tsbEsc(z.meaning)}</div>`:''}
    </div>`
  }).join('');
  const restore=document.getElementById('tsb-restore-presets');
  if(restore)restore.hidden=!(tsbState.hiddenPresetIds?.length||Object.keys(tsbState.presetOverrides||{}).length);
}
function tsbRenderHistory(){
  const el=document.getElementById('tsb-history-list');if(!el)return;const hist=tsbState.history||[];
  if(!hist.length){el.innerHTML='<div class="tsb-empty-hist">История пуста — начните считать зикр</div>';return}
  el.innerHTML=hist.slice(0,20).map(h=>{
    const d=new Date(h.ts),timeStr=d.toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'}),dateStr=d.toLocaleDateString('ru-RU',{day:'numeric',month:'short'});
    const targets=h.sequence?.length?h.sequence.map(step=>+step.target||1):[h.totalTarget||tsbAllZikrs().find(z=>z.id===h.id)?.target||33];
    const totalTarget=h.totalTarget||targets.reduce((a,b)=>a+b,0),prior=targets.slice(0,h.stepIndex||0).reduce((a,b)=>a+b,0),totalCount=(h.cycles||0)*totalTarget+prior+(h.count||0);
    return`<div class="tsb-session-row"><div style="flex:1;min-width:0"><div class="tsr-zikr">${tsbEsc(h.name)}</div>${h.ar?`<div class="tsr-zikr-ar">${tsbEsc(h.ar)}</div>`:''}<div class="tzi-translit">${tsbEsc(transliterationFor(h.ar,h.transliteration))}</div></div><div style="text-align:right;flex-shrink:0"><div class="tsr-count">${totalCount>0?totalCount:`${h.cycles||0}×`}</div><div class="tsr-time">${dateStr} ${timeStr}</div></div></div>`
  }).join('');
}
function tsbRenderAll(){tsbRenderCounter();tsbRenderZikrList();tsbRenderHistory()}
function tsbOpenAddModal(){
  tsbEditingId=null;document.getElementById('tsb-modal-title').textContent='Свой зикр';document.getElementById('tsb-save-btn').textContent='Добавить';
  ['tsb-f-name','tsb-f-ar','tsb-f-translit','tsb-f-meaning'].forEach(id=>document.getElementById(id).value='');
  document.getElementById('tsb-f-target').value='33';document.getElementById('tsb-sequence-toggle').checked=false;document.getElementById('tsb-sequence-wrap').hidden=true;document.getElementById('tsb-simple-fields').hidden=false;tsbRenderSequenceSteps([]);document.getElementById('tsb-modal').classList.add('open');
}
function tsbOpenEditModal(id){
  const z=tsbAllZikrs().find(item=>item.id===id);if(!z)return;tsbEditingId=id;
  document.getElementById('tsb-modal-title').textContent=z.preset?'Изменить готовый зикр':'Изменить свой зикр';document.getElementById('tsb-save-btn').textContent='Сохранить';
  document.getElementById('tsb-f-name').value=z.name||'';document.getElementById('tsb-f-ar').value=z.ar||'';document.getElementById('tsb-f-translit').value=z.transliteration||'';document.getElementById('tsb-f-meaning').value=z.meaning||'';
  const sequence=Array.isArray(z.sequence)&&z.sequence.length>0;document.getElementById('tsb-sequence-toggle').checked=sequence;document.getElementById('tsb-sequence-wrap').hidden=!sequence;document.getElementById('tsb-simple-fields').hidden=sequence;document.getElementById('tsb-f-target').value=String(z.target||33);
  tsbRenderSequenceSteps(sequence?z.sequence:[]);document.getElementById('tsb-modal').classList.add('open');
}
function tsbCloseModal(){document.getElementById('tsb-modal').classList.remove('open')}
function tsbRenderSequenceSteps(steps){
  const list=document.getElementById('tsb-sequence-list');if(!list)return;
  list.innerHTML=(steps||[]).map((step,index)=>`<section class="tsb-sequence-step" data-index="${index}">
    <div class="tsb-sequence-head"><strong>Шаг ${index+1}</strong><div class="tsb-step-actions"><button type="button" data-action="tsb-move-step" data-id="${index}" data-value="-1" aria-label="Переместить шаг вверх" ${index===0?'disabled':''}>↑</button><button type="button" data-action="tsb-move-step" data-id="${index}" data-value="1" aria-label="Переместить шаг вниз" ${index===steps.length-1?'disabled':''}>↓</button><button type="button" class="tsb-remove-step" data-action="tsb-remove-step" data-id="${index}">Убрать</button></div></div>
    <label class="fl">Фраза шага</label><input class="fi" data-seq-field="label" value="${tsbEsc(step.label||'')}" placeholder="Например: Аллаху Акбар">
    <label class="fl">Арабский текст</label><input class="fi" data-seq-field="ar" value="${tsbEsc(step.ar||'')}" dir="rtl" style="font-family:'Amiri',serif;font-size:18px" placeholder="اختياري">
    <label class="fl">Транслитерация</label><input class="fi" data-seq-field="transliteration" value="${tsbEsc(step.transliteration||'')}" placeholder="Если не заполнилось — впишите произношение вручную">
    <label class="fl">Количество повторений</label><input class="fi" data-seq-field="target" type="number" min="1" step="1" value="${Math.max(1,parseInt(step.target,10)||33)}">
  </section>`).join('');
}
function tsbReadSequenceRows(){
  return[...document.querySelectorAll('.tsb-sequence-step')].map(row=>({label:row.querySelector('[data-seq-field="label"]').value,ar:row.querySelector('[data-seq-field="ar"]').value,transliteration:row.querySelector('[data-seq-field="transliteration"]').value,target:row.querySelector('[data-seq-field="target"]').value}));
}
function tsbAddSequenceStep(){const steps=tsbReadSequenceRows();steps.push({label:'',ar:'',transliteration:'',target:33});tsbRenderSequenceSteps(steps)}
function tsbRemoveSequenceStep(index){const steps=tsbReadSequenceRows();steps.splice(index,1);tsbRenderSequenceSteps(steps)}
function tsbMoveSequenceStep(index,direction){const steps=tsbReadSequenceRows(),next=index+direction;if(next<0||next>=steps.length)return;[steps[index],steps[next]]=[steps[next],steps[index]];tsbRenderSequenceSteps(steps)}
function tsbToggleSequence(){
  const enabled=document.getElementById('tsb-sequence-toggle').checked,wrap=document.getElementById('tsb-sequence-wrap');
  if(enabled&&!document.querySelector('.tsb-sequence-step'))tsbRenderSequenceSteps([{label:document.getElementById('tsb-f-name').value,ar:document.getElementById('tsb-f-ar').value,transliteration:document.getElementById('tsb-f-translit').value,target:document.getElementById('tsb-f-target').value}]);
  wrap.hidden=!enabled;document.getElementById('tsb-simple-fields').hidden=enabled;
}
function tsbSaveCustom(){
  const name=document.getElementById('tsb-f-name').value.trim();if(!name){document.getElementById('tsb-f-name').focus();return}
  const meaning=document.getElementById('tsb-f-meaning').value.trim(),isSequence=document.getElementById('tsb-sequence-toggle').checked;
  let sequence=null,target=parseInt(document.getElementById('tsb-f-target').value,10)||0;
  if(!isSequence&&target<1){document.getElementById('tsb-f-target').focus();return}
  if(isSequence){
    sequence=[...document.querySelectorAll('.tsb-sequence-step')].map(row=>({label:row.querySelector('[data-seq-field="label"]').value.trim(),ar:row.querySelector('[data-seq-field="ar"]').value.trim(),transliteration:row.querySelector('[data-seq-field="transliteration"]').value.trim()||transliterateArabic(row.querySelector('[data-seq-field="ar"]').value),target:parseInt(row.querySelector('[data-seq-field="target"]').value,10)||0}));
    if(!sequence.length||sequence.some(step=>step.target<1)){document.querySelector('.tsb-sequence-step [data-seq-field="target"]')?.focus();return}
    target=sequence.reduce((sum,step)=>sum+step.target,0);
  }
  const ar=isSequence?'':document.getElementById('tsb-f-ar').value.trim();
  const data={name,ar,transliteration:isSequence?'':document.getElementById('tsb-f-translit').value.trim()||transliterateArabic(ar),meaning,target,sequence:isSequence?sequence:null};
  let id=tsbEditingId;
  if(id&&TSB_PRESETS.some(z=>z.id===id)){
    tsbState.presetOverrides={...(tsbState.presetOverrides||{}),[id]:data};tsbState.hiddenPresetIds=(tsbState.hiddenPresetIds||[]).filter(x=>x!==id);
  }else if(id){tsbState.customZikrs=(tsbState.customZikrs||[]).map(z=>z.id===id?{...z,...data}:z)}
  else{id=`custom_${Date.now()}`;tsbState.customZikrs.push({id,...data,preset:false})}
  tsbState.activeId=id;tsbState.count=0;tsbState.cycles=0;tsbState.stepIndex=0;tsbEditingId=null;tsbSave();tsbCloseModal();tsbRenderAll();
}
function tsbDeleteCustom(id){
  const z=tsbAllZikrs().find(item=>item.id===id);if(!z)return;
  if(z.preset&&tsbAllZikrs().length===1){alert('Оставьте хотя бы один зикр в списке или сначала добавьте свой.');return}
  if(!confirm(z.preset?'Убрать готовый зикр из списка? Его можно будет восстановить.':'Удалить свой зикр?'))return;
  if(z.preset)tsbState.hiddenPresetIds=[...new Set([...(tsbState.hiddenPresetIds||[]),id])];
  else tsbState.customZikrs=(tsbState.customZikrs||[]).filter(item=>item.id!==id);
  if(tsbState.activeId===id){tsbState.activeId=tsbAllZikrs()[0]?.id||TSB_PRESETS.find(item=>item.id!==id)?.id||'';tsbState.count=0;tsbState.cycles=0;tsbState.stepIndex=0}
  tsbSave();tsbRenderAll();
}
function tsbRestorePresets(){
  if(!confirm('Восстановить все готовые зикры и исходные настройки?'))return;
  tsbState.hiddenPresetIds=[];tsbState.presetOverrides={};if(!tsbAllZikrs().some(z=>z.id===tsbState.activeId))tsbState.activeId=TSB_PRESETS[0].id;
  tsbState.count=0;tsbState.cycles=0;tsbState.stepIndex=0;tsbSave();tsbRenderAll();
}
function tsbClearHistory(){if(!confirm('Очистить историю сессий?'))return;tsbState.history=[];tsbSave();tsbRenderHistory()}

// ── Pages ─────────────────────────────────────────
function showPage(name,tabEl){
  if(curPage==='catalog' && name!=='catalog') debouncedRenderCatalog.cancel();
  curPage=name;
  document.querySelectorAll('.page').forEach(p=>p.classList.remove('active'));
  document.querySelectorAll('.nav-tab').forEach(t=>t.classList.remove('active'));
  document.querySelectorAll('.mnb').forEach(b=>b.classList.remove('active'));
  document.getElementById('page-'+name).classList.add('active');
  if(tabEl)tabEl.classList.add('active');
  const mob=document.getElementById('mnb-'+name);if(mob)mob.classList.add('active');
  renderAll();
}
function renderAll(){
  try{
    if(curPage==='today')renderToday();
    if(curPage==='streaks')renderStreaks();
    if(curPage==='tasbih')tsbRenderAll();
    if(curPage==='catalog')renderCatalog();
    if(curPage==='settings')renderSettings();
  }catch(e){
    console.error('Render failure', e);
  }
}

// ─── Misc ───────────────────────────────────────────
function resetToday(){if(!confirm('Сбросить все отметки за сегодня?'))return;const d=ds();Object.keys(completions).forEach(id=>{completions[id]=completions[id].filter(x=>x!==d)});tasks.forEach(t=>{if(t.streak)t.streak.doneDates=t.streak.doneDates.filter(x=>x!==d)});saveAll();renderAll()}
function exportData(){const a=document.createElement('a');a.href='data:application/json,'+encodeURIComponent(JSON.stringify({tasks,completions,settings},null,2));a.download='mizan.json';a.click()}
// ═══════════════════════════════════════════════════
// AUTH UI
// ═══════════════════════════════════════════════════
const authUi = createAuthUI({
  authSignUp,
  authSignIn,
  recoverPassword: (email) =>
    fetch(`${SB_URL}/auth/v1/recover`, {
      method: 'POST',
      headers: { apikey: SB_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email })
    }),
  saveSession,
  onSignedIn: () => onSignedIn()
});
const switchAuthTab = authUi.switchAuthTab;
const authSubmit = authUi.authSubmit;
const authForgotPassword = authUi.authForgotPassword;

function showAuthScreen(){
  document.getElementById('auth-screen').style.display = 'flex';
  document.getElementById('main-nav').style.display    = 'none';
  document.getElementById('app-body').style.display    = 'none';
  document.getElementById('nav-user').style.display    = 'none';
}

function showApp(){
  document.getElementById('auth-screen').style.display = 'none';
  document.getElementById('main-nav').style.display    = 'flex';
  document.getElementById('app-body').style.display    = 'block';
  // Update nav user info
  if(currentUser){
    const initial = (currentUser.email||'?')[0].toUpperCase();
    document.getElementById('nav-avatar').textContent = initial;
    document.getElementById('nav-email').textContent  = currentUser.email||'';
    document.getElementById('nav-user').style.display = 'flex';
  }
}

async function onSignedIn(){
  showApp();
  buildPurposeGrid();
  if(typeof Notification!=='undefined'&&Notification.permission==='default') document.getElementById('notif-bar').style.display='';
  loadDefaultPrayers();
  renderAll();
  if(currentUser) await cloudSync();
  if(navigator.geolocation) navigator.geolocation.getCurrentPosition(pos=>{
    const{latitude:lat,longitude:lng}=pos.coords;
    settings.location={lat,lng};
    const p=calcPrayers(lat,lng,new Date());
    prayers=p;settings.prayers=p;saveAll();
    reverseGeo(lat,lng).then(n=>{const el=document.getElementById('loc-name');if(el)el.textContent=n});
    renderAll();scheduleNotifs();
  },()=>{});
  scheduleNotifs();
}

async function cloudSync(){
  const banner = showSyncBanner('☁️ Синхронизация…', 'var(--accent)');
  try {
    const [cloudTasks, cloudComp, cloudCfg, cloudTsb] = await Promise.all([
      sbGet('mz_tasks'), sbGet('mz_completions'), sbGet('mz_settings'), sbGet('mz_tasbih')
    ]);
    let changed = false;
    if(cloudTasks && JSON.stringify(cloudTasks)!==JSON.stringify(tasks)){ tasks=cloudTasks; storageSet(STORAGE_KEYS.tasks, tasks); changed=true; }
    if(cloudComp  && JSON.stringify(cloudComp) !==JSON.stringify(completions)){ completions=cloudComp; storageSet(STORAGE_KEYS.completions, completions); changed=true; }
    if(cloudCfg   && JSON.stringify(cloudCfg)  !==JSON.stringify(settings)){ settings=cloudCfg; storageSet(STORAGE_KEYS.settings, settings); changed=true; }
    if(cloudTsb   && JSON.stringify(cloudTsb)  !==JSON.stringify(tsbState)){ tsbState=normalizeTsbState(cloudTsb); storageSet(STORAGE_KEYS.tasbih, tsbState); changed=true; }
    if(changed){ renderAll(); scheduleNotifs(); }
    if(!cloudTasks){ syncToCloud('mz_tasks',tasks); }
    if(!cloudComp) { syncToCloud('mz_completions',completions); }
    if(!cloudCfg)  { syncToCloud('mz_settings',settings); }
    if(!cloudTsb)  { syncToCloud('mz_tasbih',tsbState); }
    hideSyncBanner(banner, '✓ Синхронизировано', 'var(--accent-d)');
  } catch(e){
    hideSyncBanner(banner, '⚠ Нет связи — локальный режим', 'var(--orange)');
  }
}

function showSyncBanner(msg, color){
  const wrap = document.createElement('div');
  wrap.innerHTML=`<div style="position:fixed;bottom:80px;left:50%;transform:translateX(-50%);background:${color};color:#fff;font-size:12px;font-weight:600;padding:8px 18px;border-radius:20px;z-index:999;box-shadow:0 4px 12px rgba(0,0,0,.2);opacity:0;transition:opacity .3s;white-space:nowrap">${msg}</div>`;
  document.body.appendChild(wrap);
  setTimeout(()=>wrap.firstChild.style.opacity='1', 10);
  return wrap;
}
function hideSyncBanner(wrap, msg, color){
  if(!wrap?.firstChild) return;
  wrap.firstChild.textContent=msg;
  wrap.firstChild.style.background=color;
  setTimeout(()=>{ wrap.firstChild.style.opacity='0'; setTimeout(()=>wrap.remove(),400); }, 2000);
}

function bindTransliteration(arabicId, latinId){
  const arabic=document.getElementById(arabicId), latin=document.getElementById(latinId);
  if(!arabic||!latin)return;
  arabic.addEventListener('input',()=>{if(!latin.dataset.manual)latin.value=transliterateArabic(arabic.value)});
  latin.addEventListener('input',()=>{latin.dataset.manual=latin.value.trim()?'true':''});
}

function autoGrowTextarea(el){
  if(!el||!el.matches('textarea[data-autogrow]'))return;
  el.style.height='auto';
  const maxHeight=parseFloat(getComputedStyle(el).maxHeight)||360;
  el.style.height=Math.min(el.scrollHeight,maxHeight)+'px';
  el.style.overflowY=el.scrollHeight>maxHeight?'auto':'hidden';
}
function autoGrowTextareas(){document.querySelectorAll('textarea[data-autogrow]').forEach(autoGrowTextarea)}

function bindStaticEvents(){
  document.getElementById('tab-signin')?.addEventListener('click',()=>switchAuthTab('signin'));
  document.getElementById('tab-signup')?.addEventListener('click',()=>switchAuthTab('signup'));
  document.getElementById('auth-submit-btn')?.addEventListener('click',authSubmit);
  document.getElementById('auth-forgot-link')?.addEventListener('click',authForgotPassword);
  document.getElementById('auth-password')?.addEventListener('keydown',(event)=>{ if(event.key==='Enter') authSubmit(); });

  document.querySelectorAll('.nav-tab[data-page]').forEach((el)=>el.addEventListener('click',()=>showPage(el.dataset.page, el)));
  document.querySelectorAll('.mnb[data-page]').forEach((el)=>el.addEventListener('click',()=>showPage(el.dataset.page, null)));
  document.getElementById('nav-add')?.addEventListener('click',openModal);
  document.getElementById('nav-user')?.addEventListener('click',authSignOut);

  document.getElementById('pc-compact')?.addEventListener('click',tglPrayers);
  document.getElementById('pc-loc')?.addEventListener('click',(event)=>{ event.stopPropagation(); refreshPrayers(); });
  document.getElementById('notif-bar')?.addEventListener('click',requestNotifs);

  document.getElementById('tsb-tap-btn')?.addEventListener('click',tsbTap);
  document.getElementById('tsb-tap-btn')?.addEventListener('touchstart',(event)=>{ event.preventDefault(); tsbTap(); }, { passive: false });
  document.getElementById('tsb-reset-btn')?.addEventListener('click',tsbReset);
  document.getElementById('tsb-undo-btn')?.addEventListener('click',tsbUndo);
  document.getElementById('tsb-add-btn')?.addEventListener('click',tsbOpenAddModal);
  document.getElementById('tsb-history-clear')?.addEventListener('click',tsbClearHistory);
  document.getElementById('tsb-close-btn')?.addEventListener('click',tsbCloseModal);
  document.getElementById('tsb-cancel-btn')?.addEventListener('click',tsbCloseModal);
  document.getElementById('tsb-save-btn')?.addEventListener('click',tsbSaveCustom);
  document.getElementById('tsb-restore-presets')?.addEventListener('click',tsbRestorePresets);
  document.getElementById('tsb-sequence-toggle')?.addEventListener('change',tsbToggleSequence);
  document.getElementById('tsb-add-step')?.addEventListener('click',tsbAddSequenceStep);
  document.getElementById('tsb-sequence-list')?.addEventListener('input',(event)=>{
    const row=event.target.closest('.tsb-sequence-step');if(!row)return;
    const latin=row.querySelector('[data-seq-field="transliteration"]');
    if(event.target.matches('[data-seq-field="ar"]')&&!latin.dataset.manual)latin.value=transliterateArabic(event.target.value);
    if(event.target.matches('[data-seq-field="transliteration"]'))latin.dataset.manual=latin.value.trim()?'true':'';
  });
  document.getElementById('tsb-modal')?.addEventListener('click',(event)=>{ if(event.target===event.currentTarget) tsbCloseModal(); });

  document.getElementById('qibla-calc-btn')?.addEventListener('click',calcQibla);
  bindTransliteration('f-arabic','f-translit');
  bindTransliteration('tsb-f-ar','tsb-f-translit');
  document.querySelectorAll('textarea[data-autogrow]').forEach((el)=>el.addEventListener('input',()=>autoGrowTextarea(el)));
  autoGrowTextareas();
  document.getElementById('search-inp')?.addEventListener('input',onSearch);
  document.getElementById('search-clear')?.addEventListener('click',clearSearch);
  document.getElementById('filter-toggle-btn')?.addEventListener('click',toggleFilterPanel);
  document.getElementById('clear-all-filters')?.addEventListener('click',clearAllFilters);
  document.getElementById('notif-ahead')?.addEventListener('change',saveSettings);
  document.getElementById('notif-cooldown')?.addEventListener('change',saveSettings);
  document.getElementById('toggle-night')?.addEventListener('click',()=>{ document.getElementById('toggle-night')?.classList.toggle('on'); saveSettings(); });
  document.getElementById('reset-today-btn')?.addEventListener('click',resetToday);
  document.getElementById('export-data-btn')?.addEventListener('click',exportData);

  document.getElementById('modal-close-btn')?.addEventListener('click',closeModal);
  document.getElementById('modal-cancel-btn')?.addEventListener('click',closeModal);
  document.getElementById('modal-save-btn')?.addEventListener('click',saveTask);
  document.getElementById('modal')?.addEventListener('click',closeOut);
  document.getElementById('f-freq')?.addEventListener('change',onFreqChange);
  document.getElementById('f-anchor')?.addEventListener('change',onAnchorChange);
  document.querySelectorAll('.po[data-v]').forEach((el)=>el.addEventListener('click',()=>selPrio(el)));
  document.getElementById('show-today-click')?.addEventListener('click',()=>document.getElementById('f-show-today')?.click());
  document.getElementById('f-show-today')?.addEventListener('click',(event)=>event.stopPropagation());
  document.getElementById('show-today-click')?.addEventListener('mouseover',(event)=>{ event.currentTarget.style.borderColor='var(--g200)'; });
  document.getElementById('show-today-click')?.addEventListener('mouseout',(event)=>{ event.currentTarget.style.borderColor='var(--border)'; });

  document.addEventListener('click', (event) => {
    const actionEl = event.target.closest('[data-action]');
    if (!actionEl) return;
    const action = actionEl.dataset.action;
    const id = actionEl.dataset.id;
    const key = actionEl.dataset.key;
    const value = actionEl.dataset.value;
    if (actionEl.closest('.tc-actions')) event.stopPropagation();

    if (action === 'toggle-task' && id) {
      const nid = Number(id);
      const now = Date.now();
      const prev = toggleTaskCooldownMs.get(nid) ?? 0;
      if (now - prev < 750) return;
      toggleTaskCooldownMs.set(nid, now);
      toggle(nid);
      return;
    }

    const actionKey = `${action}:${id ?? ''}`;
    const ts = Date.now();
    if (ts - lastActionAt < 320 && actionKey === lastActionKey) return;
    lastActionAt = ts;
    lastActionKey = actionKey;

    if (action === 'add-streak') { openStreakModal(); return; }
    if (action === 'today-show-all') { todayShowAll = true; renderToday(); return; }
    if (action === 'today-show-less') { todayShowAll = false; renderToday(); return; }
    if (action === 'edit-task' && id) { editTask(Number(id)); return; }
    if (action === 'delete-task' && id) { deleteTask(Number(id)); return; }
    if (action === 'set-filter' && key != null) { setFilter(key, value ?? ''); return; }
    if (action === 'clear-filters') { clearAllFilters(); return; }
    if (action === 'toggle-purpose') { togglePurpose(actionEl); return; }
    if (action === 'tsb-select' && id) { tsbSelect(id); return; }
    if (action === 'tsb-delete-custom' && id) { tsbDeleteCustom(id); return; }
    if (action === 'tsb-edit' && id) { tsbOpenEditModal(id); return; }
    if (action === 'tsb-remove-step' && id != null) { tsbRemoveSequenceStep(Number(id)); return; }
    if (action === 'tsb-move-step' && id != null) { tsbMoveSequenceStep(Number(id),Number(value)); return; }
    if (action === 'cal-prev') {
      loadInsightsModule().then((m) => {
        m.stepCalendarMonth(-1);
        m.renderInsights({ tasks, completions, ds });
        m.renderCalendar({ tasks, completions, ds });
      });
      return;
    }
    if (action === 'cal-next') {
      loadInsightsModule().then((m) => {
        m.stepCalendarMonth(1);
        m.renderInsights({ tasks, completions, ds });
        m.renderCalendar({ tasks, completions, ds });
      });
      return;
    }
    if (action === 'cal-today') {
      loadInsightsModule().then((m) => {
        m.resetCalendarView();
        m.renderInsights({ tasks, completions, ds });
        m.renderCalendar({ tasks, completions, ds });
      });
      return;
    }
  });

  document.addEventListener('change', (event)=>{
    const el = event.target;
    if(!(el instanceof HTMLInputElement) || el.dataset.action !== 'set-prayer') return;
    const key = el.dataset.key;
    if(key != null) setPrayer(key, el.value);
  });
}

// ── Init ───────────────────────────────────────────
(async()=>{
  bindStaticEvents();
  try{ localStorage.removeItem('mz_local_only'); }catch{}
  // Try restore session from localStorage
  const savedObj = storageGet(STORAGE_KEYS.session, null);
  if(savedObj){
    try {
      const session = savedObj;
      // Check if token still valid (with 60s buffer)
      if(session.expires_at > Date.now() + 60000){
        currentUser = session;
        await onSignedIn();
        return;
      }
      // Try refresh
      if(session.refresh_token){
        const data = await authRefresh(session.refresh_token);
        if(data.access_token){
          saveSession(data);
          await onSignedIn();
          return;
        }
      }
    } catch(e){}
  }
  // No valid session — show auth
  showAuthScreen();
})();

setInterval(()=>{if(curPage==='today')renderToday()},60000);
