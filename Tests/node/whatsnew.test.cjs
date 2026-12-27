const assert=require('node:assert/strict');
const test=require('node:test');
const fs=require('node:fs');
const path=require('node:path');
const {JSDOM}=require('jsdom');
const root=path.resolve(__dirname,'../..');
const read=file=>fs.readFileSync(path.join(root,file),'utf8');
// The box as views/main.html writes it for a signed-in user, with the English strings.
const markup=read('views/main.html').match(/<div id="whats-new"[\s\S]*?<\/div>/)[0].replace(/\{\{ "(.*?)"\|trans \}\}/g,'$1');
const release=markup.match(/data-release="([^"]+)"/)[1];
const key='simplemappr.whatsnew.user-a';
function editor(t,{signedIn=true}={}){
 const dom=new JSDOM(`<!doctype html><html><body>${signedIn?markup:''}<div id="tabs"><ul><li><a href="#map-preview">Preview</a></li><li><a href="about?locale=en_US">About</a></li></ul><div id="map-preview"></div></div></body></html>`,{url:'http://localhost/',runScripts:'outside-only'});
 const w=dom.window;t.after(()=>w.close());
 w.eval(read('node_modules/jquery/dist/jquery.js'));
 w.eval(read('public/build/'+JSON.parse(read('public/build/manifest.json')).assets['jquery-ui'].file));
 for(const name of ['map-document','editor-storage'])w.eval(read(`public/javascript/${name}.js`));
 w.eval(read('public/javascript/simplemappr.js').replace('settings: _private.settings','settings: _private.settings, _test: _private'));
 const $=w.jQuery,p=w.SimpleMappr._test,loads=[];
 p.settings.storageScope='user-a';
 // Like jqXHR, a pending tab load can be aborted: jQuery UI does that when the user switches tabs.
 $.ajax=()=>{const load=$.Deferred();loads.push(load);return Object.assign(load.promise(),{abort:()=>load.reject({},'abort')});};
 $('#tabs').tabs();
 // jsdom has no layout, so :visible never matches. A closed box is destroyed.
 const dialog=()=>$('.ui-dialog');
 const button=name=>dialog().find('button').filter((i,el)=>el.textContent.trim()===name);
 const arrive=async()=>{loads.at(-1).resolve('<h2 id="about-whats-new" tabindex="-1">What\'s new</h2>','success',{});await new Promise(done=>w.setTimeout(done,20));};
 return {w,$,p,loads,dialog,button,arrive};
}
test('the update box opens once per release and account',t=>{
 const e=editor(t);
 e.p.bindWhatsNew();
 assert.equal(e.dialog().length,1);
 assert.equal(e.dialog().attr('role'),'dialog');
 assert.equal(e.dialog().attr('aria-modal'),'true');
 assert.equal(e.dialog().find('.ui-dialog-title').text(),'SimpleMappr has been updated');
 assert.ok(e.dialog().attr('aria-labelledby'));
 assert.ok(e.dialog().attr('aria-describedby'));
 assert.equal(e.w.localStorage.getItem(key),release);
 e.button('Got it').trigger('click');
 assert.equal(e.dialog().length,0);
 assert.equal(e.$('#whats-new').length,0);
 const again=()=>{e.$('body').append(markup);e.p.bindWhatsNew();const open=e.dialog().length;if(open)e.button('Got it').trigger('click');assert.equal(e.$('#whats-new').length,0);return open;};
 assert.equal(again(),0,'same account, same release');
 e.p.settings.storageScope='user-b';assert.equal(again(),1,'another account in the same browser');
 e.p.settings.storageScope='user-a';e.w.localStorage.setItem(key,'2000-01-01');assert.equal(again(),1,'a later release');
});
test('Escape dismisses the update box',t=>{
 const e=editor(t);
 e.p.bindWhatsNew();
 e.dialog().find('button').first().trigger(e.$.Event('keydown',{keyCode:27,key:'Escape'}));
 assert.equal(e.dialog().length,0);
 assert.equal(e.$('.ui-widget-overlay').length,0);
});
test('signed-out visitors get no box and nothing is stored',t=>{
 const e=editor(t,{signedIn:false});
 e.p.bindWhatsNew();
 assert.equal(e.dialog().length,0);
 assert.equal(e.w.localStorage.length,0);
});
for(const method of ['getItem','setItem']){
 test(`blocked storage (${method}) skips the box instead of repeating it on every visit`,t=>{
  const e=editor(t);
  e.w.Storage.prototype[method]=()=>{throw new e.w.DOMException('blocked','SecurityError');};
  assert.doesNotThrow(()=>e.p.bindWhatsNew());
  assert.equal(e.dialog().length,0);
  assert.equal(e.$('#whats-new').length,0);
 });
}
test('See what\'s new opens About and focuses the heading once the tab has loaded',async t=>{
 const e=editor(t);
 e.p.bindWhatsNew();
 e.button("See what's new").trigger('click');
 assert.equal(e.dialog().length,0);
 assert.equal(e.$('#tabs').tabs('option','active'),1);
 assert.equal(e.w.location.hash,'#tabs=1');
 await e.arrive();
 assert.equal(e.w.document.activeElement.id,'about-whats-new');
});
test('See what\'s new works when About is already the open tab',async t=>{
 const e=editor(t);
 e.$('#tabs').tabs('option','active',1);await e.arrive();
 e.p.bindWhatsNew();
 e.button("See what's new").trigger('click');
 assert.equal(e.loads.length,1,'the tab is not fetched twice');
 assert.equal(e.w.document.activeElement.id,'about-whats-new');
});
test('a slow About tab does not steal focus after the user has moved on',async t=>{
 const e=editor(t);
 e.p.bindWhatsNew();
 e.button("See what's new").trigger('click');
 e.$('#tabs').tabs('option','active',0);
 await e.arrive();
 assert.notEqual(e.w.document.activeElement.id,'about-whats-new');
 e.$('#tabs').tabs('option','active',1);await e.arrive();
 assert.notEqual(e.w.document.activeElement.id,'about-whats-new','a later visit is an ordinary one');
});
test('the box only names news that the About tab lists',()=>{
 const [year,month,day]=release.split('-').map(Number);
 const heading=new Date(Date.UTC(year,month-1,day)).toLocaleDateString('en-US',{timeZone:'UTC',month:'long',day:'numeric',year:'numeric'});
 assert.ok(read('views/about.html').includes(`{{ "${heading}"|trans }}`),`views/about.html has no ${heading} entry`);
});
