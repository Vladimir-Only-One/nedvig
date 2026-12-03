import 'dotenv/config';
import {db,seedDictionaries,markDictionaryUpdated} from './db.js';
import { createHash } from 'node:crypto';

// Use the official Russian locality registry export configured by the operator.
// Expected CSV columns: name;region;cian_id;avito_slug;type
export async function updateDictionaries(){
const source=process.env.CITIES_CSV_URL;
if(!source){console.log('CITIES_CSV_URL не задан. Сохранён встроенный справочник; для импорта задайте адрес официальной выгрузки ФИАС/ГАР.');seedDictionaries();return}
const url=new URL(source);if(url.protocol!=='https:')throw Error('Справочник должен загружаться по HTTPS');
const response=await fetch(url,{signal:AbortSignal.timeout(30000)});if(!response.ok)throw Error(`Источник справочника вернул HTTP ${response.status}`);
const body=await response.text();if(body.length>20_000_000)throw Error('Файл справочника слишком большой');
const lines=body.replace(/^\uFEFF/,'').split(/\r?\n/);const header=lines.shift()?.toLowerCase().split(/[;,]/).map(x=>x.trim().replace(/^"|"$/g,''))??[];
const idx=(keys:string[])=>header.findIndex(x=>keys.includes(x));const nameIdx=idx(['name','name_with_type','city','населенный пункт']);const regionIdx=idx(['region','region_name','регион']);const cianIdx=idx(['cian_id','cian_region_id']);const avitoIdx=idx(['avito_slug','avito_location_slug']);const typeIdx=idx(['type','settlement_type']);
if(nameIdx<0)throw Error('CSV должен содержать столбец name; старые записи сохранены');
function csvRow(line:string){const cells:string[]=[];let val='',quoted=false;for(let i=0;i<line.length;i++){const c=line[i];if(c==='"'&&line[i+1]==='"'&&quoted){val+='"';i++}else if(c==='"'){quoted=!quoted}else if((c===','||c===';')&&!quoted){cells.push(val.trim());val=''}else val+=c}cells.push(val.trim());return cells}
const records=new Map<string,{name:string;region:string;cian:string;slug:string}>();for(const line of lines){if(!line.trim())continue;const c=csvRow(line),name=c[nameIdx]?.trim(),type=typeIdx>=0?c[typeIdx]?.toLowerCase():'';if(!name||name.length>120||/[а-яё]/i.test(name)===false)continue;if(type&&!/city|город|насел|settlement/i.test(type))continue;const region=regionIdx>=0?c[regionIdx]?.trim()||'':'';records.set(name.toLocaleLowerCase('ru'),{name,region,cian:cianIdx>=0?c[cianIdx]?.trim()||'':'',slug:avitoIdx>=0?c[avitoIdx]?.trim()||'':''})}
if(records.size<10)throw Error('Выгрузка не распознана или содержит мало городов; старые записи сохранены');
const digest=createHash('sha256').update(body).digest('hex');const current=db.prepare("SELECT value FROM app_meta WHERE key='dictionary_sha256'").get() as {value:string}|undefined;if(current?.value===digest){console.log(`Справочник не изменился (${records.size} городов)`);return}
const upsert=db.prepare("INSERT INTO dictionaries(type,name,cian_id,avito_slug,region,source) VALUES('city',?,?,?,?, 'official-import') ON CONFLICT(type,name) DO UPDATE SET cian_id=CASE WHEN excluded.cian_id='' THEN dictionaries.cian_id ELSE excluded.cian_id END,avito_slug=CASE WHEN excluded.avito_slug='' THEN dictionaries.avito_slug ELSE excluded.avito_slug END,region=CASE WHEN excluded.region='' THEN dictionaries.region ELSE excluded.region END,source='official-import',updated_at=CURRENT_TIMESTAMP");
db.exec("CREATE TABLE IF NOT EXISTS app_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL)");const setDigest=db.prepare("INSERT INTO app_meta(key,value) VALUES('dictionary_sha256',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value");
const tx=db.transaction(()=>{for(const r of records.values())upsert.run(r.name,r.cian,r.slug,r.region);setDigest.run(digest)});tx();markDictionaryUpdated();console.log(`Обновлено городов: ${records.size}`);
}
if(process.argv[1]?.replace(/\\/g,'/').endsWith('/update-dictionaries.ts')){await updateDictionaries();db.close()}
