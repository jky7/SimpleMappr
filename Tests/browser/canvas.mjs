import {chromium,firefox,expect} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';

// The canvas editor must show and download exactly what the classic editor does for the same settings.
const base=process.env.SIMPLEMAPPR_TEST_URL||'http://127.0.0.1:8080';
const origin=new URL(base).origin,site=base.replace(/\/$/,'');
const output=process.env.SIMPLEMAPPR_BROWSER_OUTPUT||'/receipts';
await mkdir(output,{recursive:true});
const receipts=[];let failures=0;

const points={title:'Wolves',data:'45.5, -73.6\n58°31\'58"N, 100°21\'44"W',shape:'star',size:14,color:'200 0 0',shadow:'on'};
const maps=[
 {name:'everything on',layers:null,gridspace:'10',border_thickness:2,coords:[points,{title:'Foxes',data:'10, 20\n-30, 140',shape:'opentriangle',size:8,color:'0 0 0'}],regions:[{title:'Home',data:'Canada',color:'120 180 120',border:'on',hatch:'on'}],wkt:[{title:'Study',data:'POLYGON((-70 63,-70 48,-106 48,-106 63,-70 63))\nLINESTRING(0 0,40 30)',color:'0 0 200',hatch:'on'}]},
 {name:'projected',layers:['countries','grid'],projection:'esri:102009',projection_map:'esri:102009',origin:'-96',origin_map:'-96',bbox_map:'-5000000,-2500000,5000000,2500000',hide_gridlabel:'on',border_thickness:.5,coords:[points]},
 {name:'turned',layers:['countries'],rotation:35,bbox_map:'-130,20,-50,60',coords:[points]},
 {name:'cropped',layers:['countries'],bbox_map:'-130,20,-50,60',bbox_rubberband:'100,50,500,300',coords:[points]},
];
function document(map,filetype){
 const {name,layers,...rest}=map;
 return {schema_version:1,save:{title:'Browser '+name},coords:[],regions:[],wkt:[],layers:Object.fromEntries(layers.map(layer=>[layer,'on'])),projection:'epsg:4326',projection_map:'epsg:4326',origin:'',origin_map:'',bbox_map:'-180,-90,180,90',bbox_rubberband:'',rotation:0,width:900,height:450,gridspace:'',border_thickness:1.25,download_factor:3,download_filetype:filetype,options:{},...rest};
}
// Chromium and Firefox both decode a PNG here, so what is compared is what a reader sees.
const pixels=(page,source)=>page.evaluate(async source=>{
 const image=new Image();image.src=source.startsWith('data:')?source:document.querySelector(source).src;await image.decode();
 const canvas=document.createElement('canvas');canvas.width=image.naturalWidth;canvas.height=image.naturalHeight;const context=canvas.getContext('2d');context.drawImage(image,0,0);
 const data=context.getImageData(0,0,canvas.width,canvas.height).data,hash=[...new Uint8Array(await crypto.subtle.digest('SHA-256',data))].map(x=>x.toString(16).padStart(2,'0')).join('');
 let ink=0;for(let i=0;i<data.length;i+=4)if(data[i]+data[i+1]+data[i+2]<380)ink++;
 return {size:`${canvas.width}x${canvas.height}`,hash,ink};
},source);

