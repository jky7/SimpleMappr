import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile,readdir} from 'node:fs/promises';
import path from 'node:path';
import {build} from 'esbuild';
import {JSDOM} from 'jsdom';
import {deflateRawSync} from 'node:zlib';
const root=path.resolve(import.meta.dirname,'../..'),fixture=name=>readFile(path.join(root,'Tests/fixtures',name),'utf8').then(JSON.parse);
/** Bundles canvas modules in memory, so the tests run the same source as the browser. */
async function load(names){
 const contents=names.map(n=>`export * from './${n}';`).join('\n');
 const {outputFiles:[file]}=await build({stdin:{contents,resolveDir:path.join(root,'canvas/src'),loader:'ts'},bundle:true,write:false,format:'esm',platform:'node'});
 return import('data:text/javascript;base64,'+Buffer.from(file.text).toString('base64'));
}
// The page's configuration, in the server's own order.
globalThis.document={getElementById:()=>({textContent:JSON.stringify({layers:{countries:'',stateprovinces:'',lakesOutline:'',lakes:'',rivers:'',oceans:'',relief:''},labels:{lakenames:'',countrynames:''},language:'en',locale:'en_US',locales:[],projections:[]})})};
const [{readRow,readTable,suggestFix},doc,api,{fr},{withPrintedSize},regions,{COLORS,nextColor,swatches},geo,render,{isZip,readWorkbook}]=await Promise.all([load(['coords']),load(['document']),load(['api']),load(['fr']),load(['filemeta']),load(['regions']),load(['colors']),load(['geo']),load(['render']),load(['xlsx'])]);
const dom=new JSDOM('',{url:'http://localhost',runScripts:'outside-only'});dom.window.eval(await readFile(path.join(root,'public/javascript/map-document.js'),'utf8'));
const normalize=source=>JSON.parse(JSON.stringify(dom.window.SimpleMapprDocument.normalize(source)));test.after(()=>dom.window.close());

