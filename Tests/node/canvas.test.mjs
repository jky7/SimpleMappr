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
const [{readRow,readTable,suggestFix},doc,{fr},{withPrintedSize},regions,{COLORS,nextColor,swatches},{isZip,readWorkbook}]=await Promise.all([load(['coords']),load(['document']),load(['fr']),load(['filemeta']),load(['regions']),load(['colors']),load(['xlsx'])]);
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
 assert.equal(doc.previewForm({...d,on:{countries:true,relief:true}}).get('output'),'jpg','relief previews use fast JPEG');
 assert.equal(doc.downloadForm({...d,on:{countries:true,relief:true}},{filetype:'png',factor:3,name:'x'}).get('output'),'png','PNG downloads stay lossless');
 assert.ok(!form.get('bbox_rubberband'),'the server would zoom to it');assert.equal(form.get('coords[0][data]'),'1, 2\r\n3, 4');
 assert.equal(doc.downloadForm(d,{filetype:'png',factor:3,name:'x'}).get('bbox_rubberband'),'10,10,200,100');
 assert.equal(doc.downloadForm(d,{filetype:'docx',factor:3,name:'x'}).get('print_width'),'36.73','a cropped figure prints at the width of the crop');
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