for(const name of (process.env.SIMPLEMAPPR_BROWSERS||'chromium,firefox').split(',')){
 const browser=await({chromium,firefox}[name]).launch({headless:true});
 const receipt={browser:name,version:browser.version(),pictures:[],violations:[],checks:[],outbound:[],pageErrors:[]};receipts.push(receipt);
 async function visit(editor,stored,options={}){
  const context=await browser.newContext({viewport:{width:1365,height:900},locale:'en-US',acceptDownloads:true,serviceWorkers:'block',...options});
  await context.route('**/*',route=>{const url=new URL(route.request().url());if(url.origin!==origin){receipt.outbound.push(url.origin);return route.abort();}return route.continue();});
  if(stored)await context.addInitScript(current=>localStorage.setItem('simplemappr.editor.v1.guest',JSON.stringify({schema_version:1,history:{},crop:null,current})),stored);
  const page=await context.newPage();page.setDefaultTimeout(20000);page.on('pageerror',error=>receipt.pageErrors.push(error.message));
  await page.goto(site+(editor==='canvas'?'/beta':'/'));
  if(editor==='canvas')await page.locator('#figure[data-ready=true] img.picture').waitFor();
  else if(stored)await page.waitForFunction(()=>/^blob:/.test(document.querySelector('#mapOutputImage').getAttribute('src'))&&document.querySelector('#mapOutput').getAttribute('aria-busy')!=='true');
  return page;
 }
 async function saved(page,button){
  const [download]=await Promise.all([page.waitForEvent('download',{timeout:60000}),button.click()]);return readFile(await download.path());
 }
 async function check(label,run){
  try{receipt.checks.push({label,status:'PASS',...await run()});}catch(error){failures++;receipt.checks.push({label,status:'FAIL',error:error.message.slice(0,2000)});}
 }
 try{
  const start=await visit('canvas'),config=JSON.parse(await start.locator('#canvas-config').textContent());
  maps[0].layers=[...Object.keys(config.layers).filter(layer=>!/^(relief|conservation|ecoregions)/.test(layer)),...Object.keys(config.labels),'grid'];
  await check('a new map looks the same before anything is chosen',async()=>{
   const classic=await visit('classic');const both=await Promise.all([pixels(classic,'#mapOutputImage'),pixels(start,'img.picture')]);
   // The classic editor opens on a stored picture of the full Natural Earth data; the small test profile draws coarser coastlines.
   if(Object.keys(config.layers).length>8)expect(both[1]).toEqual(both[0]);else expect(both[1].size).toBe(both[0].size);
   await classic.context().close();return {picture:both[1]};
  });
  await start.context().close();
  for(const map of maps)await check('same map: '+map.name,async()=>{
   const stored=document(map,map.name==='cropped'?'svg':'png'),[classic,canvas]=await Promise.all([visit('classic',stored),visit('canvas',stored)]);
   const seen=await Promise.all([[classic,'#mapOutputImage','#mapLegend img','#mapOutputScale'],[canvas,'img.picture','img.legend','img.scalebar']].map(async([page,...parts])=>{const out=[];for(const part of parts)out.push(await pixels(page,part));return out;}));
   expect(seen[1]).toEqual(seen[0]);expect(seen[0][0].ink).toBeGreaterThan(500);
   await classic.locator('a.toolsDownload').click();await canvas.keyboard.press('Control+d');
   const files=await Promise.all([saved(classic,classic.getByRole('dialog',{name:'Download',exact:true}).getByRole('button',{name:'Download',exact:true})),saved(canvas,canvas.locator('.ex-go'))]);
   if(stored.download_filetype==='png')expect(await pixels(canvas,'data:image/png;base64,'+files[1].toString('base64'))).toEqual(await pixels(classic,'data:image/png;base64,'+files[0].toString('base64')));
   else{
    expect(files[1].toString('utf8')).toEqual(files[0].toString('utf8'));
    expect(files[1].toString('utf8')).toMatch(/<svg\b[^>]*\swidth="[\d.]+mm"/);
   }
   await classic.context().close();await canvas.context().close();return {picture:seen[0][0]};
  });
  await check('an imported file gives the same places in both editors',async()=>{
   const drawing=(name,shape)=>`<Placemark><name>${name}</name>${shape}</Placemark>`,files={
    'old-mac.csv':'Wolf,45.5,-73.6\rWolf,46.1,-72\rFox,50.2,-110.4\r',
    'drawings.kml':'<?xml version="1.0"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document>'+drawing('Range','<Polygon><outerBoundaryIs><LinearRing><coordinates>-106,48 -70,48 -70,63 -106,63 -106,48</coordinates></LinearRing></outerBoundaryIs></Polygon>')+drawing('Route','<LineString><coordinates>0,0 40,30</coordinates></LineString>')+drawing('Wolf','<Point><coordinates>10,20</coordinates></Point>')+'</Document></kml>',
   };
   for(const [name,text] of Object.entries(files)){
    const file={name,mimeType:'',buffer:Buffer.from(text)},[classic,canvas]=await Promise.all([visit('classic'),visit('canvas')]),empty=(await pixels(canvas,'img.picture')).hash;
    const read=page=>page.evaluate(()=>{const map=JSON.parse(localStorage.getItem('simplemappr.editor.v1.guest'))?.current,groups=rows=>(rows||[]).filter(row=>row.data).map(row=>[row.title,row.data.split(/\r?\n/).length,row.color]);return map&&[groups(map.coords),groups(map.wkt)];}),places=read=>read.map(rows=>rows.map(row=>row.slice(0,2)));
    const old=await classic.locator('#mapOutputImage').getAttribute('src');await classic.locator('#fileInput').setInputFiles(file);
    await classic.waitForFunction(old=>{const image=document.querySelector('#mapOutputImage');return image.getAttribute('src')!==old&&image.complete&&document.querySelector('#mapOutput').getAttribute('aria-busy')!=='true';},old);
    await canvas.locator('input[type=file]').first().setInputFiles(file);await expect.poll(async()=>(await pixels(canvas,'img.picture')).hash).not.toBe(empty);
    await expect.poll(()=>read(canvas)).not.toBeNull();const [there,here]=[await read(classic),await read(canvas)];expect(places(here)).toEqual(places(there));
    expect(there).toEqual(here);
    if(name==='old-mac.csv')expect(here).toEqual([[['Wolf',2,'0 0 0'],['Fox',1,'214 40 40']],[]]);
    else{expect(here[1].map(row=>row[2])).toEqual(['66 133 214','225 105 30']);expect((await pixels(classic,'#mapOutputImage')).hash).not.toBe(empty);}
    await expect.poll(()=>pixels(canvas,'img.picture')).toEqual(await pixels(classic,'#mapOutputImage'));
    await classic.context().close();await canvas.context().close();
   }
   return {};
  });
  await check('every new layer gets a colour of its own',async()=>{
   const page=await visit('canvas'),colors=()=>page.evaluate(()=>{const map=JSON.parse(localStorage.getItem('simplemappr.editor.v1.guest'))?.current;return ['coords','regions','wkt'].map(kind=>(map?.[kind]||[]).filter(row=>row.title).map(row=>row.color));});
   for(const name of ['Add a point layer','Add a region layer','Add a drawing layer'])for(let i=0;i<3;i++)await page.getByRole('button',{name,exact:true}).click();
   await expect.poll(colors).toEqual([['0 0 0','214 40 40','36 98 178'],['253 180 98','141 211 199','195 180 225'],['66 133 214','225 105 30','40 155 105']]);
   await page.getByRole('button',{name:'Change the symbol of Region 2',exact:true}).click();await expect(page.getByRole('radiogroup',{name:'Colour'}).getByRole('radio',{checked:true})).toHaveAccessibleName('RGB 141 211 199');
   const seen=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).analyze();expect(seen.violations.map(v=>v.id)).toEqual([]);await page.screenshot({path:path.join(output,name+'-canvas-colours.png')});await page.keyboard.press('Escape');
   await page.getByRole('button',{name:'Give each layer its own symbol'}).click();await expect.poll(async()=>(await colors())[0]).toEqual(['0 0 0','214 40 40','36 98 178']);await expect(page.getByRole('button',{name:'Give each layer its own symbol'})).toHaveCount(0);
   await page.context().close();return {};
  });
  await check('moving between the editors loses nothing',async()=>{
   const first=await visit('classic'),store=()=>first.evaluate(()=>JSON.parse(localStorage.getItem('simplemappr.editor.v1.guest')).current);
   await first.locator('a[href="#map-points"]').click();await first.locator('[name="coords[0][title]"]').fill('Shared');await first.locator('[name="coords[0][data]"]').fill('45.5, -73.6');
   const drawn=first.waitForResponse(response=>new URL(response.url()).pathname.endsWith('/application.json'));await first.locator('#map-points button.submitForm').click();await drawn;await first.waitForFunction(()=>document.querySelector('#mapOutput').getAttribute('aria-busy')!=='true');
   await first.goto(site+'/beta');await first.locator('#figure[data-ready=true] img.picture').waitFor();await expect(first.getByLabel('Legend text')).toHaveValue('Shared');await first.getByLabel('Legend text').fill('Renamed');await expect.poll(async()=>(await store()).coords[0].title).toBe('Renamed');
   // A canvas tab nobody touches must not write its older copy over newer work when it closes.
   const idle=await first.context().newPage();await idle.goto(site+'/beta');await idle.locator('#figure[data-ready=true] img.picture').waitFor();
   await first.goto(site+'/');await first.waitForFunction(()=>document.querySelector('[name="coords[0][title]"]').value==='Renamed');await first.locator('a[href="#map-regions"]').click();
   await expect(first.locator('#mapOutput')).toHaveAttribute('aria-busy','false');
   await first.locator('a[href="#map-preview"]').click();
   await first.locator('a.toolsUndo').click();
   await expect(first.locator('[name="coords[0][title]"]')).toHaveValue('Shared');
   await first.goto(site+'/beta');await first.locator('#figure[data-ready=true] img.picture').waitFor();
   await first.keyboard.press('Control+y');await expect(first.getByLabel('Legend text')).toHaveValue('Renamed');
   await expect.poll(async()=>(await store()).coords[0].title).toBe('Renamed');
   await first.goto(site+'/');await expect(first.locator('#mapOutput')).toHaveAttribute('aria-busy','false');
   await first.locator('a[href="#map-regions"]').click();
   await expect(first.locator('[name="regions[0][color]"]')).toHaveValue('253 180 98');await expect(first.locator('[name="regions[0][border]"]')).toBeChecked();
   await first.locator('[name="regions[0][title]"]').fill('Home');await first.locator('[name="regions[0][data]"]').fill('Canada');await first.keyboard.press('Escape');
   const again=first.waitForResponse(response=>new URL(response.url()).pathname.endsWith('/application.json'));await first.locator('#map-regions button.submitForm').click();await again;await expect.poll(async()=>(await store()).regions[0].data).toBe('Canada');
   await idle.goto('about:blank');await idle.close();expect((await store()).regions[0].data).toBe('Canada');await first.context().close();
  });
  if(config.loginEnabled)await check('signing in starts from this editor and leads back to it',async()=>{
   const page=await visit('canvas'),handed=()=>page.evaluate(()=>sessionStorage.getItem('simplemappr.canvas.handoff'));
   await page.getByLabel('Map title').fill('Kept');await page.getByRole('button',{name:'SimpleMappr menu'}).click();await page.getByRole('menuitem',{name:'Sign in'}).click();
   await page.waitForURL(url=>url.pathname.endsWith('/login')&&url.searchParams.get('editor')==='beta');expect(JSON.parse(await handed()).save.title).toBe('Kept');
   await page.locator('.card-footer a').click();await page.waitForURL(url=>url.pathname.endsWith('/beta'));await page.locator('#figure[data-ready=true] img.picture').waitFor();
   // Coming back without signing in drops the copy, so a later sign-in can't bring back an older map.
   await expect(page.getByLabel('Map title')).toHaveValue('Kept');expect(await handed()).toBeNull();await page.context().close();
  });
  await check('the sidebar opens over the map, and an angle can be put back',async()=>{
   const page=await visit('canvas',document({...maps[1],bbox_map:'-4000000,-1700000,5100000,2850000'},'png')),figure=()=>page.locator('#figure').boundingBox(),settled=async()=>{await page.waitForTimeout(400);await page.locator('#figure[data-ready=true] img.picture').waitFor();};
   const place=await figure(),narrow=(await page.locator('aside.panel').boundingBox()).width,widths=[];await page.getByRole('radio',{name:'Table',exact:true}).click();
   for(let i=0;i<30;i++){widths.push((await page.locator('aside.panel').boundingBox()).width);expect(await figure()).toEqual(place);await page.waitForTimeout(20);}
   expect(widths.at(-1)).toBeGreaterThan(narrow+50);expect(widths.some(width=>width>narrow+5&&width<widths.at(-1)-5)).toBe(true);
   const button=page.getByRole('button',{name:'Reset to -96°'}),slider=page.getByRole('slider',{name:'Central longitude'}),turn=async()=>{await slider.focus();for(let i=0;i<20;i++)await page.keyboard.press('ArrowRight');await settled();};
   await page.locator('.proj-b').click();await expect(button).toHaveCount(0);await turn();const turned=await pixels(page,'img.picture');
   // Undo gives the picture to compare with. The first one was drawn from this test's own bounds, the later ones from the bounds the server reports, which differ in the last digit.
   await page.keyboard.press('Escape');await page.getByRole('button',{name:'Undo'}).click();await settled();const before=await pixels(page,'img.picture');expect(turned.hash).not.toBe(before.hash);await page.locator('.proj-b').click();
   await turn();expect(await pixels(page,'img.picture')).toEqual(turned);await turn();await button.click();await settled();await expect(slider).toHaveAttribute('aria-valuenow','-96');await expect(button).toHaveCount(0);expect(await pixels(page,'img.picture')).toEqual(before);await page.context().close();
  });
  const page=await visit('canvas');
  const scan=async state=>{
   await page.waitForTimeout(400);const {violations}=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).analyze();failures+=violations.length;
   receipt.violations.push(...violations.map(({id,impact,help,nodes})=>({state,id,impact,help,targets:nodes.slice(0,5).map(node=>`${node.target} ${node.failureSummary}`)})));await page.screenshot({path:path.join(output,`${name}-canvas-${state}.png`)});
  };
  await check('typing in the table draws the map',async()=>{
   await page.getByRole('button',{name:'Add a point layer'}).click();await page.getByRole('button',{name:'Table',exact:true}).or(page.getByRole('radio',{name:'Table',exact:true})).click();
   await page.getByLabel('Legend text').fill('Keyboard');const drawn=page.waitForResponse(response=>new URL(response.url()).pathname.endsWith('/application.json')&&/coords.*45\.5/.test(decodeURIComponent(response.request().postData()||'')));
   await page.getByLabel('New latitude').fill('45.5');await page.keyboard.press('Enter');await expect(page.getByLabel('New longitude')).toBeFocused();await page.keyboard.type('-73.6');await page.keyboard.press('Enter');
   expect((await drawn).status()).toBe(200);await expect(page.getByLabel('Latitude, line 1',{exact:true})).toHaveValue('45.5');await expect(page.getByLabel('New latitude')).toBeFocused();await page.keyboard.type('10');await page.keyboard.press('Enter');await page.keyboard.type('20');await page.keyboard.press('Enter');await expect(page.getByLabel('Longitude, line 2',{exact:true})).toHaveValue('20');await scan('table');
  });
  await check('panels, search and export',async()=>{
   await page.getByRole('radio',{name:'Data',exact:true}).click();await scan('data');await page.getByRole('radio',{name:'Map style',exact:true}).click();await scan('style');
   await page.keyboard.press('Control+k');await page.keyboard.type('robinson');await scan('search');await page.keyboard.press('Enter');await expect(page.locator('.dock .proj-b')).toContainText('Robinson');
   await page.keyboard.press('Control+d');await page.locator('.ex-img img').waitFor();await scan('export');await page.keyboard.press('Escape');
  });
  await check('phone width',async()=>{
   await page.setViewportSize({width:375,height:812});await page.waitForTimeout(500);const sizes=await page.evaluate(()=>[document.documentElement.clientWidth,document.documentElement.scrollWidth]);expect(sizes).toEqual([375,375]);await scan('phone');
  });
  await check('dark mode',async()=>{
   const [light,page]=await Promise.all([visit('canvas',document(maps[3],'png')),visit('canvas',document(maps[3],'png'),{colorScheme:'dark'})]),desk=()=>page.evaluate(()=>getComputedStyle(document.body).backgroundColor),day=await light.evaluate(()=>getComputedStyle(document.body).backgroundColor),night=await desk();
   expect(night).not.toBe(day);expect(await pixels(page,'img.picture')).toEqual(await pixels(light,'img.picture'));await light.context().close();
   const readable=async state=>{await page.waitForTimeout(450);const {violations}=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).analyze();expect(violations.map(({id,nodes})=>[state,id,nodes[0].target])).toEqual([]);await page.screenshot({path:path.join(output,`${name}-canvas-dark-${state}.png`)});};
   for(const tab of ['Data','Table','Map style']){await page.getByRole('radio',{name:tab,exact:true}).click();await readable(tab.toLowerCase().replace(' ','-'));}
   await page.keyboard.press('Control+d');await page.locator('.ex-img img').waitFor();await readable('export');await page.keyboard.press('Escape');
   await page.getByRole('button',{name:'Light mode'}).click();await expect.poll(desk).toBe(day);await page.reload({waitUntil:'commit'});await page.waitForFunction(()=>document.body);expect(await desk()).toBe(day);
   await page.getByRole('button',{name:'Dark mode'}).click();await expect.poll(desk).toBe(night);await page.context().close();
  });
  await check('full screen',async()=>{
   const page=await visit('canvas',document(maps[2],'png')),before=await pixels(page,'img.picture'),size=label=>page.getByRole('radio',{name:label}),fills=async(width,height)=>{await expect.poll(()=>page.evaluate(()=>{const image=document.querySelector('img.picture');return image?`${image.naturalWidth}x${image.naturalHeight}`:'';})).toBe(`${width}x${height}`);await page.locator('#figure[data-ready=true] img.picture').waitFor();expect(await page.locator('#figure').boundingBox()).toEqual({x:0,y:0,width,height});};
   await page.locator('.strip-b').last().click();await size(/^Full screen/).click();await fills(1365,900);await page.keyboard.press('Escape');await expect(page.locator('aside.panel')).toBeHidden();await page.waitForTimeout(500);
   const {violations}=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).analyze();expect(violations.map(({id,nodes})=>[id,nodes[0].target])).toEqual([]);await page.screenshot({path:path.join(output,`${name}-canvas-full.png`)});
   await page.setViewportSize({width:1100,height:700});await fills(1100,700);await page.getByRole('button',{name:'Data',exact:true}).click();await expect(page.locator('aside.panel')).toBeVisible();await page.setViewportSize({width:1365,height:900});await fills(1365,900);
   await page.locator('.strip-b').last().click();await size(/^Standard/).click();await expect.poll(async()=>(await pixels(page,'img.picture')).hash).toBe(before.hash);
   // Full screen is Beta UI state: switching to Classic opens Classic in its clean 900x450 layout with Settings open and Download unclipped, and returning to Beta restores full screen.
   await size(/^Full screen/).click();await fills(1365,900);await page.keyboard.press('Escape');
   await expect.poll(()=>page.evaluate(()=>localStorage.getItem('simplemappr.canvas.screen'))).toBe('{"w":900,"h":450}');
   const stored=await page.evaluate(()=>JSON.parse(localStorage.getItem('simplemappr.editor.v1.guest')).current);
   expect([stored.width,stored.height]).toEqual([900,450]);
   await page.goto(site+'/');await page.waitForFunction(()=>/^blob:/.test(document.querySelector('#mapOutputImage').getAttribute('src'))&&document.querySelector('#mapOutput').getAttribute('aria-busy')!=='true');
   await expect(page.locator('#mapTools')).toBeVisible();
   const classicLayout=await page.evaluate(()=>({barRight:Math.round(document.querySelector('#actionsBar').getBoundingClientRect().right),dlRight:Math.round(document.querySelector('#actionsBar a.toolsDownload').getBoundingClientRect().right),imgW:document.querySelector('#mapOutputImage').naturalWidth,imgH:document.querySelector('#mapOutputImage').naturalHeight}));
   expect([classicLayout.imgW,classicLayout.imgH]).toEqual([900,450]);
   expect(classicLayout.barRight).toBeLessThanOrEqual(1365);expect(classicLayout.dlRight).toBeLessThanOrEqual(1365);
   // Returning to Beta restores Full screen automatically.
   await page.goto(site+'/beta');await fills(1365,900);
   // Explicit printed figure sizes carry over pixel-identically to Classic without clipping or sidebar overlap.
   await page.locator('.strip-b').last().click();await size(/^One column/).click();await page.keyboard.press('Escape');
   await expect.poll(()=>page.evaluate(()=>document.querySelector('img.picture')?.naturalWidth)).toBe(440);
   await page.locator('#figure[data-ready=true] img.picture').waitFor();
   await expect.poll(()=>page.evaluate(()=>JSON.parse(localStorage.getItem('simplemappr.editor.v1.guest')||'{}').current?.width)).toBe(440);
   const oneCol=await pixels(page,'img.picture'),oneColDoc=await page.evaluate(()=>JSON.parse(localStorage.getItem('simplemappr.editor.v1.guest')).current);
   const classicOneCol=await visit('classic',oneColDoc);
   expect(await pixels(classicOneCol,'#mapOutputImage')).toEqual(oneCol);
   const oneColBox=await classicOneCol.evaluate(()=>({barW:Math.round(document.querySelector('#actionsBar').getBoundingClientRect().width),toolsLeft:Math.round(document.querySelector('#mapTools').getBoundingClientRect().left)}));
   expect(oneColBox.barW).toBeGreaterThanOrEqual(520);expect(oneColBox.toolsLeft).toBeGreaterThanOrEqual(540);expect(oneColBox.toolsLeft).toBeLessThan(600);
   // Classic's own expand toggle fits cleanly inside #mapWrapper without clipping Download, and New resets back to 900x450 with Settings open.
   await classicOneCol.locator('#mapToolsCollapse a').click();await classicOneCol.waitForFunction(()=>document.querySelector('#mapOutput').getAttribute('aria-busy')!=='true'&&document.querySelector('#mapOutputImage').naturalWidth>900);
   await expect(classicOneCol.locator('#mapTools')).toBeHidden();
   const expanded=await classicOneCol.evaluate(()=>({barRight:Math.round(document.querySelector('#actionsBar').getBoundingClientRect().right),dlRight:Math.round(document.querySelector('#actionsBar a.toolsDownload').getBoundingClientRect().right),toggleRight:Math.round(document.querySelector('#mapToolsCollapse').getBoundingClientRect().right)}));
   expect(expanded.barRight).toBeLessThanOrEqual(1365);expect(expanded.dlRight).toBeLessThanOrEqual(1365);expect(expanded.toggleRight).toBeLessThanOrEqual(1365);
   await classicOneCol.locator('#actionsBar a.toolsNew').click();await classicOneCol.waitForFunction(()=>document.querySelector('#mapOutput').getAttribute('aria-busy')!=='true'&&document.querySelector('#mapOutputImage').naturalWidth===900);
   await expect(classicOneCol.locator('#mapTools')).toBeVisible();
   await classicOneCol.context().close();await page.context().close();
  });
  await check('map size fields and resize handle',async()=>{
   const page=await visit('canvas',document(maps[2],'png')),sizes=[],field=label=>page.getByRole('textbox',{name:label+' mm'}),current=()=>page.evaluate(()=>{const map=JSON.parse(localStorage.getItem('simplemappr.editor.v1.guest')).current;return [map.width,map.height];}),ready=async(w,h)=>{await expect.poll(()=>page.evaluate(()=>{const image=document.querySelector('img.picture');return image?`${image.naturalWidth}x${image.naturalHeight}`:'';})).toBe(`${w}x${h}`);await page.locator('#figure[data-ready=true]').waitFor();await expect.poll(current).toEqual([w,h]);};
   page.on('request',request=>{if(request.url().endsWith('/application.json')){const form=new URLSearchParams(request.postData()||'');sizes.push(`${form.get('width')}x${form.get('height')}`);}});
   // The legend is on the left, the size on the right.
   await page.waitForTimeout(500);const [legend,size,figure]=await Promise.all(['img.legend','.strip-b','#figure'].map(part=>page.locator(part).last().boundingBox()));
   expect(Math.abs(legend.x-figure.x)).toBeLessThan(2);expect(Math.abs(size.x+size.width+16-figure.x-figure.width)).toBeLessThan(2);
   // Going from one field to the other draws nothing; leaving both draws once.
   await page.locator('.strip-b').last().click();await field('Height').fill('60');await field('Width').click();await page.waitForTimeout(700);expect(sizes).not.toContain('900x310');expect(await current()).toEqual([900,450]);
   await field('Width').fill('120');await field('Width').press('Enter');await ready(621,310);expect(sizes).not.toContain('900x310');expect(sizes).not.toContain('621x450');
   // Closing the box applies what was typed, and choosing a listed size replaces it.
   await field('Width').fill('100');await page.keyboard.press('Escape');await ready(517,310);sizes.length=0;
   await page.locator('.strip-b').last().click();await field('Width').fill('50');await page.getByRole('radio',{name:/^Standard/}).click();await ready(900,450);expect(sizes).not.toContain('259x310');await page.keyboard.press('Escape');
   // The handle shows an outline while it is held and resizes once when it is let go.
   const handle=page.getByRole('button',{name:'Resize the map'}),grab=async(dx,dy)=>{const b=await handle.boundingBox(),x=b.x+b.width/2,y=b.y+b.height/2;await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+dx,y+dy,{steps:5});};
   await grab(-200,60);await expect(page.locator('.overlay .sizing')).toBeVisible();await page.screenshot({path:path.join(output,`${name}-canvas-resize.png`)});await page.waitForTimeout(500);expect(await current()).toEqual([900,450]);
   await page.keyboard.press('Escape');await page.mouse.up();await expect(page.locator('.overlay .sizing')).toHaveCount(0);expect(await current()).toEqual([900,450]);
   await grab(-200,60);const label=(await page.locator('.size-tag').textContent()).match(/\d+/g).map(Number);await page.mouse.up();const [w,h]=label.map(mm=>Math.round(mm/(174/900)));await ready(w,h);
   await page.screenshot({path:path.join(output,`${name}-canvas-resized.png`)});
   // The visitor's size survives a reload. (The test's own stored map is only put in place once.)
   const kept=await page.evaluate(()=>JSON.parse(localStorage.getItem('simplemappr.editor.v1.guest')).current),again=await visit('canvas',kept);await expect(again.locator('.strip-b').last()).toContainText(`${label[0]} × ${label[1]} mm`);
   await again.locator('.strip-b').last().click();await again.getByRole('radio',{name:/^Full screen/}).click();await again.keyboard.press('Escape');await expect(again.getByRole('button',{name:'Resize the map'})).toHaveCount(0);
   await again.context().close();await page.context().close();return {resized:label};
  });
  await check('full screen pan keeps visited views behind the drag and clears on style edits',async()=>{
   const page=await visit('canvas',document({name:'pan',layers:['countries'],bbox_map:'-130,20,-50,60'},'png'));
   await page.locator('.strip-b').last().click();await page.getByRole('radio',{name:/^Full screen/}).click();await page.keyboard.press('Escape');
   await expect.poll(()=>page.evaluate(()=>{const img=document.querySelector('img.picture');return img?`${img.naturalWidth}x${img.naturalHeight}`:'';})).toBe('1365x900');
   await page.locator('#figure[data-ready=true] img.picture').waitFor();
   const shots=()=>page.evaluate(()=>[...document.querySelectorAll('#figure img.shot')].map(img=>{const r=img.getBoundingClientRect();return {src:img.src,picture:img.classList.contains('picture'),complete:img.complete,w:img.naturalWidth,left:Math.round(r.left),right:Math.round(r.right)};}));
   const first=(await shots())[0].src;expect((await shots()).length).toBe(1);
   // Pan sideways, wait for the new full-screen image to settle.
   await page.mouse.move(900,450);await page.mouse.down();await page.mouse.move(550,450,{steps:8});await page.mouse.up();
   await expect.poll(async()=>{const s=await shots();return (await page.locator('#figure').getAttribute('data-ready'))==='true'&&s.length===1&&s[0].src!==first;}).toBe(true);
   const second=(await shots())[0].src;
   // Drag back toward the first view and hold: the cached first frame must fill the exposed left side.
   await page.mouse.move(550,450);await page.mouse.down();await page.mouse.move(900,450,{steps:8});
   const mid=await shots();
   expect(mid.length).toBe(2);
   expect(mid[0]).toMatchObject({src:first,picture:false,complete:true,w:1365});
   expect(mid[0].left).toBeLessThanOrEqual(5);expect(mid[0].right).toBeGreaterThanOrEqual(355);
   expect(mid[1]).toMatchObject({src:second,picture:true});expect(mid[1].left).toBeGreaterThanOrEqual(340);
   await page.mouse.up();
   await expect.poll(async()=>{const s=await shots();return (await page.locator('#figure').getAttribute('data-ready'))==='true'&&s.length===1&&s[0].src!==second;}).toBe(true);
   // Changing map style clears cached frames so stale visuals never peek through on the next drag.
   await page.getByRole('button',{name:'Map style',exact:true}).click();
   const third=(await shots())[0].src;
   await page.getByRole('radiogroup',{name:'Grid'}).getByRole('radio',{name:'Auto'}).click();
   await expect.poll(async()=>{const s=await shots();return (await page.locator('#figure').getAttribute('data-ready'))==='true'&&s[0].src!==third;}).toBe(true);
   await page.keyboard.press('Escape');
   await page.mouse.move(900,450);await page.mouse.down();await page.mouse.move(650,450,{steps:6});
   const afterEdit=await shots();
   expect(afterEdit.length).toBe(1);expect(afterEdit[0].picture).toBe(true);
   await page.mouse.up();await page.context().close();
  });
  await page.context().close();
  if(receipt.outbound.length||receipt.pageErrors.length)failures++;
 }catch(error){failures++;receipt.error=error.message.slice(0,2000);}
 await browser.close();
 console.log(JSON.stringify({browser:name,checks:receipt.checks.map(({label,status,error})=>({label,status,error})),violations:receipt.violations,outbound:receipt.outbound,pageErrors:receipt.pageErrors,error:receipt.error}));
}
await writeFile(path.join(output,'canvas.json'),JSON.stringify({status:failures?'FAIL':'PASS',failures,receipts},null,2)+'\n');
process.exitCode=failures?1:0;