test('coordinates are read exactly as the server reads them',async()=>{
 for(const {text,place} of await fixture('coordinates.json')){
  const row=readRow(text),got=row.error?null:[row.lat,row.lon];
  if(place===null)assert.equal(got,null,JSON.stringify(text));
  else{assert.ok(got,JSON.stringify(text));place.forEach((v,i)=>assert.ok(Math.abs(v-got[i])<1e-8,`${JSON.stringify(text)} gave ${got}`));}
 }
});
test('fixes offered for a bad line are lines the server accepts',()=>{
 for(const [bad,good] of [['-73.5, 45.5e',null],['-118.08, 52.87','52.87, -118.08'],['4542, -75.69','45.42, -75.69'],['45N 73W','45, -73'],['45.5, -73.5,','45.5, -73.5']]){
  const fix=suggestFix(readRow(bad));
  assert.equal(fix,good,bad);if(fix)assert.equal(readRow(fix).error,undefined,fix);
 }
});
test('tables are grouped by name in every supported layout',()=>{
 const wolf=[{title:'Canis lupus',data:'52.87, -118.08\n44.6, -110.5'},{title:'Canis latrans',data:'39.55, -105.78'}];
 assert.deepEqual(readTable('Canis lupus, 52.87, -118.08\nCanis lupus, 44.6, -110.5\nCanis latrans, 39.55, -105.78','x'),wolf);
 assert.deepEqual(readTable('gbifID\tspecies\tdecimalLongitude\tdecimalLatitude\n1\tCanis lupus\t-118.08\t52.87\n2\tCanis lupus\t-110.5\t44.6\n3\tCanis latrans\t-105.78\t39.55','x'),wolf);
 assert.deepEqual(readTable('45.42, -75.69\n43.65, -79.38','Imported'),[{title:'Imported',data:'45.42, -75.69\n43.65, -79.38'}]);
 assert.equal(readTable('Just a sentence, with commas, in it','x'),null);
});
test('the downloadable template imports as it is',async()=>{
 const text=await readFile(path.join(root,'public/files/template.csv'),'utf8');
 assert.deepEqual(readTable(text,'x'),[{title:'Canis lupus',data:'52.87, -118.08\n44.6, -110.5'},{title:'Canis latrans',data:'39.55, -105.78'}]);
});
/** A workbook as Excel lays it out; `sheets` holds each sheet's rows as XML. */
function workbook(sheets,strings=''){
 const files={'xl/workbook.xml':`<workbook xmlns:r="r"><sheets>${sheets.map((s,i)=>`<sheet name="S${i}" ${s.hidden?'state="hidden" ':''}r:id="r${i}"/>`).join('')}</sheets></workbook>`,
  'xl/_rels/workbook.xml.rels':`<Relationships>${sheets.map((_,i)=>`<Relationship Id="r${i}" Target="${i%2?'/xl/':''}worksheets/s${i}.xml"/>`).join('')}</Relationships>`,'xl/sharedStrings.xml':`<sst>${strings}</sst>`};
 sheets.forEach((s,i)=>files[`xl/worksheets/s${i}.xml`]=`<worksheet><sheetData>${s.rows}</sheetData></worksheet>`);
 const local=[],central=[];let at=0;
 for(const [name,text] of Object.entries(files)){
  const n=Buffer.from(name),d=deflateRawSync(text),l=Buffer.alloc(30),c=Buffer.alloc(46);
  l.writeUInt32LE(0x04034b50);l.writeUInt16LE(8,8);l.writeUInt16LE(n.length,26);c.writeUInt32LE(0x02014b50);c.writeUInt16LE(8,10);c.writeUInt32LE(d.length,20);c.writeUInt16LE(n.length,28);c.writeUInt32LE(at,42);
  local.push(l,n,d);central.push(c,n);at+=30+n.length+d.length;
 }
 const e=Buffer.alloc(22);e.writeUInt32LE(0x06054b50);e.writeUInt16LE(central.length/2,10);e.writeUInt32LE(at,16);return new Uint8Array(Buffer.concat([...local,...central,e]));
}
test('an Excel workbook reads like the same table in a CSV',async()=>{
 globalThis.DOMParser=dom.window.DOMParser;
 const strings='<si><t>name</t></si><si><t>latitude</t></si><si><t>longitude</t></si><si><r><t>Canis </t></r><r><t>lupus</t></r><rPh><t>x</t></rPh></si>';
 const rows='<row><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row><row><c r="A2" t="s"><v>3</v></c><c r="B2"><v>52.869999999999997</v></c><c r="C2"><v>-118.08</v></c></row><row/><row><c r="A4" t="inlineStr"><is><t>Canis &quot;latrans&quot;</t></is></c><c r="B4"><v>39.55</v></c><c r="C4"><f>-100-5.78</f><v>-105.78</v></c></row>';
 const file=workbook([{hidden:true,rows:'<row><c><v>1</v></c></row>'},{rows:''},{rows}],strings);assert.ok(isZip(file));
 assert.deepEqual(readTable(await readWorkbook(file),'x'),[{title:'Canis lupus',data:'52.87, -118.08'},{title:'Canis "latrans"',data:'39.55, -105.78'}]);
 const cell=(r,v)=>`<c r="${r}" t="str"><v>${v}</v></c>`,read=async rows=>readTable(await readWorkbook(workbook([{rows}])),'x');
 assert.deepEqual(await read(`<row>${cell('B1','lat')+cell('C1','lon')}</row><row>${cell('A2','note')+cell('B2','45.5')+cell('C2','-73.6')}</row>`),[{title:'x',data:'45.5, -73.6'}]);
 assert.deepEqual(await read(`<row>${cell('A1','name,latitude,longitude')}</row><row>${cell('A2','Fox,50.2,-110.4')}</row>`),[{title:'Fox',data:'50.2, -110.4'}]);
 assert.equal(await readWorkbook(workbook([{rows:''}])),'');
 await assert.rejects(readWorkbook(file.subarray(0,60)));
 await assert.rejects(readWorkbook(workbook([{rows:' '.repeat(41*1024*1024)}])),/Too large/);
});
const sheet=(rows,strings)=>{globalThis.DOMParser=dom.window.DOMParser;return readWorkbook(workbook([{rows}],strings));},num=(r,v,t='n')=>`<c r="${r}" t="${t}"><v>${v}</v></c>`,HEAD='<row><c r="A1" t="str"><v>lat</v></c><c r="B1" t="str"><v>lon</v></c></row>';
test('Excel error and TRUE/FALSE cells are flagged and never plotted',async()=>{
 for(const [v,t] of [['#DIV/0!','e'],['#N/A','e'],['#VALUE!','e'],['#CALC!','e'],['1','b'],['0','b'],['1e999','n']])for(const head of [HEAD,''])for(const cells of [num('A2',v,t)+num('B2',42),num('A2',42)+num('B2',v,t),num('A2',v,t)+num('B2',v,t)]){
  const [group]=readTable(await sheet(`${head}<row>${cells}</row><row>${num('A3',45.5)+num('B3',-73.6)}</row>`),'x'),rows=group.data.split('\n').map(r=>readRow(r));
  assert.equal(rows.length,2,group.data);assert.ok(rows[0].error,`${v} gave ${group.data}`);assert.equal(rows[1].error,undefined);
 }
});
test('Excel numbers are written without an exponent',async()=>{
 for(const [v,want] of [['0.0000001','0.0000001'],['-1E-7','-0.0000001'],['1.2345E-9','0.0000000012345'],['-9.9999999999999995E-7','-0.000001'],['-1E-30','0'],['52.869999999999997','52.87'],['1E+21','1000000000000000000000']])
  assert.deepEqual(readTable(await sheet(`${HEAD}<row>${num('A2',v)+num('B2',42)}</row><row>${num('A3',42)+num('B3',v)}</row>`),'x'),[{title:'x',data:`${want}, 42\n42, ${want}`}],v);
 assert.ok(readRow('1000000000000000000000, 42').error);
});
test('sparse Excel rows cannot blow up the text',async()=>{
 const styled=Array.from({length:50},(_,i)=>`<row>${num(`A${i+1}`,45.5)+num(`B${i+1}`,-73.6)}<c r="XFD${i+1}" s="1"/></row>`).join('');
 assert.equal(await sheet(styled),Array(50).fill('45.5\t-73.6').join('\n'));
 for(const ref of ['XFE1','AAAA1','a1','1','A-1','__proto__'])await assert.rejects(sheet(`<row>${num(ref,1)}</row>`),/cell/,ref);
 await assert.rejects(sheet(`<row>${num('XFD1',1)}</row>`.repeat(700)),/Too large/);
 await assert.rejects(sheet('<row><c r="A1" t="s"><v>0</v></c></row>'.repeat(20),`<si><t>${'x'.repeat(1024*1024)}</t></si>`),/Too large/);
});
test('every kind of line ending keeps every row',async()=>{
 const rows=['Wolf,45.5,-73.6','Wolf,46.1,-72','Fox,50.2,-110.4',''],read=end=>readTable(rows.join(end),'x');
 assert.deepEqual(read('\n'),[{title:'Wolf',data:'45.5, -73.6\n46.1, -72'},{title:'Fox',data:'50.2, -110.4'}]);
 for(const end of ['\r','\r\n'])assert.deepEqual(read(end),read('\n'),JSON.stringify(end));
 // The site's own examples end their lines with CR alone.
 const example=async name=>readTable(await readFile(path.join(root,'public/files',name),'utf8'),'x').map(g=>[g.title,g.data.split('\n').length]);
 assert.deepEqual(await example('demo.txt'),[['Pardosa moesta',6],['Xysticus canadensis',5],['Trochosa terricola',2]]);
 assert.deepEqual(await example('demo2.csv'),[['Pardosa moesta',3],['Pardosa fuscula',1],['Pardosa xerampelina',2],['Trochosa terricola',3]]);
 assert.deepEqual(await example('demo3.txt'),[['Pardosa moesta',6]]);
});
test('every new layer gets a colour of its own',()=>{
 const kinds=Object.keys(COLORS),all=Object.values(COLORS).flat();
 assert.equal(new Set(all).size,30);assert.equal(new Set(kinds.map(k=>nextColor(k,[]))).size,3);
 for(const kind of kinds){
  const list=[];for(let i=0;i<10;i++)list.push({color:nextColor(kind,list)});
  assert.deepEqual(list.map(l=>l.color),COLORS[kind],kind);
  const [gone]=list.splice(3,1);assert.equal(nextColor(kind,list),gone.color,'a freed colour comes back');
  assert.equal(new Set(swatches(kind)).size,18);
 }
 assert.equal(nextColor('points',[{color:'5 5 5'},{color:'200 0 0'},{color:''}]),'36 98 178','colours close to one in use are passed over');
});
test('a map document survives a round trip through the canvas editor',async()=>{
 const saved=normalize(await fixture('editor-map-response.json')),once=doc.toMap(doc.fromMap(saved)),again=doc.toMap(doc.fromMap(normalize(once)));
 assert.deepEqual(normalize(again),normalize(once));
 saved.coords.forEach((row,i)=>assert.equal(normalize(once).coords[i].data,row.data));
 for(const key of ['bbox_map','projection','rotation','width','height'])if(saved[key]!==undefined&&saved[key]!=='')assert.equal(String(normalize(once)[key]),String(saved[key]),key);
});
test('empty rows keep the classic defaults, which that editor reads back from the document',()=>{
 const map=doc.toMap({...doc.blankDoc(),regions:[doc.newArea({title:'Home',data:'Canada',color:'1 2 3',border:false})]});
 assert.deepEqual([map.coords.length,map.wkt.length,map.regions.length],[3,3,3]);assert.deepEqual(map.regions[0],{title:'Home',data:'Canada',color:'1 2 3'});
 assert.deepEqual(map.regions[1],{title:'',data:'',color:'150 150 150',border:'on'});assert.deepEqual(map.coords[0],{title:'',data:'',color:'0 0 0',shape:'circle',size:10});
 const back=doc.fromMap(normalize(map));assert.deepEqual([back.points.length,back.wkt.length,back.regions.length],[0,0,1]);
});
test('a preview asks for what is switched on and never for the crop',()=>{
 const d={...doc.blankDoc(),on:{countries:true,rivers:false},crop:'10,10,200,100',points:[doc.newPoints({title:'a',data:'1, 2\n3, 4'})]},form=doc.previewForm(d);
 assert.ok(form.get('layers[countries]'));assert.equal(form.get('layers[rivers]'),null,'the server turns on every layer key it receives');
 assert.equal(form.get('output'),'png');
 assert.equal(doc.previewForm({...d,on:{countries:true,relief:true}}).get('output'),'png','relief previews stay lossless PNG');
 assert.equal(doc.downloadForm({...d,on:{countries:true,relief:true}},{filetype:'png',factor:3,name:'x'}).get('output'),'png','PNG downloads stay lossless');
 assert.ok(!form.get('bbox_rubberband'),'the server would zoom to it');assert.equal(form.get('coords[0][data]'),'1, 2\r\n3, 4');
 assert.equal(doc.downloadForm(d,{filetype:'png',factor:3,name:'x'}).get('bbox_rubberband'),'10,10,200,100');
 assert.equal(doc.downloadForm(d,{filetype:'docx',factor:3,name:'x'}).get('print_width'),'36.73','a cropped figure prints at the width of the crop');
});
test('previewScale stays 1 on 1x screens and caps native HiDPI scale within server limits',()=>{
 assert.equal(api.previewScale(900,450,1),1);
 assert.equal(api.previewScale(900,450,1.005),1);
 assert.equal(api.previewScale(1715,1010,1.111),1.11);
 assert.equal(api.previewScale(900,450,2),2);
 assert.equal(api.previewScale(900,450,3),2,'capped at 2x');
 const fullHdRetina=api.previewScale(1920,1080,2);
 assert.equal(fullHdRetina,1.38,'2x full-screen stays within the 4 MP preview pixel budget');
 assert.ok(Math.round(1920*fullHdRetina)*Math.round(1080*fullHdRetina)<=4000000);
 assert.equal(api.previewScale(3840,2160,2),1,'already above 4 MP stays 1x');
});
test('layers are sent in the order of the classic checkboxes, which decides what is drawn on top',()=>{
 const d={...doc.blankDoc(),on:{relief:true,grid:true,countrynames:true,lakenames:true,rivers:true,countries:true,retired:true}},sent=[...doc.previewForm(d).keys()].filter(k=>k.startsWith('layers'));
 assert.deepEqual(sent,['countries','rivers','relief','lakenames','countrynames','grid'].map(k=>`layers[${k}]`));assert.deepEqual(Object.keys(doc.toMap(d).layers).map(k=>`layers[${k}]`),sent);
});
test('places are written and read back in the server notation',()=>{
 for(const text of ['Canada, Mexico','USA[MT|WA]','CAN[AB ON], USA[VA]'])assert.deepEqual(regions.readPlaces(regions.writePlaces(regions.readPlaces(text))),regions.readPlaces(text));
});
test('printed size is written into the file without touching its pixels',async()=>{
 const png=await readFile(path.join(root,'public/images/basemap.png')),out=Buffer.from(await (await withPrintedSize(new Blob([png],{type:'image/png'}),'png',900,450,174)).arrayBuffer());
 const at=out.indexOf('pHYs');assert.ok(at>0);assert.equal(out.readUInt32BE(at+4),Math.round(900/.174));assert.equal(out[at+12],1);
 const idat=b=>{const parts=[];for(let i=8;i<b.length;){const n=b.readUInt32BE(i);if(b.toString('latin1',i+4,i+8)==='IDAT')parts.push(b.subarray(i+8,i+8+n));i+=12+n;}return Buffer.concat(parts);};
 assert.ok(idat(out).equals(idat(png)));
});
test('every string has a French translation and none is left over',async()=>{
 const used=new Set(),folder=path.join(root,'canvas/src');
 for(const name of await readdir(folder)){
  if(name==='fr.ts'||name==='i18n.ts')continue;const source=await readFile(path.join(folder,name),'utf8');
  for(const m of source.matchAll(/\bt\(\s*('(?:\\.|[^'\\])*')/g))used.add(eval(m[1]));
  for(const m of source.matchAll(/\bn\([^,()]+(?:\([^)]*\))?,\s*('(?:\\.|[^'\\])*'),\s*('(?:\\.|[^'\\])*')/g)){used.add(eval(m[1]));used.add(eval(m[2]));}
  assert.ok(!/\bt\(\s*[^'\s)]/.test(source.replace(/\bt\(text/g,'')),`${name} translates a computed string, which this test cannot check`);
 }
 assert.deepEqual([...used].filter(s=>!(s in fr)),[]);assert.deepEqual(Object.keys(fr).filter(s=>!used.has(s)),[]);
 for(const [en,text] of Object.entries(fr))assert.deepEqual((text.match(/\{\w+\}/g)??[]).sort(),(en.match(/\{\w+\}/g)??[]).sort(),en);
});
test('recent viewport cache retains panned frames, clears on edits, and orders backdrops cleanly',()=>{
 const base=doc.blankDoc(),pic=(src,bbox,w=1000,h=500,extra={})=>({src,w,h,frame:{w,h,bbox,projection:'epsg:4326',origin:'',rotation:0,...extra.frame},interim:extra.interim,scale:extra.scale});
 const keyA=render.styleKey(doc.previewForm({...base,bbox:'-100,-20,0,30',width:1920,height:1080}));
 const keyB=render.styleKey(doc.previewForm({...base,bbox:'-40,-10,60,40',width:1920,height:1080}));
 assert.equal(keyA,keyB,'panning and zooming at the same size keep the same style key');
 assert.notEqual(keyA,render.styleKey(doc.previewForm({...base,bbox:'-100,-20,0,30',width:1920,height:1080}),1.5),'DPR scale changes invalidate the cache');
 assert.notEqual(keyA,render.styleKey(doc.previewForm({...base,bbox:'-100,-20,0,30',width:900,height:450})),'changing map size invalidates the cache');
 assert.notEqual(keyA,render.styleKey(doc.previewForm({...base,on:{countries:true,relief:true}})),'layer changes invalidate the cache');
 assert.notEqual(keyA,render.styleKey(doc.previewForm({...base,rotation:15})),'rotation invalidates the cache');
 assert.notEqual(keyA,render.styleKey(doc.previewForm({...base,points:[doc.newPoints({title:'a',data:'45, -73'})]})),'point edits invalidate the cache');

 // Panning A -> B -> C keeps A and B without revoking them; Pass 2 hi-res drops Pass 1 interim.
 const a=pic('blob:a','-100,-25,0,25'),bInterim=pic('blob:b-fast','-50,-25,50,25',1000,500,{interim:true}),b=pic('blob:b','-50,-25,50,25'),c=pic('blob:c','0,-25,100,25');
 let state=render.rememberFrame([],a,bInterim,true);
 assert.deepEqual(state.recent.map(p=>p.src),['blob:a']);assert.deepEqual(state.evicted,[]);
 state=render.rememberFrame(state.recent,bInterim,b,true);
 assert.deepEqual(state.recent.map(p=>p.src),['blob:a']);assert.deepEqual(state.evicted,['blob:b-fast']);
 state=render.rememberFrame(state.recent,b,c,true);
 assert.deepEqual(state.recent.map(p=>p.src),['blob:a','blob:b']);assert.deepEqual(state.evicted,[]);

 // Tiny jiggle near A supersedes the older near-duplicate instead of filling extra slots.
 const aNear=pic('blob:a2','-99,-25,1,25');
 state=render.rememberFrame(state.recent,aNear,c,true);
 assert.deepEqual(state.recent.map(p=>p.src),['blob:b','blob:a2']);assert.deepEqual(state.evicted,['blob:a']);

 // Style change clears and evicts every cached frame plus the replaced current picture.
 const cleared=render.rememberFrame(state.recent,c,pic('blob:new','-100,-25,0,25'),false);
 assert.deepEqual(cleared.recent,[]);assert.deepEqual(cleared.evicted,['blob:b','blob:a2','blob:c']);

 // Pixel budget trims large 4K frames and HiDPI frames by decoded device pixels while keeping at least one previous frame.
 let big=[];
 for(let i=0;i<5;i++)big=render.rememberFrame(big,pic(`blob:4k-${i}`,`${-160+i*30},-20,${-100+i*30},20`,3840,2160),pic(`blob:4k-cur-${i}`,`${-130+i*30},-20,${-70+i*30},20`,3840,2160),true).recent;
 assert.ok(big.length>=1&&big.length<=3,'4K frames stay within the pixel budget');
 assert.equal(big.at(-1).src,'blob:4k-4');
 let hidpi=[];
 for(let i=0;i<5;i++)hidpi=render.rememberFrame(hidpi,pic(`blob:hi-${i}`,`${-160+i*30},-20,${-100+i*30},20`,1920,1080,{scale:2}),pic(`blob:hi-cur-${i}`,`${-130+i*30},-20,${-70+i*30},20`,1920,1080,{scale:2}),true).recent;
 assert.ok(hidpi.length>=1&&hidpi.length<=3,'2x HiDPI frames stay within the decoded pixel budget');

 // Visibility culls off-screen and mismatched-projection frames, and orders coarsest -> finer -> same-scale (completed over interim).
 const view={w:1000,h:500,bbox:'-50,-25,50,25',projection:'epsg:4326',origin:'',rotation:0},m=geo.mapping(view);
 // Panning back over a frame panned 500 px to the left places it at exact (-500, 0) with k = 1.
 const leftBbox=geo.panned(view,500,0);
 const pool=[
  pic('blob:off','100,-25,180,25'),
  pic('blob:proj','-50,-25,50,25',1000,500,{frame:{projection:'epsg:54030'}}),
  pic('blob:fine','-25,-12.5,25,12.5'),
  pic('blob:same-old',leftBbox),
  pic('blob:coarse','-150,-75,150,75'),
  pic('blob:same-interim','-60,-25,40,25',1000,500,{interim:true}),
  pic('blob:same-new','-20,-25,80,25'),
 ];
 const shown=render.visibleRecent(pool,view,m);
 assert.deepEqual(shown.map(x=>x.p.src),['blob:coarse','blob:fine','blob:same-interim','blob:same-old','blob:same-new']);
 const placedA=shown.find(x=>x.p.src==='blob:same-old');
 assert.equal(placedA.at.k,1);assert.equal(placedA.at.left,-500);assert.equal(placedA.at.top,0);
});

test('both editors use the same bounds for a zoom around a pointer and a drag',async()=>{
 const {transformed}=await load(['pictures']);
 for(const rotation of [0,35]){
  const f={w:900,h:450,bbox:'-120,10,-70,35',projection:'epsg:4326',origin:'',rotation},half=rotation?0:.5;
  assert.equal(transformed(f,-120,-60,1.4),geo.zoomed(f,1.4,300-half,150-half));
  assert.equal(transformed(f,120,20,1),geo.panned(f,120,20));
 }
});
test('shared import detects spreadsheet encodings and appends to matching layers without recolouring',async()=>{
 const {decodeText,joinGroups}=await load(['shared']);
 assert.equal(decodeText(Uint8Array.of(0xff,0xfe,65,0)),'A');
 assert.equal(decodeText(Uint8Array.of(0xfe,0xff,0,65)),'A');
 assert.equal(decodeText(Uint8Array.of(0xe9)),'é');
 const original={title:'Wolf',data:'1,2',color:'255 0 0'};
 const result=joinGroups([original],[{title:'Wolf',data:'3,4'},{title:'Fox',data:'5,6'}],x=>x,'points');
 assert.deepEqual(result[0],{...original,data:'1,2\n3,4'});
 assert.equal(original.data,'1,2');assert.notEqual(result[1].color,original.color);
});

test('Beta full screen keeps document figure size in shared storage and restores full screen on reload, undo, and handoff',async()=>{
 const win=new JSDOM('',{url:'http://localhost',runScripts:'outside-only'}).window;
 win.eval(await readFile(path.join(root,'public/javascript/map-document.js'),'utf8'));
 win.eval(await readFile(path.join(root,'public/javascript/editor-storage.js'),'utf8'));
 Object.defineProperty(win,'innerWidth',{value:1733,configurable:true});
 Object.defineProperty(win,'innerHeight',{value:1029,configurable:true});
 const prev={window:globalThis.window,localStorage:globalThis.localStorage,sessionStorage:globalThis.sessionStorage,addEventListener:globalThis.addEventListener,Blob:globalThis.Blob};
 Object.assign(globalThis,{window:win,localStorage:win.localStorage,sessionStorage:win.sessionStorage,addEventListener:win.addEventListener.bind(win),Blob:win.Blob});
 try{
  const mod=await load(['store','persist','config']);
  mod.startStorage();
  mod.act().set({room:{w:1733,h:1029}});
  mod.fillWindow();
  assert.equal(mod.isFull(mod.act()),true);
  assert.deepEqual([mod.act().doc.width,mod.act().doc.height],[1733,1029]);
  mod.keep();
  const shared=win.SimpleMapprStorage.current();
  assert.deepEqual([shared.width,shared.height],[900,450],'shared document keeps figure size rather than raw full-screen window dimensions');
  assert.deepEqual(JSON.parse(win.localStorage.getItem('simplemappr.canvas.screen')),{w:900,h:450});

  // Reloading Beta synchronously re-enters full screen for the current window.
  mod.useStore.setState({doc:doc.blankDoc(),past:[],future:[]});
  mod.startStorage();
  assert.equal(mod.isFull(mod.act()),true);
  assert.deepEqual([mod.act().doc.width,mod.act().doc.height],[1733,1029]);

  // Choosing an explicit figure size exits full screen, strips full-screen dims from past timeline entries, and Undo restores full screen cleanly.
  mod.setSize(1314,740);
  mod.keep();
  assert.equal(mod.isFull(mod.act()),false);
  assert.equal(win.localStorage.getItem('simplemappr.canvas.screen'),'');
  assert.deepEqual([win.SimpleMapprStorage.current().width,win.SimpleMapprStorage.current().height],[1314,740]);
  for(const pastDoc of win.SimpleMapprStorage.timeline().past)assert.notEqual(pastDoc.width,1733,'past timeline entries must not leak raw full-screen pixels');
  mod.act().undo();
  assert.equal(mod.isFull(mod.act()),true,'undo back to a full-screen snapshot restores full-screen state');
  mod.keep();
  assert.deepEqual([win.SimpleMapprStorage.current().width,win.SimpleMapprStorage.current().height],[900,450]);
  assert.deepEqual(JSON.parse(win.localStorage.getItem('simplemappr.canvas.screen')),{w:900,h:450});

  // Sign-in handOff strips raw window pixels and survives a window resize across the login redirect.
  mod.handOff();
  const handed=JSON.parse(win.sessionStorage.getItem('simplemappr.canvas.handoff'));
  assert.deepEqual([handed.width,handed.height],[900,450]);
  Object.defineProperty(win,'innerWidth',{value:1600,configurable:true});
  Object.defineProperty(win,'innerHeight',{value:950,configurable:true});
  mod.config.user='tester';
  mod.useStore.setState({doc:doc.blankDoc(),past:[],future:[]});
  mod.startStorage();
  assert.equal(mod.isFull(mod.act()),true);
  assert.deepEqual([mod.act().doc.width,mod.act().doc.height],[1600,950]);
  assert.deepEqual(mod.act().doc.full,{width:900,height:450});

  // Legacy "WxH" screen entry migrates cleanly in Beta too.
  mod.config.user=null;
  win.SimpleMapprStorage.current({schema_version:1,width:1733,height:1029,layers:{countries:'on'},options:{}});
  win.localStorage.setItem('simplemappr.canvas.screen','1733x1029');
  mod.useStore.setState({doc:doc.blankDoc(),past:[],future:[]});
  mod.startStorage();
  assert.equal(mod.isFull(mod.act()),true);
  assert.deepEqual([mod.act().doc.width,mod.act().doc.height],[1600,950]);
  assert.deepEqual(mod.act().doc.full,{width:900,height:450});
 }finally{
  Object.assign(globalThis,prev);win.close();
 }
});
test('Beta updates the opened map only from the document it was opened as',async()=>{
 const win=new JSDOM('',{url:'http://localhost',runScripts:'outside-only'}).window;
 win.eval(await readFile(path.join(root,'public/javascript/map-document.js'),'utf8'));
 win.eval(await readFile(path.join(root,'public/javascript/editor-storage.js'),'utf8'));
 const prev={window:globalThis.window,localStorage:globalThis.localStorage,sessionStorage:globalThis.sessionStorage,addEventListener:globalThis.addEventListener};
 Object.assign(globalThis,{window:win,localStorage:win.localStorage,sessionStorage:win.sessionStorage,addEventListener:win.addEventListener.bind(win)});
 try{
  const mod=await load(['store','persist','config']),{act,useStore}=mod,sites=()=>({...doc.blankDoc(),title:'Sites'}),link={mid:7,title:'Sites',share:null};
  mod.config.user=mod.config.user||{username:'owner'};mod.startStorage();
  useStore.setState({doc:sites(),past:[],future:[],saved:null});
  act().load(sites(),link);act().edit(()=>({title:'Renamed'}));act().edit(()=>({width:500}));act().undo();act().undo();
  assert.equal(act().saved.mid,7,'undoing edits keeps the opened map');
  act().undo();assert.equal(act().doc.title,'Sites');assert.equal(act().saved,null,'undo past opening forgets it, even with the same title');

  act().load(sites(),link);mod.keep();
  const reload=()=>{useStore.setState({doc:doc.blankDoc(),past:[],future:[],saved:null});mod.startStorage();return act().saved;};
  assert.equal(reload()?.mid,7,'a reload keeps the opened map');
  // Restored history can hold other documents. Saving one of them must not link its neighbours.
  act().load({...doc.blankDoc(),title:'Other'});act().load(sites());act().edit(()=>({width:500}));mod.keep();reload();
  act().undo();useStore.setState({saved:link});act().edit(()=>({width:510}));act().undo();assert.equal(act().saved?.mid,7);
  act().undo();assert.equal(act().saved,null);
  act().load(sites(),link);mod.keep();
  // The classic editor starts another map with the same title in the shared browser copy.
  win.SimpleMapprStorage.current({...win.SimpleMapprStorage.current(),width:640});
  assert.equal(reload(),null,'a copy written by the classic editor is another document');
 }finally{Object.assign(globalThis,prev);win.close();}
});
