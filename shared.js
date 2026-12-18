// Общий код приложения сотрудников и админ-панели: справочники, помощники и связь с базой.
(function () {
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const LS={get(k){try{return JSON.parse(localStorage.getItem(k))}catch(e){return null}},set(k,v){try{localStorage.setItem(k,JSON.stringify(v))}catch(e){}},del(k){try{localStorage.removeItem(k)}catch(e){}}};

const STAGES=[['design','Проектирование'],['permit','Разрешительная документация'],['prep','Подготовка площадки'],['pit','Котлован, нулевой цикл'],['frame','Монолит, каркас'],['facade','Кровля и фасад'],['mep','Инженерия и отделка'],['landscape','Благоустройство'],['commission','Ввод в эксплуатацию'],['done','Сдан']];
const KINDS=['Жилой комплекс','Многоквартирный дом','Коттеджный посёлок','ТРЦ, торговый центр','Бизнес-центр','Гостиница, апартаменты','Склад, логистика','Производство','Социальный объект','Спорт, культура','Инфраструктура','Другое'];
const CLASSES=['Эконом','Комфорт','Бизнес','Премиум','Не применимо'];
const STATUS=['Новый','Контакт установлен','Встреча','КП отправлено','Переговоры','Договор','Отказ'];
const POT=['Высокий','Средний','Низкий'];
const CITIES=['Астана','Алматы','Шымкент','Караганда','Актобе','Тараз','Павлодар','Усть-Каменогорск','Семей','Атырау','Костанай','Кызылорда','Уральск','Петропавловск','Актау','Темиртау','Туркестан','Кокшетау','Талдыкорган','Экибастуз','Рудный','Жезказган','Конаев','Косшы','Каскелен','Талгар','Есик','Балхаш','Жанаозен','Сатпаев','Кентау','Степногорск','Риддер','Аксу','Щучинск','Сарань','Шахтинск','Лисаковск','Жаркент','Аральск','Кульсары','Атбасар','Алатау'];
const DAY=864e5, VISIT_DAYS=30;

const GROUPS=[
 ['Основное',[['name','Название объекта','text',{req:1,ph:'ЖК «Северный парк»'}],['kind','Тип объекта','select',{opts:KINDS}],['city','Город','city'],['address','Адрес','text',{ph:'пр. Абая, 12'}],['cls','Класс','select',{opts:CLASSES}]]],
 ['STAGE'],
 ['Параметры',[['areaTotal','Общая площадь, м²','num'],['areaLand','Участок, га','num'],['floors','Этажность','text',{ph:'9–25'}],['buildings','Корпусов, секций','num'],['flats','Квартир','num'],['parking','Машино-мест','num'],['areaLiving','Жилая площадь, м²','num'],['areaCommercial','Коммерция, м²','num']],'two'],
 ['Участники',[['developer','Застройщик','text'],['general','Генподрядчик','text'],['designer','Проектировщик','text'],['customer','Техзаказчик, инвестор','text']]],
 ['Документы и сроки',[['permit','Разрешение на строительство','text',{ph:'№ и дата'}],['cadastral','Кадастровый номер участка','text'],['startDate','Начало строительства','text',{ph:'II кв. 2025'}],['endDate','Плановый ввод','text',{ph:'IV кв. 2027'}],['site','Сайт проекта','text',{ph:'https://'}]]],
 ['Контакт на объекте',[['contactName','ФИО','text'],['contactRole','Должность','text'],['contactPhone','Телефон','tel'],['contactEmail','Почта','email']]],
 ['Описание',[['summary','Коротко для карточки','area',{rows:2,ph:'1–2 предложения: что строится и чем интересно'}],['description','Подробное описание','area',{rows:5}]]],
 ['Работа СКПБ',[['status','Статус','select',{opts:STATUS}],['potential','Потенциал','select',{opts:POT}],['nextStep','Следующий шаг','text',{ph:'Встреча с прорабом'}],['nextDate','Дата следующего шага','date'],['notes','Заметки','area',{rows:3}]]]
];
const FIELDS=GROUPS.filter(g=>g[1]).flatMap(g=>g[1]);
const KEYS=FIELDS.map(f=>f[0]).concat(['stageNote']);

const stageIdx=k=>STAGES.findIndex(s=>s[0]===k);
const stageName=k=>{const i=stageIdx(k);return i<0?'не указана':STAGES[i][1]};
const val=v=>v!=null&&String(v).trim()!=='';
const norm=s=>String(s||'').toLowerCase().replace(/ё/g,'е').replace(/[«»"'.,\-–—()]/g,' ').replace(/(^|\s)(жк|ж\/к|трц|тц|бц|мкд)(?=\s|$)/g,' ').replace(/\s+/g,' ').trim();
const fmt=v=>{const s=String(v??'').trim();if(!s)return '';if(/^[\d\s.,]+$/.test(s)){const n=Number(s.replace(/\s/g,'').replace(',','.'));if(isFinite(n))return n.toLocaleString('ru-RU')}return s};
const numv=v=>{const s=String(v??'').trim();if(/^\d[\d\s]*([.,]\d+)?$/.test(s)){const n=Number(s.replace(/\s/g,'').replace(',','.'));if(isFinite(n))return n}return s};
const dt=t=>t?new Date(t).toLocaleDateString('ru-RU',{day:'numeric',month:'long',year:'numeric'}):'';
const dshort=t=>t?new Date(t).toLocaleDateString('ru-RU'):'';
const dtt=t=>t?new Date(t).toLocaleString('ru-RU',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}):'';
const pl=(n,f)=>f[(n%10===1&&n%100!==11)?0:(n%10>=2&&n%10<=4&&(n%100<10||n%100>=20))?1:2];
const todayStr=()=>{const d=new Date();return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0')};
const tmpBg=u=>"url('"+String(u).replace(/['()\\]/g,'')+"')";
const fileSafe=s=>String(s||'объект').replace(/[\\/:*?"<>|]+/g,' ').trim().slice(0,80)||'объект';
const isHttp=u=>/^https?:\/\//i.test(String(u||''));
const rid=()=>Date.now().toString(36)+Math.random().toString(36).slice(2,7);
const initials=f=>String(f||'').split(/[\s@.]+/).filter(Boolean).slice(0,2).map(w=>w[0].toUpperCase()).join('');
const err=(code,message)=>Object.assign(new Error(message||code),{code});
const toDataURL=blob=>new Promise((ok,no)=>{const r=new FileReader();r.onload=()=>ok(String(r.result));r.onerror=()=>no(r.error);r.readAsDataURL(blob)});
const b64=async blob=>(await toDataURL(blob)).split(',')[1]||'';
const b64ToBlob=(d,type)=>{const s=atob(d),a=new Uint8Array(s.length);for(let i=0;i<s.length;i++)a[i]=s.charCodeAt(i);return new Blob([a],{type:type||''})};
const dataUrlToBlob=u=>{const i=u.indexOf(',');return b64ToBlob(u.slice(i+1),(u.slice(0,i).match(/data:([^;,]+)/)||[])[1])};
const unionBy=(a,b,key)=>{const m=new Map();[...(a||[]),...(b||[])].forEach(x=>{if(x)m.set(key(x),x)});return [...m.values()].sort((x,y)=>(x.t||0)-(y.t||0))};
const sha256=async s=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(String(s))))].map(b=>b.toString(16).padStart(2,'0')).join('');

/* визиты */
const visitsOf=o=>Array.isArray(o.visits)&&o.visits.length?o.visits:[{id:'v0',t:o.createdAt||0,by:o.createdBy||'',stage:o.stage||'',note:'',photos:o.photos||[],first:true}];
const lastVisit=o=>o.lastVisitAt||Math.max(0,...visitsOf(o).map(v=>v.t||0));
const daysSince=t=>t?Math.max(0,Math.floor((Date.now()-t)/DAY)):null;
const overdue=o=>o.stage!=='done'&&o.status!=='Отказ'&&!o.frozen&&daysSince(lastVisit(o))>=VISIT_DAYS;
const ago=t=>{const d=daysSince(t);return d==null?'—':d===0?'сегодня':d===1?'вчера':d+' '+pl(d,['день','дня','дней'])+' назад'};
const allPhotos=o=>[...new Set([...(o.photos||[]),...visitsOf(o).slice().reverse().flatMap(v=>v.photos||[])])];

/* база: Google Apps Script (config.js) или демо-хранилище в этом браузере */
const CFG=window.APP_CONFIG||{};
const REMOTE=/^https?:\/\//.test(String(CFG.API_URL||'').trim());
let authFn=()=>({});
const setAuth=f=>{authFn=f};
async function call(action,body={},timeout=60000,auth){
 const ctl=new AbortController(),tm=setTimeout(()=>ctl.abort(),timeout);
 const ext=body.signal;delete body.signal;
 if(ext){if(ext.aborted)ctl.abort();else ext.addEventListener('abort',()=>ctl.abort())}
 let j;
 try{
  const r=await fetch(String(CFG.API_URL).trim(),{method:'POST',body:JSON.stringify({...body,action,...(auth||authFn())}),signal:ctl.signal});
  try{j=await r.json()}catch(e){throw err('bad_response','База ответила с ошибкой ('+r.status+')')}
 }catch(e){if(typeof e?.code==='string')throw e;throw err(ext?.aborted?'cancelled':ctl.signal.aborted?'timeout':'network','Нет связи с базой')}
 finally{clearTimeout(tm)}
 if(!j.ok)throw err(j.code||'error',j.message);
 return j;
}
const LOCALF=new Map(),PREV=new Map(),EXP=new Map();
const IDB={p:null,open(){return this.p||(this.p=new Promise((ok,no)=>{const r=indexedDB.open('skpb',1);r.onupgradeneeded=()=>r.result.createObjectStore('files');r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error)}))}};
const local={
 objs(){return LS.get('skpb.local')||[]},
 keep(a){try{localStorage.setItem('skpb.local',JSON.stringify(a))}catch(e){throw err('quota','Память телефона заполнена')}},
 async put(id,data){const a=this.objs(),i=id?a.findIndex(o=>o.id===id):-1;let o;
  if(i>=0){const old=a[i];o={...old,...data,visits:unionBy(old.visits,data.visits,v=>v.id),log:unionBy(old.log,data.log,l=>l.t+'|'+l.by+'|'+l.w).slice(-60),id:old.id};a[i]=o}
  else{o={...data,id:id||rid()};a.push(o)}
  this.keep(a);return o},
 async upload(blob){const id=rid(),u=await toDataURL(blob),db=await IDB.open();
  await new Promise((ok,no)=>{const t=db.transaction('files','readwrite');t.objectStore('files').put(u,id);t.oncomplete=ok;t.onerror=()=>no(err('quota','Память телефона заполнена'))});
  LOCALF.set(id,u);return id},
 async loadFiles(){try{const db=await IDB.open();await new Promise(ok=>{const c=db.transaction('files').objectStore('files').openCursor();c.onsuccess=()=>{const k=c.result;if(k){LOCALF.set(k.key,k.value);k.continue()}else ok()};c.onerror=()=>ok()})}catch(e){}}
};
const API={
 async list(){return REMOTE?(await call('list')).objects:local.objs().sort((a,b)=>(b.updatedAt||0)-(a.updatedAt||0))},
 async put(id,data){return REMOTE?(await call('put',{id,data})).object:local.put(id,data)},
 async del(id){if(REMOTE)await call('del',{id});else local.keep(local.objs().filter(o=>o.id!==id))},
 async upload(blob,name){const id=REMOTE?(await call('upload',{name:name||'file',type:blob.type||'',data:await b64(blob)},180000)).id:await local.upload(blob);if(/^image\//.test(blob.type))PREV.set(id,URL.createObjectURL(blob));return id},
 async file(id){if(!REMOTE){const u=LOCALF.get(id);if(!u)throw err('not_found','Файл не найден');return dataUrlToBlob(u)}const j=await call('file',{id},180000);return b64ToBlob(j.data,j.type)},
 async extract(id){if(!REMOTE)throw err('no_backend');return (await call('extract',{id},120000)).text||''},
 async ai(payload,signal){if(!REMOTE)throw err('no_backend');return (await call('ai',{...payload,signal},300000)).data}
};
const assetUrl=(id,w=1600)=>EXP.get(id)||PREV.get(id)||(REMOTE?'https://drive.google.com/thumbnail?id='+encodeURIComponent(id)+'&sz=w'+w:(LOCALF.get(id)||''));
const fileUrl=id=>REMOTE?'https://drive.google.com/file/d/'+encodeURIComponent(id)+'/view':(LOCALF.get(id)||'#');
const bg=(id,w)=>"url('"+assetUrl(id,w).replace(/['()\\]/g,c=>'%'+c.charCodeAt(0).toString(16))+"')";
const errMsg=(e,def)=>({network:'Нет интернета или база недоступна',timeout:'База не ответила вовремя, попробуйте ещё раз',auth:'Код доступа не подошёл — войдите заново',quota:'Память заполнена',bad_response:e?.message}[e?.code])||def;

window.SKPB={esc,LS,STAGES,KINDS,CLASSES,STATUS,POT,CITIES,DAY,VISIT_DAYS,GROUPS,FIELDS,KEYS,stageIdx,stageName,val,norm,fmt,numv,dt,dshort,dtt,pl,todayStr,tmpBg,fileSafe,isHttp,rid,initials,err,toDataURL,b64,b64ToBlob,dataUrlToBlob,unionBy,sha256,visitsOf,lastVisit,daysSince,overdue,ago,allPhotos,CFG,REMOTE,setAuth,call,LOCALF,PREV,EXP,local,API,assetUrl,fileUrl,bg,errMsg};
})();
