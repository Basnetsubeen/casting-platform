// Only run with the throwaway stack created by check-actions.sh.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { randomUUID } = require("node:crypto");
const { chromium } = require("playwright-core");
const { T }=process.env;
const name=process.env.ACTION_RUN;
assert.match(name,/^QA-[a-f0-9]{12}$/);
const restart=process.argv.includes("--after-restart");
const env=Object.fromEntries(fs.readFileSync(T+"/sandbox.env","utf8").trim().split("\n").map(line=>line.split("=")));
assert.equal(process.env.DISPOSABLE_ACTION_TEST,"1");
assert.equal(env.QA_CTRL.length,52);
assert.equal(env.QA_FLEET.length,52);

async function login(browser, fleet){
  const origin="http://localhost:"+(fleet?37282:37281);
  const context=await browser.newContext({viewport:{width:1440,height:1000}});
  await context.route("**/*",r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  const p=await context.newPage();
  p.setDefaultTimeout(12000);
  const errors=[];
  p.on("pageerror",e=>errors.push(e.message.slice(0,100)));
  p.on("dialog",dialog=>dialog.accept());
  let token;
  p.on("response",async r=>{
    if(r.url().endsWith("/api/auth/mfa") && r.ok())token=(await r.json()).token;
  });
  await p.goto(origin+(fleet?"/fleet":"/iptv/pages"));
  await p.locator("[autocomplete=username]").fill("reviewer");
  await p.locator("[type=password]").fill(fleet?env.QA_FLEET:env.QA_CTRL);
  await p.locator("form.auth-card [type=submit]").click();
  if(fleet){
    const {totp}=await import(process.cwd()+"/backend/dist/mfa.js");
    const otp=p.locator("[autocomplete=one-time-code]");
    await otp.waitFor();
    const file=T+"/mfa";
    if(await p.locator(".auth-key").count())fs.writeFileSync(file,(await p.locator(".auth-key").textContent()).replace(/\s/g,""),{mode:0o600});
    const bits=[...fs.readFileSync(file,"utf8")].map(c=>"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5,"0")).join("");
    const secret=Buffer.from(bits.match(/.{8}/g).map(b=>parseInt(b,2)));
    const wait=30000-Date.now()%30000;
    if(wait<2000 || fs.existsSync(T+"/last") && +fs.readFileSync(T+"/last","utf8")===Math.floor(Date.now()/30000)) await p.waitForTimeout(wait+100);
    const slot=Math.floor(Date.now()/30000);
    fs.writeFileSync(T+"/last",String(slot));
    await otp.fill(totp(secret,slot));
    await p.locator("[type=submit]").first().click();
    await p.locator('.cx-main,button:has-text("saved these codes")').first().waitFor();
    if(await p.getByText(/saved these codes/).count())await p.getByText(/saved these codes/).click();
  }
  await p.locator(".cx-main").waitFor();
  if(!fleet)token=await p.evaluate(()=>sessionStorage.getItem("cms.adminToken"));
  assert(token,"Expected an authenticated disposable session");
  const call=async(path,method="GET",data,expected,auth=token)=>{
    const r=await context.request.fetch(origin+"/casting-api/api/"+path,{
      method,headers:auth?{authorization:"Bearer "+auth}:{},data,maxRedirects:0,timeout:10000});
    const result=await r.json().catch(()=>null);
    if(expected?r.status()!==expected:!r.ok())
      throw Error(method+" "+path+" returned "+r.status()+" "+(result?.message||"").slice(0,120));
    return result;
  };
  return {p,context,origin,call,errors,guest:path=>call(path,"GET",undefined,200,null)};
}
async function main(){
  const browser=await chromium.launch({channel:"chrome"});
  try{
    for(const fleet of [false,true]){
      const {context,errors,...session}=await login(browser,fleet);
      console.log(fleet?"Fleet MFA session":"Controller session");
      if(restart) await verifyRestart(session,fleet);
      else await (fleet?portfolio:property)(session);
      if (!fleet) {
        await roomAndReports(session, restart);
        await signage({...session,context}, restart);
      }
      await verifyAudit(session.call,fleet);
      assert.deepEqual(errors,[]);
      await context.close();
    }
  } finally {await browser.close();}
}
main().catch(e=>{ console.error(e.message.slice(0,420),e.stack.split("\n").filter(l=>l.includes(".cjs:")).slice(-4).join("\n"));process.exitCode=1; });


async function property({call,guest,p,origin}){
  const get=async (path,id)=>(await call(path)).find(row=>row.id===id);
  const pub=async (path,id)=>(await guest(path)).find(row=>row.id===id);
  for(const [path,body,key] of [
    ["ops/request-options",{title:name},"title"],
    ["ops/message-templates",{name,body:"Welcome {guest}",title:name},"name"],
  ]){
    const row=await call(path,"POST",body);
    assert.equal((await get(path,row.id))[key],name);
    await call(path+"/"+row.id,"PUT",{...body,[key]:name+" edited"});
    assert.equal((await get(path,row.id))[key],name+" edited");
    await call(path+"/"+row.id,"DELETE");
    assert.equal(await get(path,row.id),undefined);
    console.log("PASS",path);
  }
  const instructions="landing-page/instructions";
  await guest("landing-page");
  const cast=await call(instructions,"POST",{stepNumber:44,title:name,description:"Pair here"});
  const readCast=async()=> (await guest("landing-page")).instructions.find(r=>r.id===cast.id);
  assert.equal((await readCast()).title,name);
  await call(instructions+"/"+cast.id,"PUT",{description:"Use the TV code"});
  assert.equal((await readCast()).description,"Use the TV code");
  await call(instructions+"/"+cast.id,"DELETE");
  assert.equal(await readCast(),undefined);
  console.log("PASS casting instructions through public landing");
  for(const kind of ["TV","RADIO"]){
    const path="admin/iptv/channels", channels="iptv/channels";
    const number=kind==="TV"?9861:9862;
    const c={kind,name,source:"udp://239.244.1.4:"+number,number,isActive:true};
    const row=await call(path,"POST",c);
    assert.equal((await pub(channels,row.id)).name,name);
    await call(path,"POST",c,409);
    const next={...c,name:name+" two",version:row.version};
    const entry=path+"/"+row.id;
    await call(entry,"PUT",next);
    assert.equal((await pub(channels,row.id)).name,next.name);
    await call(entry+"?version="+row.version,"DELETE",undefined,409);
    await call(entry,"PUT",{...next,version:row.version+1,isActive:false});
    assert.equal(await pub(channels,row.id),undefined);
    const saved=(await call(path)).channels.find(r=>r.id===row.id);
    assert.equal(saved.isActive,false);
    await call(entry+"?version="+saved.version,"DELETE");
    assert(!(await call(path)).channels.some(r=>r.id===row.id));
    console.log("PASS",kind,"lineup, duplicate and stale protection, visibility and deletion");
  }
  const portals="wifi/portals", plans="wifi/plans", areas="wifi/areas";
  const plan=await call(plans,"POST",{name,downKbps:9000,upKbps:4000,maxDevices:3,durationMinutes:90});
  await call(plans+"/"+plan.id,"PATCH",{downKbps:12000});
  assert.equal((await get(plans,plan.id)).downKbps,12000);
  const page=await call(portals,"POST",{name,design:{headline:"Hello"}});
  await call(portals+"/"+page.id,"PUT",{name,design:{headline:"Welcome"}});
  assert.equal((await get(portals,page.id)).design.headline,"Welcome");
  const area={name,kind:"ROOMS",bindings:[{subnet:"10.241.71.0/24"}],methods:["code"],portalId:page.id,freePlanId:null,roomPlanIds:[],vip:[],rememberDays:0,landingUrl:null,password:null};
  const saved=await call(areas,"POST",area);
  await call(portals+"/"+page.id,"DELETE",undefined,409);
  assert.equal((await get(areas,saved.id)).portalId,page.id);
  await call(areas+"/"+saved.id,"PUT",{...area,name:name+" edited",portalId:null});
  assert.equal((await get(areas,saved.id)).portalId,null);
  await call(portals+"/"+page.id,"DELETE");
  await call(areas+"/"+saved.id,"DELETE");
  assert.equal(await get(portals,page.id),undefined);
  assert.equal(await get(areas,saved.id),undefined);
  await call(plans+"/"+plan.id,"PATCH",{active:false});
  assert(!(await get(plans,plan.id))?.active);
  console.log("PASS Wi-Fi plan, portal, assignment, blocked delete, detach, delete and retire");
  await authorisation(call);
  await gateway(call);
  await content({call,guest,p,origin,get,pub});
}

async function authorisation(call){
  const creds={username:name.toLowerCase(),password:randomUUID()+"4Ab!"};
  const base={...creds,displayName:name,role:"VIEWER"};
  const viewer=await call("users","POST",base,201);
  await call("users","POST",base,409);
  const {token}=await call("auth/login","POST",creds,200,null);
  assert(token);
  const me=status=>call("auth/me","GET",undefined,status,token);
  assert.equal((await me(200)).id,viewer.id);
  await call("services","POST",{name},403,token);
  await call("users/"+viewer.id,"PATCH",{displayName:name+" revised",active:false});
  await me(401);
  await call("auth/login","POST",creds,403,null);
  assert((await call("users")).some(u=>u.id===viewer.id && u.displayName===name+" revised" && !u.active));
  console.log("PASS viewer permissions, duplicate account, deactivation and session revocation");
}
async function gateway(call){
  const url="network/gateway";
  let state=await call(url);
  assert(state.simulation);
  assert.equal((await call(url+"/lines","POST",{nightly:true})).nightly,true);
  const rules=state.config.rules||[];
  const rule={from:"port2",to:"port1",protocol:"tcp",port:8443,action:"drop",name};
  const run=async(action,plan)=>{
    await call(url,"POST",{action,base:state.base,changeId:state.pending?.id,plan});
    state=await call(url);
  };
  await run("saveDraft",{...state.config,rules:[...rules,rule]});
  assert.deepEqual(state.config.rules||[],rules);
  await run("apply",state.draft.plan);
  assert(state.pending);
  await run("confirm");
  assert.deepEqual(state.config.rules.at(-1),rule);
  await run("apply",{...state.config,rules:[...rules,{...rule,port:9443}]});
  assert.equal(state.config.rules.at(-1).port,9443);
  await run("revert");
  assert.deepEqual(state.config.rules.at(-1),rule);
  await run("apply",{...state.config,rules});
  await run("confirm");
  assert.deepEqual(state.config.rules||[],rules);
  console.log("PASS gateway simulator draft, apply, confirm, edit, revert and delete");
}

async function verifyAudit(call,fleet){
  const entries=await call("audit?limit=1000");
  const check=(method,path,status)=>assert(entries.some(e=>e.username==="reviewer" && e.method===method &&
    e.route.startsWith("/api/"+path) && (status?e.status===status:e.status>=200 && e.status<300)),
    "Missing audit event for "+method+" "+path+" "+(status||"success"));
  if(fleet){
    check("POST","fleet/hotels/portfolio/units",409);
    check("POST","fleet/alert-rules");
    check("PUT","fleet/alert-rules");
    check("POST","fleet/alert-rules/");
  }else{
    for(const method of ["POST","PUT","DELETE"])check(method,"services");
    check("DELETE","services",409);
    check("POST","network/gateway");
    check("PATCH","users");
  }
  console.log("PASS administrator attribution and conflict history");
}

async function verifyRestart({call,guest},fleet){
  if(fleet){
    const units=(await call("fleet/hotels/portfolio/tree")).units;
    const retained=units.find(r=>r.name==="Retained "+name);
    assert(retained);
    assert((await call("fleet/alert-rules")).rules.some(r=>r.unitId===retained.id && r.name===retained.name && r.target==="example.invalid" && !r.enabled));
    assert(!units.some(r=>r.name.startsWith(name)));
    assert(!(await call("fleet/alert-rules")).rules.some(r=>r.name.startsWith(name)));
  }else{
    assert((await call("users")).some(u=>u.displayName===name+" revised" && !u.active));
    assert((await call("wifi/plans")).some(p=>p.name===name && p.downKbps===12000 && !p.active));
    assert.equal((await call("network/gateway/lines")).nightly,true);
    assert(!(await call("network/gateway")).config.rules?.some(r=>r.name===name));
    const home=await guest("tv/home");
    assert.equal(home.className,name);
    for(const tile of home.tiles)assert.equal(tile.items.length,0);
    assert(!(await guest("iptv/channels")).some(r=>r.name.startsWith(name)));
    assert(!(await guest("landing-page")).instructions.some(r=>r.title.startsWith(name)));
  }
  console.log("PASS post-restart readback");
}


async function content({p,origin,call,guest,get,pub}){
  const go=async route=>{await p.goto(origin+"/iptv/"+route);await p.locator(".cx-main").waitFor();};
  const button=text=>p.getByRole("button",{name:text,exact:true});
  const field=text=>p.getByLabel(text,{exact:true});
  const visible=()=>field("Show to guests");
  const submit=async(label,method,path,status)=>{
    const [r]=await Promise.all([
      p.waitForResponse(r=>r.request().method()===method && new URL(r.url()).pathname==="/casting-api/api/"+path),
      button(label).click()
    ]);
    assert.equal(r.status(),status||200,label+" "+r.status());
    return r.json().catch(()=>null);
  };
  const link="https://example.invalid/view.jpg";
  const items=[];
  for(const [route,path,one,label,key,fill,tile] of [
    ["services","services","service","Name","name",{"Phone":"123","Details":"Spa"},"services"],
    ["events","schedules","event","Name","title",{"Place":"Deck","Starts":"2031-01-01T10:00","Ends":"2031-01-01T11:00"},"events"],
    ["pages","pages","page","Title","title",{"Short name in the address":name.toLowerCase(),"Text":"Welcome"},"page"],
    ["media","media","media link","Title","title",{"Media URL":link},"gallery"]
  ]){
    const admin="admin/"+path;
    const title=name+" "+one;
    await go(route);
    const form=p.locator(".cx-main form").filter({has:button("Add "+one)});
    await form.getByLabel(label,{exact:true}).fill(title);
    for(const [k,v] of Object.entries(fill))await form.getByLabel(k,{exact:true}).fill(v);
    await form.getByLabel("Show to guests").uncheck();
    const row=await submit("Add "+one,"POST",path);
    const id=row.id, url=path+"/"+id;
    assert.equal((await get(admin,id)).isActive,false);
    assert.equal(await pub(path,id),undefined);
    await go(route);
    await button("Edit "+title).click();
    const editor=p.locator(".cx-main form").filter({has:button("Save")}).filter({has:p.getByLabel("Show to guests")});
    assert.equal(await editor.getByLabel("Show to guests").isChecked(),false);
    const edited=title+" edited";
    await editor.getByLabel(label,{exact:true}).fill(edited);
    await submit("Save","PUT",url);
    await button("Add "+one).waitFor();
    assert.equal((await get(admin,id))[key],edited);
    assert.equal(await pub(path,id),undefined);
    await button("Edit "+edited).click();
    await editor.getByLabel("Show to guests").check();
    await submit("Save","PUT",url);
    await button("Add "+one).waitFor();
    assert.equal((await pub(path,id))[key],edited);
    await call(url+"?revision="+encodeURIComponent(row.updatedAt),"DELETE",undefined,409);
    assert.equal((await pub(path,id))[key],edited);
    if(path==="pages"){
      await call(path,"POST",{slug:row.slug,title:"Duplicate",content:"Conflict"},409);
      await button("Edit "+edited).click();
      const current=await get(admin,id);
      await call(url+"?revision="+encodeURIComponent(current.updatedAt),"PUT",{...current,content:"Other operator"});
      await editor.locator("textarea").fill("Stale draft");
      await submit("Save","PUT",url,409);
      await p.getByText(/record changed or was deleted/).waitFor();
      assert.equal((await pub(path,id)).content,"Other operator");
    }
    if(path==="schedules")await call(path,"POST",{title:"Bad",startTime:row.endTime,endTime:row.startTime},400);
    items.push({route,path,id,title:edited,tile});
    console.log("PASS browser create, reload, edit hidden, publish, reject stale delete",path);
  }
  await go("menus");
  await field("Name").fill(name);
  const menu=await submit("Add menu","POST","menus");
  const menuPath="menus/"+menu.id;
  await button("Edit menu").click();
  await field("Name").fill(name+" dining");
  await submit("Save menu","PUT",menuPath);
  await button("Add menu").waitFor();
  await field("New dish").fill(name+" salad");
  await field("Price").fill("12");
  const dish=await submit("Add dish","POST",menuPath+"/items");
  const dishPath="menus/items/"+dish.id;
  await button("Edit "+dish.name).click();
  await field("Dish name").fill(name+" soup");
  await field("Description").fill("Seasonal");
  await field("Price").fill("15");
  await submit("Save dish","PUT",dishPath);
  const guestMenu=()=>pub("menus",menu.id);
  const entry=(await guestMenu()).items[0];
  assert.equal(entry.name,name+" soup");
  assert.equal(entry.description,"Seasonal");
  assert.equal(entry.price,"15");
  await submit("Mark "+entry.name+" sold out","PUT",dishPath);
  assert.equal((await guestMenu()).items.length,0);
  await submit("Mark "+entry.name+" available","PUT",dishPath);
  assert.equal((await guestMenu()).items.length,1);
  console.log("PASS menu and dish updates plus availability");
  await television({call,guest,items,menu});
  await go("menus");
  await submit("Remove "+entry.name,"DELETE",dishPath);
  assert.equal((await guestMenu()).items.length,0);
  await submit("Delete menu","DELETE",menuPath);
  assert.equal(await guestMenu(),undefined);
  for(const {route,path,id,title} of items){
    await go(route);
    await submit("Delete "+title,"DELETE",path+"/"+id);
    assert.equal(await pub(path,id),undefined);
    assert.equal(await get("admin/"+path,id),undefined);
    assert(!(await guest("tv/home")).tiles.some(t=>t.items.some(i=>i.id===id)));
  }
  console.log("PASS delete from browser, admin inventory, guest endpoints and published TV tiles");
}


async function television({call,guest,items,menu}){
  const themes="tv/themes", classes="tv/classes";
  const theme=await call(themes,"POST",{name,draft:{colors:{primary:"#111111",secondary:"#222222",tertiary:"#333333",quaternary:"#444444",text:"#ffffff"},font:"modern",tileStyle:"rounded"}});
  const t=themes+"/"+theme.id;
  await call(t+"/publish","POST",{version:theme.version});
  const tiles=[...items,{tile:"menus",id:menu.id}].map(({tile,id})=>({id:tile,type:tile,label:tile,icon:tile,items:[id]}));
  const cls=await call(classes,"POST",{name,draft:{themeId:theme.id,showWelcome:true,showClock:true,showWeather:true,showAnnouncements:false,tiles}});
  const c=classes+"/"+cls.id;
  await call(c+"/publish","POST",{version:cls.version});
  await call(c+"/default","PUT",{});
  const home=await guest("tv/home");
  assert.equal(home.className,name);
  for(const {id,items} of tiles)assert.equal(home.tiles.find(row=>row.id===id)?.items[0]?.id,items[0],"TV tile "+id);
  await call(c,"DELETE",undefined,409);
  await call(t,"DELETE",undefined,409);
  console.log("PASS TV class publish, five guest tile bindings, protected class and theme");
}


async function portfolio({call,p,origin}) {
  const root="fleet/hotels/portfolio/", units=root+"units", alerts="fleet/alert-rules";
  const tree=async()=> (await call(root+"tree")).units;
  const region=await call(units,"POST",{name,kind:"REGION",parentId:null});
  const branch=await call(units,"POST",{name:name+" brand",kind:"BRAND",parentId:region.id});
  const remove=id=>units+"/"+id+"/delete";
  await call(remove(region.id),"POST",{},409);
  await call(units+"/"+branch.id,"POST",{name:name+" East"});
  assert((await tree()).some(r=>r.id===branch.id && r.name===name+" East" && r.parentId===region.id));
  const rules=async()=> (await call(alerts)).rules;
  const settings={name,enabled:false,topics:["tv"],urgentOnly:false,unitId:branch.id,channel:"chat"};
  const rule=await call(alerts,"POST",{...settings,target:"https://example.invalid/private-path"});
  assert.equal(rule.target,"example.invalid");
  const route = alerts + "/" + rule.id, old = "?revision=" + rule.revision;
  assert(rule.revision);
  let edited;
  await checkStaleEditor(p, origin, "/fleet#alerts", name, route, async () => {
    edited = await call(route+old,"PUT",{...settings,name:name+" revised",urgentOnly:true});
  });
  await call(route+old,"PUT",settings,409);
  await call(route+"/delete"+old,"POST",{},409);
  assert.notEqual(rule.revision,edited.revision);
  assert((await rules()).some(r=>r.id===rule.id && r.urgentOnly && r.name===name+" revised"));
  await call(remove(branch.id),"POST",{},409);
  assert((await rules()).some(r=>r.id===rule.id));
  await call(route+"/delete?revision="+edited.revision,"POST",{});
  assert(!(await rules()).some(r=>r.id===rule.id));
  const standards="fleet/standards/"+branch.id;
  const empty={apps:[],sites:[],files:[]};
  const baseline={guests:empty,hotel:empty,threats:"off",busy:[]};
  const saved=await call(standards,"PUT",{settings:{...baseline,threats:"watch"},seen:null});
  assert(saved.updatedAt);
  await call(remove(branch.id),"POST",{},409);
  await call(standards,"PUT",{settings:baseline,seen:null},409);
  assert.equal((await call(standards,"PUT",{settings:baseline,seen:saved.updatedAt})).updatedAt,null);
  console.log("PASS Fleet standards block deletion until explicitly cleared with a current revision");
  await call(remove(branch.id),"POST",{});
  await call(remove(region.id),"POST",{});
  assert(!(await tree()).some(r=>[region.id,branch.id].includes(r.id)));
  await call(remove(region.id),"POST",{},404);
  const retained=await call(units,"POST",{name:"Retained "+name,kind:"REGION",parentId:null});
  await call(alerts,"POST",{...settings,unitId:retained.id,name:"Retained "+name,target:"https://example.invalid/private-path"});
  console.log("PASS Fleet hierarchy, dependent alert rules, masked target, edit, blocked and explicit deletion");
}

// Use synthetic records only. The same suite runs again after a cold start.
async function roomAndReports({call,p,origin}, afterRestart) {
  const rooms = await call("rooms");
  const roomNumber = "L-" + name.slice(3, 9);
  const room = { roomNumber, chromecastIp: "192.0.2.95" };
  const reports = "reports";
  const draft = { name, every: "week", hour: 10, weekday: 1, on: false,
    sections: ["availability"], recipients: ["reviewer@example.invalid"] };
  if (afterRestart) {
    assert.equal(rooms.find(r => r.roomNumber === roomNumber)?.chromecastIp, room.chromecastIp);
    const plan = (await call(reports)).find(r => r.name === name);
    assert.equal(plan.hour, 11);
    const path = reports + "/" + plan.id;
    const preview = await call(path + "/preview");
    assert(preview.sections.length);
    await call(path + "?revision=" + plan.revision, "DELETE", undefined, 204);
    await call(path + "/preview", "GET", undefined, 404);
    console.log("PASS room readback and saved report preview and deletion");
    return;
  }
  await call("rooms", "POST", room, 201);
  await call("rooms", "POST", {...room, roomNumber:" "+roomNumber+" ",chromecastIp:"192.0.2.96"},409);
  await call("rooms", "POST", {...room,roomNumber:"   "},400);
  const created = await call(reports, "POST", draft, 201);
  assert(created.revision);
  const path = reports + "/" + created.id, old = "?revision=" + created.revision;
  let updated;
  await checkStaleEditor(p, origin, "/system/reports", name, path, async () => {
    updated = await call(path + old, "PUT", {...draft,hour:11});
  });
  assert.notEqual(created.revision, updated.revision);
  await call(path + old, "PUT", draft, 409);
  await call(path + old, "DELETE", undefined, 409);
  await call(path + "/send" + old, "POST", {}, 409);
  console.log("PASS duplicate room and report conflicts including stale recipients");
}

async function signage({call,context,origin}, afterRestart) {
  const file = T + "/screen-token";
  const screenView = async (expected=200) => {
    const response = await context.request.get(origin + "/casting-api/api/screen", {
      headers: {"x-screen": fs.readFileSync(file,"utf8")}, maxRedirects: 0,
    });
    assert.equal(response.status(), expected);
    return response.json();
  };
  const screens = "screens", shows = "screen-shows";
  if (afterRestart) {
    const inventory = await call(screens);
    const panel = inventory.screens.find(s => s.name === name);
    const show = inventory.shows.find(s => s.name === name);
    assert.equal(panel.playing, show.id);
    assert.equal((await screenView()).ticker, "New message");
    await call(screens + "/" + panel.id + "?revision=" + panel.revision, "DELETE", undefined, 204);
    await screenView(401);
    await call(shows + "/" + show.id + "?revision=" + show.revision,"DELETE",undefined,204);
    assert(!(await call(screens)).shows.some(s=>s.id===show.id));
    console.log("PASS screen pairing persisted, screen deletion revoked access and freed the show");
    return;
  }
  const show = {name, items: [], ticker:"Original", clock:true, events:true};
  const first = await call(shows,"POST",show,201);
  const showPath = shows + "/" + first.id;
  const old = showPath + "?revision=" + first.revision;
  const panel = await call(screens,"POST",{name, showId:null, schedule:[]},201);
  const path = screens + "/" + panel.id;
  const original = path + "?revision=" + panel.revision;
  const schedule = [{days:[0,1,2,3,4,5,6],from:0,to:0,showId:first.id}];
  await call(original,"PUT",{name,showId:null,schedule});
  await call(original,"DELETE",undefined,409);
  await call(old,"DELETE",undefined,409);
  const {code} = await call(path+"/code","POST",{});
  const pair = status => call("screen/pair","POST",{code},status,null);
  const {token} = await pair(200);
  fs.writeFileSync(file,token,{mode:0o600});
  await pair(400);
  assert.equal((await screenView()).ticker,"Original");
  await call(old,"PUT",{...show,ticker:"New message"});
  await call(old,"PUT",show,409);
  assert.equal((await screenView()).ticker,"New message");
  console.log("PASS scheduled show dependencies, one-time pairing, playback data and stale edits");
}

async function checkStaleEditor(p, origin, route, title, endpoint, otherWrite) {
  await p.goto(origin + route);
  await p.getByText(title,{exact:true}).first().click();
  const drawer = p.locator("dialog[open], [role=dialog]:visible").last();
  const nameField = drawer.getByLabel(/^Name/).first();
  await nameField.fill(title + " pending");
  await otherWrite();
  const [response] = await Promise.all([
    p.waitForResponse(r => r.request().method() === "PUT" &&
      new URL(r.url()).pathname === "/casting-api/api/" + endpoint),
    drawer.getByRole("button",{name:"Save",exact:true}).click()
  ]);
  assert(new URL(response.url()).searchParams.get("revision"));
  assert.equal(response.status(),409);
  await drawer.getByText(/Another operator changed/).waitFor();
  assert.equal(await nameField.inputValue(), title + " pending");
  console.log("PASS stale browser draft retained",route);
}
