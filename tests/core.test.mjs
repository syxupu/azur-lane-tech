import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DEFAULT_FILTERS, reconcile, filterShips, summarize, counts, makeBackup, validateBackup } from '../core.js';
import { validateShips, parseWiki } from '../scripts/data-parser.mjs';

const catalog = JSON.parse(await readFile(new URL('../data/ships.json',import.meta.url),'utf8'));
const ships = catalog.ships;
const state = () => reconcile(ships).statuses;
const filter = patch => ({...DEFAULT_FILTERS,...patch});

test('完整快照：ID唯一、必要字段和全部头像有效',async()=>{
  validateShips(ships);
  assert.equal(new Set(ships.map(s=>s.id)).size,ships.length);
  await Promise.all(ships.map(async s=>{
    const image=await readFile(new URL('../'+s.avatar,import.meta.url));
    assert.ok(image.length>500,`${s.id}头像过小`);
    assert.ok((image[0]===0xff&&image[1]===0xd8)||image.toString('ascii',0,4)==='RIFF'||image[0]===0x89,`${s.id}头像不是受支持图片`);
    assert.match(s.url,/^https:\/\/wiki.biligame.com\/blhx\//);
  }));
});
test('四个快捷目标准确覆盖120级奖励（包括轻航提供的航母装填）',()=>{
  const expected=[['航母','装填',27,29],['航母','航空',42,61],['战列','装填',16,18],['战列','炮击',68,88]];
  for(const [target,stat,count,total] of expected){
    const result=filterShips(ships,state(),filter({target,stat}));
    assert.equal(result.length,count);
    assert.equal(summarize(ships,state(),target,stat).total,total);
    assert.ok(result.every(s=>s.bonuses.some(b=>b.targets.includes(target)&&b.stat===stat)));
  }
  assert.ok(filterShips(ships,state(),filter({target:'航母',stat:'装填'})).some(s=>s.name==='兰利'&&s.hull==='轻航'));
});
test('科研与META独立条目、国服别名、多舰种加成',()=>{
  const monarch=ships.find(s=>s.id==='Plan002');
  assert.equal(monarch.name,'君主');
  assert.deepEqual(monarch.bonuses,[{targets:['战巡','战列','航战'],stat:'炮击',value:2}]);
  assert.equal(ships.find(s=>s.id==='META001').bonuses[0].stat,'命中');
  assert.ok(filterShips(ships,state(),filter({search:'鲨',faction:'重樱',hull:'战列'})).some(s=>s.name==='长门'));
  assert.ok(filterShips(ships,state(),filter({search:'龙·meta',faction:'META'})).some(s=>s.name==='飞龙·META'));
});
test('加成总数不随未拥有混淆，完成一艘对每个受益舰种各计一次',()=>{
  const statuses=state();statuses.Plan002='done';
  for(const target of ['战巡','战列','航战']) assert.equal(summarize(ships,statuses,target,'炮击').done,2);
  statuses['072']='unowned';statuses['070']='done';
  const summary=summarize(ships,statuses,'航母','装填');
  assert.deepEqual(summary,{total:29,done:1,pending:27,awakening:0,unowned:1,ships:27});
  assert.equal(counts(ships,statuses).done,2);
});
test('全部完成、全部未拥有及无匹配状态',()=>{
  const statuses=Object.fromEntries(ships.map(s=>[s.id,'done']));
  assert.equal(filterShips(ships,statuses,filter({status:'pending'})).length,0);
  assert.equal(counts(ships,statuses).done,ships.length);
  for(const s of ships)statuses[s.id]='unowned';
  assert.equal(counts(ships,statuses).unowned,ships.length);
  assert.equal(summarize(ships,statuses,'航母','航空').unowned,61);
  assert.equal(filterShips(ships,statuses,filter({search:'不存在的舰船xyz'})).length,0);
});
test('目标加成排序、中文名称排序和筛选组合',()=>{
  const rows=filterShips(ships,state(),filter({target:'战列',stat:'炮击',faction:'皇家',sort:'bonus'}));
  assert.ok(rows.length>0);
  assert.equal(rows[0].bonuses[0].value,2);
  assert.ok(rows.every(s=>s.faction==='皇家'));
  const named=filterShips(ships,state(),filter({search:'meta',sort:'name'}));
  assert.ok(named.every((s,i)=>!i||named[i-1].name.localeCompare(s.name,'zh-CN')<=0));
});
test('所有排序模式均先排列待练级、未拥有、已达120级，同状态内保持所选排序',()=>{
  const sample=ships.filter(s=>['070','072','076','079','142','226'].includes(s.id));
  const statuses={'070':'done','072':'unowned','076':'pending','079':'unowned','142':'pending','226':'done'};
  for(const sort of ['id','name','bonus']) {
    const options=filter({target:'航母',stat:'装填',sort});
    const result=filterShips(sample,statuses,options);
    assert.deepEqual(result.map(s=>statuses[s.id]),['pending','pending','unowned','unowned','done','done']);
    for(const status of ['pending','unowned','done']) {
      const group=result.filter(s=>statuses[s.id]===status);
      if(sort==='id') assert.ok(group[0].id.localeCompare(group[1].id,'en',{numeric:true})<0);
      if(sort==='name') assert.ok(group[0].name.localeCompare(group[1].name,'zh-CN')<0);
      if(sort==='bonus') assert.ok(group[0].bonuses[0].value>=group[1].bonuses[0].value);
      assert.deepEqual(filterShips(sample,statuses,{...options,status}),group);
    }
  }
});
test('修改、批量修改、撤销与备份恢复后重新排序；未初始化记录视为待练级',()=>{
  const sample=ships.filter(s=>['070','072','076','079'].includes(s.id));
  const statuses={'070':'pending','072':'pending','076':'pending'};
  const ids=record=>filterShips(sample,record,filter({sort:'id'})).map(s=>s.id);
  statuses['070']='done';
  assert.deepEqual(ids(statuses),['072','076','079','070']);
  statuses['072']='unowned';
  assert.deepEqual(ids(statuses),['076','079','072','070']);
  const previous={...statuses};
  for(const id of ['076','079']) statuses[id]='done';
  assert.deepEqual(ids(statuses),['072','070','076','079']);
  assert.deepEqual(ids(previous),['076','079','072','070']);
  assert.deepEqual(ids(validateBackup(JSON.parse(JSON.stringify(makeBackup(previous)))).statuses),ids(previous));
  assert.deepEqual(sample.map(s=>s.id),['070','072','076','079']);
});
test('备份往返不丢状态或未知ID；名单新增只补待练级',()=>{
  const statuses=state();statuses['070']='done';statuses['072']='unowned';statuses.Future001='done';
  const backup=validateBackup(JSON.parse(JSON.stringify(makeBackup(statuses))));
  assert.deepEqual(backup.statuses,statuses);
  const future=reconcile([...ships,{id:'Future002'}],backup);
  assert.equal(future.statuses['070'],'done');assert.equal(future.statuses.Future001,'done');
  assert.equal(future.statuses.Future002,'pending');assert.equal(future.added,1);
  const undo={...statuses};statuses['070']='pending';assert.equal(undo['070'],'done');
});
test('首次默认稀有度；明确指定的旧排序仍生效',()=>{
  assert.equal(DEFAULT_FILTERS.sort,'rarity');
  const sample=[ships.find(s=>s.id==='070'),ships.find(s=>s.id==='076')];
  const statuses=reconcile(sample).statuses;
  assert.deepEqual(filterShips(sample,statuses,filter({sort:'id'})).map(s=>s.id),['070','076']);
  assert.deepEqual(filterShips(sample,statuses,filter({})).map(s=>s.id),['076','070']);
});
test('待觉醒独立筛选和计数，未计入120级奖励；达到120后才获得科技',()=>{
  const sample=ships.filter(s=>['070','072','076','079'].includes(s.id));
  const statuses={'070':'pending','072':'awakening','076':'unowned','079':'done'};
  assert.deepEqual(counts(sample,statuses),{done:1,pending:1,awakening:1,unowned:1});
  assert.deepEqual(filterShips(sample,statuses,filter({status:'awakening'})).map(s=>s.id),['072']);
  const s=summarize(sample,statuses,'航母','装填');
  assert.equal(s.awakening,1);
  assert.equal(s.done,1);
  assert.equal(s.total,s.pending+s.awakening+s.done+s.unowned);
  statuses['072']='done';
  assert.equal(summarize(sample,statuses,'航母','装填').done,2);
  assert.equal(summarize(sample,statuses,'航母','装填').awakening,0);
});
test('四种排序下均先按待练级、待觉醒、未拥有、已完成分组',()=>{
  const sample=ships.filter(s=>['070','072','076','079','142','226'].includes(s.id));
  const statuses={'070':'done','072':'awakening','076':'pending','079':'unowned','142':'awakening','226':'done'};
  for(const sort of ['id','name','bonus','rarity']) {
    const result=filterShips(sample,statuses,filter({sort}));
    assert.deepEqual(result.map(s=>statuses[s.id]),['pending','awakening','awakening','unowned','done','done']);
  }
});
test('待觉醒备份使用v1兼容状态和可选ID列表；旧记录、新增船和未知ID无损往返',()=>{
  const statuses={'070':'done','072':'awakening',Plan010:'unowned',Future001:'awakening'};
  const original={...statuses};
  const backup=JSON.parse(JSON.stringify(makeBackup(statuses)));
  assert.equal(backup.version,1);
  assert.deepEqual(backup.statuses,{'070':'done','072':'pending',Plan010:'unowned',Future001:'pending'});
  assert.deepEqual(backup.awakening,['072','Future001']);
  assert.ok(Object.values(backup.statuses).every(s=>['pending','unowned','done'].includes(s)));
  assert.deepEqual(validateBackup(backup).statuses,original);
  assert.deepEqual(statuses,original);
  const updated=reconcile([{id:'070'},{id:'072'},{id:'New001'}],validateBackup(backup));
  assert.equal(updated.statuses['072'],'awakening');
  assert.equal(updated.statuses.Future001,'awakening');
  assert.equal(updated.statuses.New001,'pending');
  assert.equal(updated.added,1);
  const legacy=makeBackup({'070':'done','072':'pending'});
  assert.equal(Object.hasOwn(legacy,'awakening'),false);
  assert.deepEqual(validateBackup(legacy).statuses,legacy.statuses);
});
test('非法或冲突的待觉醒备份在应用前拒绝',()=>{
  const backup=makeBackup({'070':'done','072':'pending'});
  for(const awakening of [null,{},'072',[72],['Missing001'],['070'],['072','072'],['<script>']]) {
    assert.throws(()=>validateBackup({...backup,awakening}),/待觉醒记录/);
  }
  assert.deepEqual(validateBackup(backup).statuses,{'070':'done','072':'pending'});
});
test('10月22日五艘风帆舰奖励准确，旧存档更新仅新增五条待练记录',()=>{
  const expected=[
    ['760','长蛇号','风帆V','耐久',1],
    ['761','雷伊尔·贝号','风帆M','装填',1],
    ['762','铁角号','风帆S','耐久',2],
    ['763','水星号','风帆V','机动',1],
    ['764','塞利米耶号','风帆M','炮击',1],
  ];
  const addedIds=new Set(expected.map(([id])=>id));
  const oldShips=ships.filter(s=>!addedIds.has(s.id));
  const oldState=reconcile(oldShips).statuses;
  oldState['070']='done';oldState['072']='unowned';
  const updated=reconcile(ships,makeBackup(oldState));
  assert.equal(updated.added,5);
  for(const [id,status] of Object.entries(oldState)) assert.equal(updated.statuses[id],status);
  for(const [id,name,hull,stat,value] of expected){
    const ship=ships.find(s=>s.id===id);
    assert.equal(ship.name,name);assert.equal(ship.hull,hull);assert.equal(ship.faction,'飓风');
    assert.deepEqual(ship.bonuses,[{targets:['风帆'],stat,value}]);
    assert.equal(updated.statuses[id],'pending');
    assert.ok(filterShips(ships,updated.statuses,filter({target:'风帆',stat,search:name})).some(s=>s.id===id));
  }
});
test('新增四艘舰船（莫洛托夫、锡诺普、玛丽亚皇后、凯尔圣·META）奖励准确且兼容旧存档',()=>{
  const expected=[
    ['765','莫洛托夫','轻巡','北方联合','超稀有',['轻巡'],'炮击',2],
    ['766','锡诺普','战列','北方联合','超稀有',['战巡','战列','航战'],'炮击',1],
    ['767','玛丽亚皇后','战列','北方联合','精锐',['战巡','战列','航战'],'炮击',1],
    ['META067','凯尔圣·META','驱逐','META','精锐',['驱逐'],'炮击',1],
  ];
  const addedIds=new Set(expected.map(([id])=>id));
  const oldShips=ships.filter(s=>!addedIds.has(s.id));
  const oldState=reconcile(oldShips).statuses;
  oldState['070']='done';oldState['072']='unowned';
  const updated=reconcile(ships,makeBackup(oldState));
  assert.equal(updated.added,4);
  for(const [id,status] of Object.entries(oldState)) assert.equal(updated.statuses[id],status);
  for(const [id,name,hull,faction,rarity,targets,stat,value] of expected){
    const ship=ships.find(s=>s.id===id);
    assert.equal(ship.name,name);assert.equal(ship.hull,hull);assert.equal(ship.faction,faction);assert.equal(ship.rarity,rarity);
    assert.deepEqual(ship.bonuses,[{targets,stat,value}]);
    assert.equal(updated.statuses[id],'pending');
    assert.ok(filterShips(ships,updated.statuses,filter({target:targets[0],stat,search:name})).some(s=>s.id===id));
  }
});
test('新增七艘舰船（诺曼底、空想、乔治·莱格、卡萨尔、骑士保罗、可怖·META、克莱蒙梭·META）奖励准确且兼容旧存档',()=>{
  const expected=[
    ['769','诺曼底','战列','自由鸢尾','海上传奇',['战巡','战列','航战'],'炮击',1],
    ['770','空想','驱逐','自由鸢尾','海上传奇',['驱逐'],'炮击',1],
    ['771','乔治·莱格','轻巡','自由鸢尾','超稀有',['轻巡'],'炮击',1],
    ['772','卡萨尔','驱逐','维希教廷','精锐',['驱逐'],'炮击',1],
    ['773','骑士保罗','驱逐','维希教廷','精锐',['驱逐'],'炮击',1],
    ['META068','可怖·META','驱逐','META','超稀有',['驱逐'],'炮击',1],
    ['META069','克莱蒙梭·META','战列','META','超稀有',['战巡','战列','航战'],'炮击',2],
  ];
  const addedIds=new Set(expected.map(([id])=>id));
  const oldShips=ships.filter(s=>!addedIds.has(s.id));
  const oldState=reconcile(oldShips).statuses;
  oldState['070']='done';oldState['072']='unowned';
  const updated=reconcile(ships,makeBackup(oldState));
  assert.equal(updated.added,7);
  for(const [id,status] of Object.entries(oldState)) assert.equal(updated.statuses[id],status);
  for(const [id,name,hull,faction,rarity,targets,stat,value] of expected){
    const ship=ships.find(s=>s.id===id);
    assert.equal(ship.name,name);assert.equal(ship.hull,hull);assert.equal(ship.faction,faction);assert.equal(ship.rarity,rarity);
    assert.deepEqual(ship.bonuses,[{targets,stat,value}]);
    assert.equal(updated.statuses[id],'pending');
    assert.ok(filterShips(ships,updated.statuses,filter({target:targets[0],stat,search:name})).some(s=>s.id===id));
  }
});

test('错误格式、版本、状态及恶意ID被拒绝',()=>{
  for(const invalid of [null,[],{}, {app:'azur-tech-checklist',version:2,statuses:{}}, {app:'azur-tech-checklist',version:1,statuses:[]}, {app:'azur-tech-checklist',version:1,statuses:{'072':'120'}}, {app:'azur-tech-checklist',version:1,statuses:{'<script>':'done'}}]) assert.throws(()=>validateBackup(invalid));
});
test('解析器遇到空页面或不完整名单时拒绝替换',()=>{
  assert.throws(()=>parseWiki('<html>服务器维护中</html>'),/不完整/);
  assert.throws(()=>validateShips(ships.slice(0,3)),/不完整/);
  const duplicate=structuredClone(ships);duplicate[1].id=duplicate[0].id;
  assert.throws(()=>validateShips(duplicate),/重复/);
});
